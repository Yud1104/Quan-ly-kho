# Quản lý kho

Ứng dụng web quản lý kho nhiều người dùng, xây dựng bằng Node.js, Express và SQLite. Dữ liệu được lưu trên máy chủ, không nằm trong trình duyệt. Mọi lần nhập, xuất, mượn, trả, kiểm kê và điều chỉnh tồn đều được ghi vào nhật ký.

## Yêu cầu

- Node.js 20 trở lên
- npm

## Chạy lần đầu

```bash
npm install
npm run admin:create -- admin
npm start
```

Lệnh tạo tài khoản quản trị sẽ hỏi mật khẩu hai lần; mật khẩu phải có ít nhất 12 ký tự. Mở `http://localhost:3000` và đăng nhập bằng tài khoản vừa tạo. Không có tài khoản mặc định hay mật khẩu mặc định.

## Cấu hình vận hành

Sao chép `.env.example` thành `.env` và đặt `SESSION_SECRET` thành chuỗi ngẫu nhiên dài tối thiểu 32 ký tự. Trong môi trường production, ứng dụng từ chối khởi động nếu chưa cấu hình khóa này và chỉ bật cookie bảo mật qua HTTPS.

Các biến môi trường:

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `PORT` | `3000` | Cổng web |
| `NODE_ENV` | `development` | Đặt `production` khi triển khai |
| `SESSION_SECRET` | Tạo ngẫu nhiên trong môi trường phát triển | Khóa ký session |
| `DATABASE_FILE` | `./data/warehouse.sqlite` | Đường dẫn tệp SQLite |

Tạo thêm tài khoản trong tab **Người dùng**. Nhân viên được thao tác nhập, xuất, mượn và trả; quản trị viên có thêm quyền sửa danh mục, kiểm kê, quản lý tài khoản và sao lưu.

## Tính năng

- Tổng quan số lượng sở hữu, khả dụng, đang mượn, tồn thấp và phiếu quá hạn.
- Tìm kiếm, lọc mặt hàng, cảnh báo tồn tối thiểu và xuất danh mục ra CSV.
- Nhập/xuất kho có kiểm tra tồn khả dụng ở phía máy chủ.
- Theo dõi phiếu mượn, trả nhiều lần, hạn trả, quá hạn và hủy phiếu có lưu dấu vết.
- Kiểm kê và ghi nhận chênh lệch tồn vào nhật ký.
- Lịch sử có bộ lọc ngày/loại, người thao tác và tải CSV.
- Quản lý tài khoản theo vai trò, mật khẩu băm, session bảo mật và giới hạn thử đăng nhập.
- Sao lưu JSON không chứa thông tin xác thực; khôi phục có xác thực cấu trúc và hỗ trợ tệp sao lưu của phiên bản HTML cũ.

## Sao lưu và triển khai

Quản trị viên có thể tải hoặc khôi phục bản sao lưu JSON trong tab **Kiểm kê**. Trước khi nhập tệp, hệ thống xác thực dữ liệu và hiển thị xác nhận vì nội dung khôi phục sẽ thay thế toàn bộ hàng hóa, phiếu mượn và giao dịch hiện tại. Tài khoản không bị thay đổi. Hãy sao lưu cả thư mục dữ liệu (mặc định `data/`) theo lịch riêng để có thể khôi phục toàn bộ cơ sở dữ liệu, bao gồm cả tài khoản và session.

Khi triển khai cho nhiều người dùng, đặt ứng dụng sau HTTPS và dùng ổ đĩa bền vững cho tệp SQLite. SQLite phù hợp cho một máy chủ ứng dụng quy mô nhỏ; nếu cần chạy nhiều máy chủ song song, nên chuyển sang PostgreSQL.

## Kiểm tra

```bash
npm test
```
