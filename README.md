# TaskFlow — Kanban có phân quyền, real-time và audit log

Ứng dụng quản lý công việc theo Kanban cho nhóm nhỏ:
- Làm việc chung trên board và thấy thay đổi của nhau ngay lập tức.
- Đính kèm tài liệu vào thẻ.
- Phân quyền rõ ràng theo vai trò.
- Tự khôi phục tài khoản khi quên mật khẩu.
- Kết nối với công cụ khác qua webhook và API token.

Mọi thay đổi quan trọng đều được ghi vào audit log.

```
apps/api   NestJS 11 + Prisma 6 + PostgreSQL + Redis (BullMQ, Socket.IO)   REST, Swagger tại /api/docs
apps/web   React 19 + Vite 7 + TanStack Query + dnd-kit + Tailwind 4 + i18next (vi/en) + socket.io-client
e2e/       Playwright
PLAN.md    Kế hoạch vòng 2: ma trận quyền, rủi ro bảo mật
```

## Chạy nhanh: một lệnh

Yêu cầu: Node ≥ 20, Docker.

```bash
npm install
cp apps/api/.env.example apps/api/.env   # lần đầu; đổi JWT_ACCESS_SECRET (openssl rand -base64 48)
npm run dev
```

`npm run dev` làm lần lượt các việc sau:
1. Bật Docker: Postgres, Redis và Mailpit.
2. Chạy `prisma generate` và `migrate deploy`.
3. Seed dữ liệu demo (có thể chạy lại nhiều lần).
4. Chạy API và web cùng lúc.

| Dịch vụ | Địa chỉ |
|---|---|
| Web | http://localhost:5191 |
| API / Swagger | http://localhost:3101/api, http://localhost:3101/api/docs |
| Hộp thư giả (Mailpit), xem email xác thực, đặt lại mật khẩu, thông báo khóa | http://localhost:58025 |
| Postgres / Redis / SMTP | 127.0.0.1:55432 / 56379 / 51025 |

Tài khoản demo có mật khẩu `demo12345`: `owner@demo.local`, `admin@demo.local`, `member@demo.local`, `viewer@demo.local`. Bốn tài khoản này đều đã xác thực email, mỗi tài khoản giữ một vai trò trong workspace "Demo Team".

> Với npm ≥ 11: nếu `npm install` báo script bị chặn, chạy `npm approve-scripts prisma @prisma/client @prisma/engines argon2`. Danh sách này đã ghi sẵn trong `package.json`.
> Các cổng 5191, 3101, 55432… được chọn để tránh đụng dev server khác. Vite chạy với `strictPort`.

## Test: một lệnh

```bash
npm test             # bật Docker → Jest (unit + integration) → Playwright (tự build và khởi động API, web)
npm run test:api     # chỉ Jest
npm run test:e2e     # chỉ Playwright
```

Playwright tự khởi động API và web riêng trên cổng **3102/5192**, nên không đụng server dev đang chạy. Rate limit đăng nhập được nới cho các bộ test này.

- **Unit** (`apps/api/src/common/permissions.spec.ts`): ma trận quyền thuần.
- **Integration** (`apps/api/test/*.int-spec.ts`, DB `taskflow_test`, Redis prefix riêng, email đọc qua API của Mailpit):
  - Vòng 1: phân quyền, một Owner, link mời, xoay refresh token, audit trong giao dịch.
  - `account`: xác thực email; link chỉ dùng một lần, hết hạn, không dùng lẫn loại; quên và đặt lại mật khẩu, thu hồi mọi phiên; khóa đăng nhập, tự mở khóa, mở khóa khi đặt lại mật khẩu.
  - `tokens`: token chỉ hiện một lần; scope READ; quyền không vượt vai trò; bị hạ vai trò thì mất quyền ngay; Viewer chỉ đọc; token không chạm được tài khoản, token khác, webhook, xóa WS.
  - `attachments`: magic bytes (html đổi tên `.png` bị chặn), path traversal, giới hạn tệp và hạn mức, board riêng tư, quyền xóa, dọn tệp khi xóa thẻ, board, workspace.
  - `webhooks`: quyền; SSRF với 11 dạng địa chỉ nội bộ, kiểm tra lại khi gửi; chữ ký HMAC; thử lại có giới hạn; gửi lại; đổi secret; tắt hoặc xóa.
  - `realtime`: xác thực socket; người ngoài và board riêng tư; presence; bị đẩy khỏi phòng khi mất quyền; ghi đè được báo cho người bị ghi đè; kéo đồng thời cho kết quả nhất quán.
  - Mỗi endpoint mới có ít nhất một **test âm** dùng ID hoặc dữ liệu của người khác.
- **E2E**:
  - `main-flow`: luồng vòng 1, có thêm xác thực email qua Mailpit.
  - `round2`: hai trình duyệt cùng xem board (presence, thẻ hiện ngay, đính kèm và xem trước ảnh, thông báo ghi đè, mất kết nối rồi tự đồng bộ); quên mật khẩu qua email rồi khóa đăng nhập; API token chỉ hiện một lần; webhook gửi thử có chữ ký.
  - `responsive`: kiểm tra trên tablet.

## Phân quyền

| Thao tác | Owner | Admin | Member | Viewer |
|---|:-:|:-:|:-:|:-:|
| Xem board chia sẻ, bình luận | ✓ | ✓ | ✓ | ✓ |
| Tạo board; thêm/sửa/kéo thả thẻ & cột; lưu trữ thẻ | ✓ | ✓ | ✓ | |
| Sửa/lưu trữ/xóa board | ✓ | ✓ | người tạo | |
| Xóa vĩnh viễn thẻ | ✓ | ✓ | người tạo thẻ | |
| Xem board **riêng tư** | ✓ | ✓ | người tạo | |
| **Đính kèm**: xem, tải về | ✓ | ✓ | ✓ | ✓ |
| **Đính kèm**: tải lên | ✓ | ✓ | ✓ | |
| **Đính kèm**: xóa | mọi tệp | mọi tệp | tệp của mình | |
| **Real-time**: nhận cập nhật, presence | board được xem | board được xem | board được xem | board được xem |
| **Webhook**: tạo/sửa/xóa, lịch sử gửi, gửi lại | ✓ | ✓ | | |
| **API token** cá nhân | đọc / đọc-ghi | đọc / đọc-ghi | đọc / đọc-ghi | chỉ đọc |
| Mời thành viên (link) | mọi vai trò* | Member/Viewer | | |
| Đổi vai trò / xóa thành viên | mọi người* | Member/Viewer | | |
| Xem & lọc audit log, đổi tên workspace | ✓ | ✓ | | |
| Chuyển quyền sở hữu, xóa workspace | ✓ | | | |
| Rời workspace | (phải chuyển quyền trước) | ✓ | ✓ | ✓ |

\* Không ai tạo được Owner thứ hai: chỉ có thể **chuyển quyền sở hữu** (Owner cũ thành Admin).

Ma trận chi tiết cho từng hành động mới nằm trong [PLAN.md](PLAN.md#4-ma-trận-quyền-cho-tính-năng-mới).

- **Đúng một Owner**: bảo đảm bằng giao dịch có khóa hàng, cộng partial unique index `Membership(workspaceId) WHERE role='OWNER'`.
- **Không lộ sự tồn tại**: không phải thành viên, hoặc không được thấy board riêng tư, thì nhận 404. Thấy được nhưng thiếu quyền thì nhận 403. Quy tắc này áp dụng cả cho tệp, webhook, delivery và token.
- **Email chưa xác thực** vẫn đăng nhập được, nhưng không tạo workspace, không nhận lời mời, không tạo API token (`403 EMAIL_NOT_VERIFIED`). Tài khoản tạo trước vòng 2 được migration coi là đã xác thực.
- Policy tập trung ở `apps/api/src/common/permissions.ts`. Frontend chỉ ẩn nút theo cờ quyền server trả về.

## Tính năng vòng 2

### Đính kèm
- Tải lên nhiều tệp một lần, bằng kéo thả hoặc chọn tệp. Xem trước ảnh và PDF, tải về, xóa. Thẻ có tệp hiện biểu tượng 📎.
- Giới hạn mặc định: **10 MB mỗi tệp, 500 MB mỗi workspace, 10 tệp mỗi lần**. Loại cho phép: png, jpg, gif, webp, pdf, txt, md, csv, docx, xlsx, pptx, zip. Đổi được qua `ATTACHMENT_*`. Dung lượng đã dùng xem ở *Cài đặt* của workspace.
- Server xác định loại tệp bằng **magic bytes** khớp với đuôi tệp, không tin MIME do client gửi. Tệp lưu tại `UPLOAD_DIR`, ngoài web root, tên là UUID do server sinh.
- Khi xóa thẻ, board hoặc workspace, tệp trên đĩa được xóa sau khi commit. Có thêm job quét tệp mồ côi mỗi giờ. Xóa cột không xóa thẻ (thẻ lưu trữ được chuyển sang cột khác), nên không làm mất tệp. Lưu trữ thẻ cũng giữ nguyên tệp.

### Real-time
- Socket.IO tại `/api/socket.io`, dùng **Redis adapter** để phát sự kiện giữa nhiều instance.
- Thay đổi thẻ, cột, bình luận và tệp hiện ngay cho người đang mở cùng board. Góc phải hiện avatar những người đang xem cùng board, kèm chấm trạng thái kết nối.
- **Xung đột**: người lưu sau thắng.
  - Client gửi `baseVersion` (phiên bản thẻ đang thấy). Server khóa hàng thẻ và tra `editMeta`, nơi ghi ai sửa trường nào ở phiên bản nào.
  - Nếu lần lưu ghi đè trường mà người khác vừa sửa, **người bị ghi đè nhận thông báo** kèm giá trị cũ của họ (có nút sao chép lại). Người ghi đè cũng được báo.
  - Kéo thả đồng thời được tuần tự hóa bằng khóa hàng board, nên vị trí cuối luôn nhất quán.
  - Đang soạn mô tả mà người khác lưu thì hiện cảnh báo, và bản nháp không bị mất.
- **Mất kết nối**: Socket.IO tự kết nối lại. Khi vào lại phòng, client tải lại board và thẻ đang mở để bù phần bị lỡ.

### Khôi phục và bảo vệ tài khoản
- Đăng ký thì nhận email xác thực, hạn 24 giờ, có thể gửi lại.
- Quên mật khẩu thì nhận link đặt lại, hạn 30 phút. Endpoint luôn trả 204, nên không dò được email. Mỗi tài khoản chỉ nhận tối đa 1 email mỗi 60 giây.
- Đặt lại mật khẩu thì **mọi phiên bị đăng xuất** (socket cũng bị ngắt) và tài khoản được mở khóa. API token không bị thu hồi, để tích hợp không gãy; hãy tự thu hồi nếu nghi bị lộ.
- Link trong email dùng một lần, chỉ lưu sha256, token nằm trong `#fragment` để không vào log hay Referer.
- **Khóa đăng nhập** sau 5 lần sai liên tiếp, khóa 15 phút. Lượt thử được giữ nguyên tử trước khi kiểm tra mật khẩu, nên gửi request song song cũng không vượt được giới hạn. Server trả 423 kèm thời điểm mở khóa và gửi email báo cho chủ tài khoản. Đăng nhập đúng thì bộ đếm về 0.
- Email đi qua hàng đợi BullMQ, thử lại 5 lần. Khi chạy local, email vào **Mailpit**.

### Webhook
- Owner/Admin vào tab *Webhook* để đăng ký URL và chọn sự kiện: `card.created|updated|moved|archived|restored|deleted`, `comment.created|updated|deleted`, `member.joined|role_changed|removed|left`.
- Mỗi request có các header: `X-TaskFlow-Event`, `X-TaskFlow-Delivery` và `X-TaskFlow-Signature: t=<unix>,v1=<hex>`. Trong đó `v1 = HMAC-SHA256(secret, "<t>.<raw body>")`. Bên nhận nên so sánh bằng hàm constant-time và từ chối nếu `t` lệch quá 5 phút. Trường `id` trong payload giữ nguyên qua các lần thử lại, dùng để khử trùng lặp.

  ```js
  const [, t, v1] = /t=(\d+),v1=(\w+)/.exec(req.headers['x-taskflow-signature']);
  const ok = crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(crypto.createHmac('sha256', SECRET).update(`${t}.${rawBody}`).digest('hex')));
  ```
- **Outbox**: bản ghi delivery được tạo trong cùng transaction với thay đổi, nên rollback thì không gửi gì. Worker gửi sau khi commit, thử lại tối đa 5 lần (backoff 30 giây, 1, 2, 4, 8 phút), timeout 10 giây, không đi theo redirect. Có job quét lại delivery bị kẹt.
- Người tạo webhook mất quyền Admin (bị hạ vai trò, bị xóa, tự rời) thì webhook của họ **tự tắt** (có ghi audit). Admin khác bật lại thì thành người chịu trách nhiệm.
- Xem lịch sử gửi (payload, mã phản hồi, lỗi), gửi lại thủ công, gửi thử (`webhook.ping`), tạm tắt, đổi secret, xóa. Secret mã hóa AES-256-GCM khi lưu và chỉ hiện một lần.
- **SSRF**: chặn loopback, mạng private, link-local (gồm `169.254.169.254`), CGNAT, multicast, IPv6 ULA và IPv4-mapped. Việc kiểm tra diễn ra cả khi lưu URL lẫn ngay lúc kết nối, nhờ `lookup` tự viết, để chống DNS rebinding. Khi thử local, đặt `WEBHOOK_ALLOW_PRIVATE=true` (file `.env` dev đã bật sẵn; **tắt khi triển khai thật**).
- Payload chứa nội dung thẻ và bình luận, kể cả của board riêng tư. Lý do là chỉ Owner/Admin, những người vốn xem được mọi board, mới cấu hình được webhook.

### API token cá nhân
- Tạo ở trang *Tài khoản*: đặt tên, chọn phạm vi (chỉ đọc hoặc đọc-ghi) và hạn dùng (1–365 ngày). Token dạng `tfp_…` **chỉ hiện một lần**, DB chỉ lưu sha256. Có thể thu hồi bất cứ lúc nào.
- Gọi API với `Authorization: Bearer tfp_…`. Quyền là **giao của scope và vai trò hiện tại** trong từng workspace:
  - Scope READ chỉ dùng được GET.
  - Trong workspace mà chủ token là Viewer, token chỉ đọc được, kể cả không bình luận.
  - Bị hạ vai trò hoặc bị xóa khỏi workspace thì mất quyền ngay.
- Token **không** dùng được cho các việc sau:
  - Quản lý tài khoản, phiên và token.
  - Webhook.
  - Xóa workspace, chuyển quyền sở hữu, nhận lời mời.
  - Kết nối socket.

  Các endpoint này được đánh dấu `@SessionOnly`. Thao tác làm bằng token có `apiTokenId` trong audit log.

## Audit log

- Mỗi thay đổi dữ liệu được ghi **trong cùng giao dịch** với thay đổi đó. Bảng `AuditLog` không có khóa ngoại, nên log vẫn còn khi workspace, user hay thẻ bị xóa.
- Nhóm `DATA` gồm board, cột, thẻ, bình luận và **tệp đính kèm**.
- Nhóm `SECURITY` gồm:
  - Đăng nhập, đăng nhập sai, **khóa đăng nhập**.
  - Đổi và **đặt lại mật khẩu**, **xác thực email**, thu hồi phiên.
  - Mời, đổi vai trò, chuyển quyền, xóa workspace.
  - **Webhook**, **API token**.
- Metadata là diff `{from, to}`. Log **không** lưu nội dung mô tả, bình luận, tệp, mật khẩu hay token. Trường hợp ghi đè được ghi trong `overwrote`.
- Owner/Admin lọc theo nhóm, hành động, người thực hiện và ngày, phân trang bằng cursor. Mỗi người dùng xem sự kiện bảo mật của chính mình ở trang *Tài khoản*.

Kết quả tự review bảo mật và các lỗi đã sửa: [PLAN.md §7](PLAN.md#7-kết-quả-tự-review-bảo-mật-sau-khi-code-xong).

## Bảo mật (tóm tắt; chi tiết rủi ro và biện pháp ở [PLAN.md §6](PLAN.md#6-rủi-ro-bảo-mật-chính-và-cách-xử-lý))

- Mật khẩu băm bằng argon2id. Lúc đăng nhập luôn chạy verify kể cả khi email không tồn tại, để không lộ email qua thời gian phản hồi.
- **Access JWT** sống 15 phút và chỉ nằm trong bộ nhớ. **Refresh token** nằm trong cookie `httpOnly; SameSite=Strict`, xoay vòng mỗi lần dùng, và nếu bị dùng lại thì cả phiên bị thu hồi. Socket xác thực bằng access token trong handshake, không dùng cookie, và có kiểm tra Origin.
- Tệp tải về luôn có `Content-Disposition`, `nosniff` và CSP `sandbox`. Client tải tệp bằng `fetch` có header rồi tạo blob URL với MIME đã được server kiểm tra, nên token không bao giờ nằm trong URL.
- Helmet, rate limit theo IP, ValidationPipe `whitelist + forbidNonWhitelisted`, Markdown an toàn (react-markdown + DOMPurify, không dùng `dangerouslySetInnerHTML`).

## Giới hạn hiện tại / việc nên làm tiếp

- Worker (email, webhook) chạy trong tiến trình API. Muốn tách riêng thì đặt `WORKERS_ENABLED=false` ở API và chạy thêm một tiến trình worker (chưa có entrypoint riêng).
- Rate limit (`@nestjs/throttler`) vẫn lưu trong bộ nhớ của từng instance. Real-time và hàng đợi đã dùng Redis. Khi scale ngang, cần chuyển throttler sang storage Redis.
- Khóa đăng nhập có thể bị kẻ xấu lợi dụng để khóa tài khoản người khác (DoS). Mức độ được hạn chế vì khóa chỉ 15 phút, có throttle theo IP, chủ tài khoản được báo qua email và có thể mở khóa bằng cách đặt lại mật khẩu. Ngoài ra, phản hồi 423 cho thấy email có tồn tại; đây là đánh đổi để người dùng biết mình bị khóa.
- Đăng ký vẫn trả 409 khi email đã tồn tại (giữ nguyên API vòng 1).
- Lưu trữ tệp hiện chỉ có bản local (`FileStorage`). Có thể thay bằng bản S3-compatible với cùng interface.
- **Production**:
  - Đặt `NODE_ENV=production` (cookie `Secure`, tắt Swagger), `WEBHOOK_ALLOW_PRIVATE=false`, `APP_ENCRYPTION_KEY` riêng và SMTP thật.
  - Phục vụ SPA và API cùng origin, có proxy cho WebSocket.
