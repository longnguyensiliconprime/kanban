# TaskFlow vòng 2: kế hoạch

Mở rộng TaskFlow vòng 1 với 5 nhóm tính năng: đính kèm, real-time, khôi phục tài khoản, webhook, API token. Mọi tính năng, vai trò, ràng buộc và API của vòng 1 được giữ nguyên. Thay đổi database chỉ qua migration Prisma.

## 1. Quyết định đã chốt với người dùng

| Câu hỏi | Quyết định |
|---|---|
| Hai người cùng sửa một thẻ | Người lưu sau thắng. Người có thay đổi bị ghi đè được báo qua real-time, kèm giá trị cũ của họ. Kéo thả xử lý giống vậy. |
| Chưa xác thực email | Vẫn đăng nhập được, có banner nhắc. Chưa xác thực thì không tạo workspace, không nhận lời mời, không tạo API token. Tài khoản cũ và tài khoản demo được coi là đã xác thực (migration đặt `emailVerifiedAt = createdAt`). |
| Webhook tới địa chỉ nội bộ | Chặn IP nội bộ, kiểm tra cả sau khi phân giải DNS và khi kết nối. Biến `WEBHOOK_ALLOW_PRIVATE=true` mở ra để thử ở máy local. |
| Giới hạn tệp | 10 MB mỗi tệp, 500 MB mỗi workspace. Loại cho phép: png, jpg, gif, webp, pdf, txt, md, csv, docx, xlsx, pptx, zip. Không cho svg và html. Đổi được bằng biến môi trường. |

## 2. Mặc định tôi tự chọn (đổi được qua `.env`)

- Khóa đăng nhập sau **5 lần sai liên tiếp**, khóa trong **15 phút**, gửi email báo. Đăng nhập đúng thì đặt lại bộ đếm. Đặt lại mật khẩu thì mở khóa ngay.
- Link đặt lại mật khẩu hết hạn sau **30 phút**, link xác thực email sau **24 giờ**. Cả hai chỉ dùng một lần. Tạo link mới thì link cũ hết hiệu lực. Gửi lại email xác thực tối đa 1 lần mỗi 60 giây.
- Đặt lại mật khẩu (khi chưa đăng nhập) thu hồi **mọi** phiên đăng nhập. API token **không** bị thu hồi, để tích hợp không bị gãy; người dùng thu hồi token trong trang Tài khoản. Đổi mật khẩu khi đang đăng nhập vẫn giữ phiên hiện tại như vòng 1.
- Webhook thử gửi lại tối đa **5 lần** với backoff lũy thừa (30 giây, 1, 2, 4, 8 phút), timeout 10 giây, không đi theo redirect. Tối đa 20 webhook mỗi workspace.
- API token có hạn **1 đến 365 ngày**, bắt buộc chọn. Định dạng `tfp_<43 ký tự>`, chỉ lưu sha256. Tối đa 20 token còn hiệu lực mỗi người.
- Real-time dùng Socket.IO. Khi kết nối lại, client vào lại board và tải lại dữ liệu board và thẻ đang mở. Cách này đơn giản và chắc chắn hơn việc phát lại từng sự kiện bị lỡ.
- Email gửi qua BullMQ, thử lại 5 lần. Khi chạy local, email đi vào Mailpit (http://localhost:58025).

## 3. Các bước

1. **Hạ tầng.** Thêm Redis (127.0.0.1:56379) và Mailpit (SMTP 51025, giao diện 58025) vào docker-compose. Thêm `npm run dev` (chỉ một lệnh: bật Docker, chạy migrate và seed, chạy API và web) và `npm test` (chỉ một lệnh: bật Docker, chạy test API rồi Playwright).
2. **Schema và migration.**
   - Thêm cột vào `User`: `emailVerifiedAt`, `failedLoginCount`, `lockedUntil`.
   - Thêm cột `version` và `editMeta` vào `Card`.
   - Thêm bảng `EmailToken`, `Attachment`, `Webhook`, `WebhookDelivery`, `ApiToken`.
   - Thêm cột `apiTokenId` vào `AuditLog`.
   - Mọi thay đổi chỉ thêm mới, không đổi hay xóa cột cũ.
3. **Nền tảng.**
   - Guard xác thực chung cho JWT và API token.
   - Giữ ngữ cảnh xác thực của request bằng AsyncLocalStorage.
   - `EventsService` gom sự kiện trong transaction. Sau khi commit, nó phát real-time và đưa webhook vào hàng đợi; bản ghi delivery được tạo trong chính transaction đó (outbox).
   - Tạo `QueueService` (BullMQ) và `MailService` (Nodemailer, mẫu email song ngữ).
4. **Khôi phục tài khoản:** xác thực email, quên và đặt lại mật khẩu, khóa đăng nhập, giới hạn tính năng khi chưa xác thực.
5. **API token:** tạo, liệt kê, thu hồi; xác thực bằng `Authorization: Bearer tfp_…`; giới hạn theo scope và vai trò.
6. **Đính kèm:** tải lên (multipart), kiểm tra loại tệp bằng magic bytes, kiểm tra dung lượng (khóa hàng workspace), tải về hoặc xem trước, xóa, dọn tệp khi xóa thẻ, board hoặc workspace, quét tệp mồ côi định kỳ.
7. **Real-time:** Gateway Socket.IO dùng Redis adapter.
   - Xác thực khi kết nối và mỗi lần vào board.
   - Hiện ai đang xem board (presence).
   - Kiểm tra lại quyền khi thành viên bị xóa, đổi vai trò hoặc board đổi chế độ hiển thị.
   - Báo xung đột khi thay đổi bị ghi đè.
8. **Webhook:** CRUD, ký HMAC, chống SSRF, thử lại, lịch sử gửi, gửi lại thủ công, gửi thử (ping), đổi secret.
9. **Frontend:**
   - Trang quên mật khẩu, đặt lại mật khẩu và xác thực email; banner nhắc xác thực.
   - Phần API token trong Tài khoản; tab Webhook.
   - Đính kèm trong thẻ, có kéo thả và xem trước.
   - Presence, trạng thái kết nối và thông báo ghi đè trên board.
   - Đầy đủ tiếng Việt và tiếng Anh.
10. **Test:**
    - Mỗi endpoint mới có ít nhất một test âm về phân quyền, dùng dữ liệu hoặc ID của người khác.
    - Có test tích hợp cho socket, Mailpit và webhook nhận thật.
    - Thêm kịch bản Playwright.
11. **Tự review bảo mật** toàn bộ phần thay đổi, sửa những gì tìm thấy, cập nhật README.

## 4. Ma trận quyền cho tính năng mới

Ký hiệu: ✅ được, ❌ bị từ chối. Người ngoài workspace, hoặc không được xem board riêng tư, luôn nhận **404** (không lộ sự tồn tại). Thành viên thấy tài nguyên nhưng thiếu quyền nhận **403**.

### Đính kèm

| Hành động | Owner | Admin | Member | Viewer | Ngoài WS / không thấy board |
|---|---|---|---|---|---|
| Xem danh sách, tải về, xem trước | ✅ | ✅ | ✅ | ✅ | 404 |
| Tải lên (board chưa lưu trữ, thẻ chưa lưu trữ) | ✅ | ✅ | ✅ | ❌ 403 | 404 |
| Xóa tệp của mình | ✅ | ✅ | ✅ | ❌ 403 | 404 |
| Xóa tệp của người khác | ✅ | ✅ | ❌ 403 | ❌ 403 | 404 |
| Xem dung lượng đã dùng của workspace | ✅ | ✅ | ✅ | ✅ | 404 |

### Real-time

| Hành động | Owner | Admin | Member | Viewer | Ngoài WS / không thấy board |
|---|---|---|---|---|---|
| Kết nối socket (cần access token còn hạn, phiên còn hiệu lực) | ✅ | ✅ | ✅ | ✅ | ✅ (chỉ kết nối) |
| Vào phòng board, nhận sự kiện và presence | ✅ mọi board | ✅ mọi board | ✅ board được xem | ✅ board được xem | ❌ từ chối |
| Bị đẩy khỏi phòng khi mất quyền (bị xóa khỏi WS, board thành riêng tư, phiên bị thu hồi) | — | — | ✅ | ✅ | — |

### Webhook (theo workspace)

| Hành động | Owner | Admin | Member | Viewer | Ngoài WS |
|---|---|---|---|---|---|
| Xem danh sách, lịch sử gửi | ✅ | ✅ | ❌ 403 | ❌ 403 | 404 |
| Tạo, sửa, bật/tắt, xóa, đổi secret, gửi thử, gửi lại | ✅ | ✅ | ❌ 403 | ❌ 403 | 404 |
| Thao tác qua API token | ❌ 403 (chỉ phiên đăng nhập) | ❌ 403 | — | — | — |

### API token (cá nhân)

| Hành động | Owner | Admin | Member | Viewer | Người khác |
|---|---|---|---|---|---|
| Tạo token cho chính mình (cần email đã xác thực) | ✅ đọc / đọc-ghi | ✅ đọc / đọc-ghi | ✅ đọc / đọc-ghi | ✅ chỉ đọc (*) | — |
| Liệt kê, thu hồi token của mình | ✅ | ✅ | ✅ | ✅ | token người khác: 404 |
| Gọi API bằng token scope READ | chỉ GET | chỉ GET | chỉ GET | chỉ GET | — |
| Gọi API bằng token scope WRITE | theo vai trò hiện tại | theo vai trò hiện tại | theo vai trò hiện tại | trong WS mà người đó là Viewer: chỉ GET | — |
| Dùng token cho tài khoản, token, xóa WS, chuyển quyền sở hữu, webhook | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 | — |

(*) Token thuộc về người dùng, không thuộc về workspace. Người không có vai trò từ Member trở lên ở bất kỳ workspace nào chỉ tạo được token READ. Ngoài ra, ở mỗi request, token WRITE trong workspace mà chủ token là Viewer vẫn chỉ được đọc. Quyền luôn được tính lại theo vai trò **hiện tại**: bị hạ vai trò hoặc bị xóa khỏi workspace thì token mất quyền ngay.

### Khôi phục tài khoản

| Hành động | Ai |
|---|---|
| Quên mật khẩu, đặt lại bằng link, xác thực email bằng link | Công khai; link là bằng chứng |
| Gửi lại email xác thực | Người dùng đã đăng nhập, chưa xác thực |
| Tạo workspace, nhận lời mời, tạo API token | Chỉ khi email đã xác thực (403 `EMAIL_NOT_VERIFIED` nếu chưa) |

## 5. Sự kiện mới trong audit log

| Action | Nhóm |
|---|---|
| `attachment.uploaded`, `attachment.deleted` | DATA |
| `auth.email_verified`, `auth.verification_sent`, `auth.password_reset_requested`, `auth.password_reset`, `auth.account_locked`, `auth.login_locked` | SECURITY |
| `webhook.created`, `webhook.updated`, `webhook.deleted`, `webhook.secret_rotated`, `webhook.redelivered` | SECURITY |
| `token.created`, `token.revoked` | SECURITY |

Thao tác thực hiện bằng API token ghi thêm `apiTokenId` vào bản ghi audit.

## 6. Rủi ro bảo mật chính và cách xử lý

| # | Rủi ro | Biện pháp |
|---|---|---|
| 1 | **IDOR**: dùng ID tệp, webhook, token hoặc delivery của workspace hay người khác | Mọi truy cập đi qua `AccessService`, xác định quyền từ tài nguyên cha (thẻ → board → workspace). Token và webhook lọc theo `userId` hoặc `workspaceId`. Test âm cho từng endpoint. |
| 2 | **Tệp độc** (XSS qua html/svg, giả đuôi) | Danh sách trắng theo đuôi, khớp magic bytes. Không lưu MIME do client gửi. Tải về luôn có `attachment`, `nosniff` và CSP `sandbox`. Chỉ ảnh và PDF được xem trước. Client tải qua `fetch` có header rồi tạo blob với MIME đã kiểm. |
| 3 | **Path traversal** khi lưu tệp | Tên lưu trên đĩa là UUID do server tạo, nằm ngoài web root. Tên gốc chỉ để hiển thị, đã làm sạch. |
| 4 | **Vượt hạn mức** do upload song song | Khóa hàng `Workspace` (`FOR UPDATE`) khi kiểm tra và ghi. Multer giới hạn kích thước và số tệp trước khi ghi đĩa. |
| 5 | **SSRF qua webhook** | Chỉ http/https, không có user:pass trong URL. Kiểm IP khi tạo và ngay lúc kết nối (custom `lookup`, chống DNS rebinding). Chặn loopback, private, link-local (169.254, metadata cloud), CGNAT, multicast, IPv6 ULA và IPv4-mapped. Không theo redirect. Chỉ đọc tối đa 1 KB phản hồi. |
| 6 | **Giả mạo hoặc replay webhook** | Header `X-TaskFlow-Signature: t=<unix>,v1=<HMAC-SHA256(secret, t + "." + body)>`. Secret mã hóa AES-256-GCM khi lưu và chỉ hiện một lần. Hướng dẫn bên nhận kiểm tra `t` trong 5 phút. |
| 7 | **Lộ token** (API token, link reset, link xác thực) | Chỉ lưu sha256. Token chỉ hiện một lần. Link email đặt token trong `#fragment` để không đi vào log server hay Referer. Có hạn dùng, dùng một lần (`UPDATE … WHERE usedAt IS NULL`). |
| 8 | **Dò email** (forgot password, đăng ký) | Forgot-password luôn trả 204, kể cả với email không tồn tại. Giới hạn tần suất theo IP. Vòng 1 vẫn để đăng ký trả lỗi 409 khi email đã có (đây là đánh đổi đã chấp nhận). |
| 9 | **Brute force và khóa tài khoản người khác (DoS)** | Khóa tạm 15 phút rồi tự mở. Throttle theo IP. Email báo cho chủ tài khoản. Đặt lại mật khẩu mở khóa ngay. Bản ghi `auth.login_locked` giúp nhận diện tấn công. |
| 10 | **Token vượt quyền** | Quyền tính theo vai trò hiện tại cộng scope. READ chỉ cho GET. Các endpoint nhạy cảm đánh dấu `@SessionOnly`. Token không tạo được token khác. |
| 11 | **Rò sự kiện real-time** sang người không có quyền | Kiểm tra quyền khi vào phòng. Kiểm tra lại khi có sự kiện thành viên hay hiển thị board, và định kỳ 60 giây cho phiên bị thu hồi. Sự kiện chỉ chứa dữ liệu mà người trong phòng đã được xem. |
| 12 | **CSWSH**: kết nối socket từ trang khác | Xác thực bằng access token trong `auth` của handshake, không dùng cookie. Kiểm tra `Origin` theo `WEB_ORIGIN`. |
| 13 | **Mất tệp hoặc tệp mồ côi** khi xóa | Xóa tệp sau khi transaction commit. Có job quét định kỳ để dọn tệp không còn bản ghi. |
| 14 | **Chèn nội dung vào email** | Mẫu email chỉ dùng văn bản thuần và URL dựng từ `WEB_ORIGIN` cấu hình, không dùng Host header. Tên người dùng được escape trong bản HTML. |

## 7. Kết quả tự review bảo mật (sau khi code xong)

Phần thay đổi được review hai lượt:
1. Tôi tự review.
2. Một agent review độc lập, chỉ đọc code, không được biết trước kết luận của tôi.

Mọi phát hiện dưới đây đều đã sửa và có test hồi quy.

| # | Vấn đề tìm thấy | Mức | Đã sửa |
|---|---|---|---|
| R1 | Bộ lọc SSRF chặn **mọi** IPv4 công khai. `BlockList` của Node áp luật IPv6 `::ffff:0:0/96` lên cả IPv4, nên webhook thật không gửi được khi `WEBHOOK_ALLOW_PRIVATE=false`. | Cao (chức năng) | Tách hai danh sách IPv4 và IPv6. Thêm unit test và test tích hợp: IP công khai phải được chấp nhận. |
| R2 | Khóa đăng nhập bị vượt bằng nhiều request song song: mọi request đều qua bước kiểm tra khóa trước khi lần sai thứ 5 kịp ghi. | Trung bình | Giữ lượt thử nguyên tử (`UPDATE … WHERE lockedUntil IS NULL OR lockedUntil <= now() RETURNING`) **trước** khi kiểm tra mật khẩu. Kiểm tra lại khóa trong transaction đăng nhập thành công. Test bắn 15 request song song. |
| R3 | Race khi vào phòng socket: một lần `board:join` đã qua kiểm tra quyền có thể vào phòng sau khi `revalidateBoard` chạy xong, nên người vừa mất quyền vẫn nhận sự kiện. | Trung bình | Đổi thành kiểm tra, vào phòng, rồi kiểm tra lại; thất bại thì rời phòng. |
| R4 | Webhook vẫn gửi dữ liệu tới URL của Admin đã bị hạ vai trò hoặc bị xóa. | Trung bình | Tự tắt webhook của người tạo khi họ mất quyền Admin, bị xóa hoặc tự rời workspace (có audit `reason`). Ai bật lại thì thành người chịu trách nhiệm. |
| R5 | Ngữ cảnh API token của người gọi bị áp lên các lần kiểm tra quyền cho người **khác** trong cùng request: Admin dùng token đổi vai trò thì Viewer bị đẩy khỏi phòng real-time. | Thấp | `assertTokenWriteAllowed` chỉ áp khi membership thuộc chính chủ token. |
| R6 | Người khác có thể giả `X-Client-Id` để một tab bỏ qua thay đổi của họ. | Thấp | Client chỉ bỏ qua sự kiện khi khớp **cả** `actorId` của mình lẫn mã tab. |
| R7 | Link đặt lại mật khẩu và xác thực email nằm nguyên văn trong job BullMQ được giữ lại ở Redis (AOF). | Thấp | Job email xóa ngay khi xong (`removeOnComplete: true`); job lỗi chỉ giữ 1 giờ. |
| R8 | Bên nhận webhook trả lời nhỏ giọt có thể giữ worker hàng giờ, vì `timeout` chỉ tính lúc socket im lặng. | Thấp | Thêm hạn chót tổng `WEBHOOK_TIMEOUT_MS`. |
| R9 | Quên mật khẩu không giới hạn theo tài khoản: kẻ xấu liên tục làm mất hiệu lực link hợp lệ và spam hộp thư nạn nhân. | Thấp | Mỗi tài khoản 60 giây một lần (`EMAIL_COOLDOWN_SECONDS`), dùng chung với gửi lại email xác thực. |
| R10 | Các dạng IPv4-compatible (`::7f00:1`) và SIIT (`::ffff:0:a.b.c.d`) chưa bị chặn. | Thấp | Chặn `::/96` và `::ffff:0:0:0/96`. |
| R11 | Đóng một `<dialog>` lồng bên trong (hộp xác nhận, xem trước) làm đóng luôn modal thẻ, vì React lan sự kiện `close`. | Lỗi UX (có từ vòng 1) | `Modal` chỉ xử lý `close` của chính nó. |

Rủi ro chấp nhận (ghi trong README): khóa đăng nhập có thể bị lợi dụng để khóa tài khoản người khác (DoS, giới hạn 15 phút); mã 423 cho biết email có tồn tại; payload webhook chứa dữ liệu của board riêng tư (chỉ Owner/Admin cấu hình được webhook).
