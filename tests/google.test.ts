import { afterEach, describe, expect, it, vi } from "vitest";
import { extractFolderId, matchesAlbumSearch, normalizeSearchText, openDriveReviewPhoto, scanFolder } from "@/lib/google";
import type { Photo } from "@/lib/types";

const drive = vi.hoisted(() => ({
  files: { get: vi.fn(), list: vi.fn() },
  revisions: { get: vi.fn() }
}));
vi.mock("googleapis", () => ({
  google: { auth: { JWT: class {} }, drive: () => drive, sheets: () => ({}) }
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("extractFolderId", () => {
  const id = "1AbC_defGhijkLMNopQRstuVWXyz";

  it("đọc ID từ link thư mục Drive", () => {
    expect(extractFolderId(`https://drive.google.com/drive/folders/${id}?usp=sharing`)).toBe(id);
  });

  it("đọc ID từ query id", () => {
    expect(extractFolderId(`https://drive.google.com/open?id=${id}`)).toBe(id);
  });

  it("chấp nhận ID thuần và từ chối input không hợp lệ", () => {
    expect(extractFolderId(id)).toBe(id);
    expect(extractFolderId("không phải link Drive")).toBe("");
  });
});

describe("tìm kiếm album thông minh", () => {
  const title = "19/7 Hồng Ngọc & Trần Quang";

  it("khớp từ nằm giữa tên album", () => {
    expect(matchesAlbumSearch(title, "Hồng Ngọc")).toBe(true);
  });

  it("không phân biệt dấu, hoa thường và thứ tự khoảng trắng", () => {
    expect(matchesAlbumSearch(title, "  hong   NGOC ")).toBe(true);
    expect(matchesAlbumSearch(title, "tran quang")).toBe(true);
  });

  it("khớp nhiều phần ở các vị trí khác nhau", () => {
    expect(matchesAlbumSearch(title, "19 ngọc quang")).toBe(true);
    expect(matchesAlbumSearch(title, "minh ngọc")).toBe(false);
  });

  it("chuẩn hoá chữ đ và dấu câu", () => {
    expect(normalizeSearchText("Đặng-Hà")).toBe("dang ha");
  });
});

describe("Drive revisions for photo review", () => {
  it("records the new revision for the same file across two scans and requests each round's content", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", "test@example.com");
    vi.stubEnv("GOOGLE_PRIVATE_KEY", "test-key");
    vi.stubEnv("GOOGLE_DATA_SPREADSHEET_ID", "test-sheet");
    const photos: Photo[] = [];
    const image = { id: "photo1", name: "01.jpg", mimeType: "image/jpeg" };
    drive.files.list
      .mockResolvedValueOnce({ data: { files: [{ ...image, headRevisionId: "v1" }] } })
      .mockResolvedValueOnce({ data: { files: [{ ...image, headRevisionId: "v2", sha256Checksum: "hash2" }] } });
    await scanFolder("same-folder", "", photos, true, "", new Set(), true);
    await scanFolder("same-folder", "", photos, true, "", new Set(), true);
    expect(drive.files.list.mock.calls[0][0].fields).toContain("headRevisionId");
    expect(photos.map(({ id, driveRevisionId }) => [id, driveRevisionId])).toEqual([["photo1", "v1"], ["photo1", "v2"]]);

    expect(photos[1].driveSha256).toBe("hash2");
    const head = { data: { headRevisionId: "v2" } };
    drive.files.get.mockResolvedValueOnce(head).mockResolvedValueOnce(head).mockResolvedValueOnce({ data: "new photo" }).mockResolvedValueOnce(head);
    drive.revisions.get.mockResolvedValueOnce({ data: "old photo" });
    const { signal } = new AbortController();
    await expect(openDriveReviewPhoto(photos[0], signal)).resolves.toMatchObject({ data: "old photo" });
    await expect(openDriveReviewPhoto(photos[1], signal)).resolves.toMatchObject({ data: "new photo" });
    expect(drive.revisions.get).toHaveBeenCalledExactlyOnceWith(
      { fileId: "photo1", revisionId: "v1", alt: "media" }, { responseType: "stream", signal }
    );
    expect(drive.files.get).toHaveBeenCalledWith(
      { fileId: "photo1", alt: "media", supportsAllDrives: true }, { responseType: "stream", signal }
    );
  });

  it("discards a stream replaced while the Drive file was being opened", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", "test@example.com");
    vi.stubEnv("GOOGLE_PRIVATE_KEY", "test-key");
    vi.stubEnv("GOOGLE_DATA_SPREADSHEET_ID", "test-sheet");
    const destroy = vi.fn();
    drive.files.get.mockResolvedValueOnce({ data: { headRevisionId: "old" } })
      .mockResolvedValueOnce({ data: { destroy } }).mockResolvedValueOnce({ data: { headRevisionId: "new" } });
    drive.revisions.get.mockResolvedValueOnce({ data: "old bytes" });
    const file = await openDriveReviewPhoto({ id: "same", name: "1.jpg", folder: "", driveRevisionId: "old" }, new AbortController().signal);
    expect(destroy).toHaveBeenCalledOnce();
    expect(file.data).toBe("old bytes");
    expect(drive.revisions.get.mock.calls[0][0].revisionId).toBe("old");
  });
});
