# Bản xem trước DP Review

## Sử dụng hằng ngày

Trên Mac Apple Silicon, mở `macos/build/DP Workflow.app`, chọn **Tệp → Tạo ảnh xem trước DP Review…** và chọn thư mục ảnh đã xuất. Ứng dụng xử lý cả thư mục con. Kiểm tra địa chỉ đích trước khi xác nhận. Khi chưa cấu hình Cloudflare, ứng dụng chỉ lưu bản xem trước trên Mac. Sau khi cấu hình, chọn lại cùng thư mục để đồng bộ.

Tiếp tục đưa ảnh gốc lên Google Drive như trước. Tên file có thể đổi. Nội dung file phải giữ nguyên để mã SHA-256 trùng với bản trên Mac. Ứng dụng không tự tải ảnh gốc lên Drive và không sửa file gốc.

Admin và khách mở bản 600 px. Khách bắt đầu zoom mới tải bản 2400 px. Bản lớn vẫn được giữ khi thu nhỏ trong cùng lượt mở ảnh. Lưới bắt đầu tải trong phạm vi 220 px quanh màn hình.

## Bật kho ảnh riêng

Có thể triển khai web mà không cần bật Cloudflare. Khi đó máy chủ vẫn tạo ảnh từ Drive nếu cache chưa có. Bản lưu riêng trên Mac chỉ giúp web giảm xử lý sau khi đồng bộ với kho R2.

1. Đăng nhập tài khoản Cloudflare đã bật R2. Chạy các lệnh sau từ thư mục dự án. Nếu bucket đã tồn tại, kiểm tra quyền sở hữu và bỏ qua lệnh tạo. Giữ bucket riêng tư, không bật r2.dev hoặc tên miền công khai cho bucket.

   ```sh
   cd cloudflare/review
   npx wrangler@4 login
   npx wrangler@4 r2 bucket create dp-review-previews
   npx wrangler@4 deploy
   npx wrangler@4 secret put REVIEW_EDGE_SECRET
   npx wrangler@4 secret put REVIEW_EDGE_UPLOAD_TOKEN
   ```

2. Dùng hai giá trị khác nhau, tạo mỗi giá trị bằng một lần chạy `openssl rand -hex 32`. Lưu trong trình quản lý mật khẩu. Worker từ chối yêu cầu khi chưa có khóa tương ứng. Không đưa khóa vào Git hay biến NEXT_PUBLIC.
3. Thêm hai giá trị tương ứng vào biến môi trường máy chủ Vercel. Đặt thêm `REVIEW_EDGE_ORIGIN` bằng địa chỉ HTTPS của Worker, không có dấu / cuối. Triển khai lại web. Render có thể dùng cùng bộ biến nếu cần.
4. Trên Mac tạo tệp `~/.dp-review.json` với quyền chỉ chủ sở hữu đọc và ghi (`chmod 600 ~/.dp-review.json`). Thay cả hai giá trị mẫu. Mac chỉ cần khóa tải lên.

   ```json
   {
     "origin": "https://dp-review-preview.example.workers.dev",
     "token": "THAY_BANG_REVIEW_EDGE_UPLOAD_TOKEN"
   }
   ```

5. Thử một thư mục nhỏ. Sau khi đồng bộ và mở lại album, kiểm tra Network. Ảnh có mã SHA-256 và phiên bản Drive sẽ được yêu cầu từ Worker. URL có chữ ký hết hạn sau 5 phút. Khi cần gia hạn, máy chủ kiểm tra lại album, vòng và quyền trước khi chuyển hướng. Nếu thiếu ảnh, đường dự phòng /api/review/image tạo bản WebP và thử ghi vào R2. Bản gốc dự phòng khi xử lý ảnh lỗi không được ghi vào R2. Khi tắt dịch vụ, gỡ ba biến môi trường web và triển khai lại.

## Dữ liệu và bảo trì

- Mac lưu JPEG trong `~/Library/Caches/com.ananstudio.dpselect/previews/v1`. Có thể xóa cache khi không chạy tác vụ. Mac hỗ trợ JPEG, PNG, HEIC, HEIF, WebP và TIFF. Nên dùng JPEG cho ảnh cưới đã xuất. JPEG không giữ độ trong suốt.
- R2 dùng đường dẫn `v1/<sha256>/<600 hoặc 2400>`. Các album có cùng nội dung dùng chung bản xem trước. Xóa album không tự xóa bản trong R2 hay trên Mac. Đặt quy tắc vòng đời R2 phù hợp thời hạn lưu ảnh của studio. Khi xóa khẩn cấp cần dọn cả cache Worker và bản cục bộ. Liên kết đã cấp có thể còn hiệu lực tối đa 5 phút.
- Worker kiểm tra chữ ký trước khi đọc cache. Cache bên trong Worker có thời hạn 24 giờ. Trình duyệt nhận cache riêng tư tới lúc liên kết hết hạn. Xem [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) và [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/).
- Kiểm tra mức sử dụng R2, Workers và Vercel sau triển khai. Chi phí phụ thuộc vào dung lượng, số lần đọc ghi và lưu lượng thực tế.
