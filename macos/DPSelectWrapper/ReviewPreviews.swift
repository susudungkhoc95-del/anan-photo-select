import AppKit
import CryptoKit
import ImageIO
import UniformTypeIdentifiers

private final class NoPreviewRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

struct ReviewPreviews {
  struct Settings: Decodable {
    let origin: String
    let token: String
  }
  static let settingsURL = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent(".dp-review.json")
  static let output = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("com.ananstudio.dpselect/previews/v1")

  static func render(_ file: URL, into root: URL) throws -> [URL] {
    let bytes = try Data(contentsOf: file, options: .mappedIfSafe)
    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    guard let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { throw CocoaError(.fileReadCorruptFile) }
    let directory = root.appendingPathComponent(digest)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                           attributes: [.posixPermissions: 0o700])
    return try [600, 2400].map { width in
      let target = directory.appendingPathComponent(String(width))
      if FileManager.default.fileExists(atPath: target.path) { return target }
      let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: width]
      let data = NSMutableData()
      guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
            let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
      else { throw CocoaError(.fileReadCorruptFile) }
      CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.89] as CFDictionary)
      guard CGImageDestinationFinalize(destination) else { throw CocoaError(.fileWriteUnknown) }
      try data.write(to: target, options: .atomic)
      return target
    }
  }

  static func upload(_ file: URL, settings: Settings) async throws {
    let key = file.deletingLastPathComponent().lastPathComponent + "/" + file.lastPathComponent
    guard let url = URL(string: settings.origin + "/v1/" + key) else { throw URLError(.badURL) }
    var request = URLRequest(url: url, timeoutInterval: 35)
    request.httpMethod = "PUT"
    request.setValue("Bearer " + settings.token, forHTTPHeaderField: "Authorization")
    request.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
    let (_, response) = try await URLSession.shared.upload(for: request, fromFile: file, delegate: NoPreviewRedirect())
    guard (response as? HTTPURLResponse)?.statusCode == 204 else { throw URLError(.badServerResponse) }
  }
}

extension AppDelegate {
  @objc func prepareReviewPhotos(_ sender: NSMenuItem) {
    guard !preparingReview else { return }
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.prompt = "Chọn thư mục ảnh Review"
    guard panel.runModal() == .OK, let folder = panel.url else { return }
    let alert = NSAlert()
    alert.messageText = "Tạo ảnh xem trước 600 và 2400 px"
    var settings: ReviewPreviews.Settings?
    if FileManager.default.fileExists(atPath: ReviewPreviews.settingsURL.path) {
      guard let data = try? Data(contentsOf: ReviewPreviews.settingsURL),
            let config = try? JSONDecoder().decode(ReviewPreviews.Settings.self, from: data),
            config.origin.range(of: "^https://[a-zA-Z0-9.-]+$", options: .regularExpression) != nil,
            config.token.count >= 32 else {
        alert.messageText = "Cấu hình ~/.dp-review.json không hợp lệ"
        alert.runModal()
        return
      }
      settings = config
    }
    alert.informativeText = "Xử lý cả thư mục con của " + folder.path + ". " +
      (settings.map { "Chỉ gửi ảnh xem trước đến " + $0.origin } ?? "Chưa cấu hình Cloudflare. Chỉ lưu trên Mac.")
    alert.addButton(withTitle: settings == nil ? "Tạo trên Mac" : "Tạo và tải lên")
    alert.addButton(withTitle: "Hủy")
    guard alert.runModal() == .alertFirstButtonReturn else { return }
    preparingReview = true
    sender.isEnabled = false
    let title = sender.title
    sender.title = "Đang tạo ảnh Review…"
    Task { @MainActor in
      let result = await Task.detached(priority: .utility) { [settings] in
        var count = 0, errors = 0, sent = 0
        let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey],
          options: [.skipsHiddenFiles, .skipsPackageDescendants], errorHandler: { _, _ in errors += 1; return true })
        while let file = files?.nextObject() as? URL {
          guard ["jpg","jpeg","png","heic","heif","webp","tif","tiff"].contains(file.pathExtension.lowercased()),
                let info = try? file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
                info.isRegularFile == true, info.isSymbolicLink != true else { continue }
          do {
            let previews = try autoreleasepool { try ReviewPreviews.render(file, into: ReviewPreviews.output) }
            count += 1
            if let settings = settings {
              for preview in previews { try await ReviewPreviews.upload(preview, settings: settings) }
              sent += 1
            }
          } catch { errors += 1 }
        }
        return "Đã xử lý \(count) ảnh. Đồng bộ \(sent) ảnh. Số lỗi \(errors)."
      }.value
      self.preparingReview = false
      sender.title = title
      sender.isEnabled = true
      let done = NSAlert()
      done.messageText = result
      done.informativeText = ReviewPreviews.output.path
      done.runModal()
    }
  }
}
