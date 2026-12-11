# TaskFlow — Kanban có phân quyền và audit log

Ứng dụng quản lý công việc theo Kanban cho nhóm nhỏ: làm việc chung trên board, phân quyền rõ ràng theo vai trò, và mọi thay đổi quan trọng đều được ghi vào audit log.

```
apps/api   NestJS 11 + Prisma 6 + PostgreSQL   (REST, Swagger tại /api/docs)
apps/web   React 19 + Vite 7 + TanStack Query + dnd-kit + Tailwind 4 + i18next (vi/en)
e2e/       Playwright (luồng chính)
```

## Chạy nhanh

Yêu cầu: Node ≥ 20, Docker.

```bash
npm install
npm approve-scripts prisma @prisma/client @prisma/engines argon2   # chỉ cần với npm ≥ 11 (đã ghi sẵn trong package.json)
npm run db:up                                   # Postgres 17 tại 127.0.0.1:55432 (DB taskflow + taskflow_test)
cp apps/api/.env.example apps/api/.env          # rồi đổi JWT_ACCESS_SECRET: openssl rand -base64 48
npm run prisma:deploy -w apps/api               # áp dụng migration
npm run seed -w apps/api                        # (tuỳ chọn) dữ liệu demo

npm run dev:api     # http://localhost:3101/api   — Swagger: http://localhost:3101/api/docs
npm run dev:web     # http://localhost:5191
```

Tài khoản demo (sau khi seed), mật khẩu `demo12345`:
`owner@demo.local`, `admin@demo.local`, `member@demo.local`, `viewer@demo.local`. Mỗi tài khoản có một vai trò trong workspace "Demo Team", nên bạn có thể đăng nhập lần lượt để thử phân quyền.

> Cổng 5191/3101 được chọn để tránh đụng các dev server khác (5173/3000). Vite chạy với `strictPort`.

## Test

```bash
npm test               # Jest: unit (policy) + integration (Supertest, DB taskflow_test)
npm run test:e2e       # Playwright: tự build và khởi động API và web
```

- **Unit** (`apps/api/src/common/permissions.spec.ts`): ma trận quyền thuần.
- **Integration** (`apps/api/test/*.int-spec.ts`): ưu tiên phân quyền và audit. Ví dụ: người ngoài nhận 404, Viewer không sửa được, Admin không đụng được Admin khác, ràng buộc một Owner ở mức DB, link mời (hash, maxUses, thu hồi, hết hạn), xoay refresh token và phát hiện tái sử dụng, audit trong giao dịch (rollback thì không có log), log vẫn còn sau khi xóa workspace.
- **E2E** (`e2e/main-flow.spec.ts`): Owner tạo workspace và board, thêm thẻ, kéo thả, kiểm tra XSS trong Markdown, tạo link mời Viewer. Viewer đăng ký qua link, chỉ xem và bình luận, đổi ngôn ngữ. Owner lọc audit log.

## Phân quyền

| Thao tác | Owner | Admin | Member | Viewer |
|---|:-:|:-:|:-:|:-:|
| Xem board chia sẻ, bình luận | ✓ | ✓ | ✓ | ✓ |
| Tạo board; thêm/sửa/kéo thả thẻ & cột; lưu trữ thẻ | ✓ | ✓ | ✓ | |
| Sửa/lưu trữ/xóa board | ✓ | ✓ | người tạo | |
| Xóa vĩnh viễn thẻ | ✓ | ✓ | người tạo thẻ | |
| Xem board **riêng tư** | ✓ | ✓ | người tạo | |
| Mời thành viên (link) | mọi vai trò* | Member/Viewer | | |
| Đổi vai trò / xóa thành viên | mọi người* | Member/Viewer | | |
| Xem & lọc audit log, đổi tên workspace | ✓ | ✓ | | |
| Chuyển quyền sở hữu, xóa workspace | ✓ | | | |
| Rời workspace | (phải chuyển quyền trước) | ✓ | ✓ | ✓ |

\* Không ai tạo được Owner thứ hai: chỉ có thể **chuyển quyền sở hữu** (Owner cũ thành Admin).

Các quyết định thiết kế:
- **Đúng một Owner**: được bảo đảm ở hai lớp. Lớp ứng dụng xử lý trong giao dịch có khóa hàng. Lớp DB có partial unique index `Membership(workspaceId) WHERE role='OWNER'`. Owner không thể rời workspace, bị xóa hay bị đổi vai trò.
- **Không lộ sự tồn tại**: không phải thành viên, hoặc không được thấy board riêng tư, thì nhận 404. Thấy được nhưng thiếu quyền thì nhận 403.
- **Board riêng tư** hiển thị cho người tạo và Owner/Admin (phục vụ quản trị). Chỉ người xem được board mới được phân công thẻ trên board đó.
- **Gỡ thành viên** thì thẻ đang giao cho họ trong workspace tự bỏ phân công.
- Toàn bộ policy nằm ở `apps/api/src/common/permissions.ts`. Frontend chỉ ẩn nút theo cờ quyền server trả về, còn server luôn là nơi kiểm tra cuối cùng.

## Audit log

- Mỗi thay đổi dữ liệu được ghi **trong cùng giao dịch** với thay đổi đó. Bảng `AuditLog` không có khóa ngoại, nên log vẫn còn khi workspace, user hay thẻ bị xóa. `actorLabel` lưu email tại thời điểm ghi.
- Hai nhóm: `DATA` (board/cột/thẻ/bình luận) và `SECURITY` (đăng nhập, thất bại đăng nhập, đổi mật khẩu, thu hồi phiên, phát hiện token bị dùng lại, mời, đổi vai trò, chuyển quyền, xóa workspace).
- Mỗi bản ghi lưu IP, user agent và metadata dạng diff `{from, to}`. **Không** lưu nội dung mô tả, bình luận, mật khẩu hay token.
- Owner/Admin xem tại tab *Audit log*, lọc theo nhóm, loại hành động, người thực hiện và khoảng ngày, có phân trang cursor. Mỗi người dùng xem được sự kiện bảo mật của chính mình ở trang *Tài khoản*.

## Bảo mật

- Mật khẩu băm bằng **argon2id**. Lúc đăng nhập luôn chạy verify kể cả khi email không tồn tại, để thời gian phản hồi không tiết lộ email.
- **Access JWT** sống 15 phút và chỉ giữ trong bộ nhớ trình duyệt. **Refresh token** nằm trong cookie `httpOnly; SameSite=Strict; Path=/api/auth`, được xoay vòng mỗi lần dùng. Nếu token cũ bị dùng lại sau 30 giây ân hạn, server thu hồi cả phiên. Mỗi request đều kiểm tra phiên, nên đăng xuất hay thu hồi phiên có hiệu lực ngay.
- Đổi mật khẩu thì đăng xuất mọi phiên khác. Người dùng có thể xem và thu hồi từng phiên.
- Link mời dùng token 256-bit, DB chỉ lưu SHA-256. Link chỉ hiển thị một lần, có hạn dùng và số lượt. Số lượt được tăng nguyên tử nên nhiều người nhận cùng lúc cũng không vượt `maxUses`.
- Helmet, rate limit (`@nestjs/throttler`: 10 req/phút/IP cho đăng nhập/đăng ký/đổi mật khẩu), ValidationPipe `whitelist + forbidNonWhitelisted`.
- Markdown render bằng `react-markdown` (bỏ HTML thô). URL được lọc qua `defaultUrlTransform` và DOMPurify, ảnh ngoài bị bỏ. Ứng dụng không dùng `dangerouslySetInnerHTML`. Redirect sau đăng nhập chỉ cho phép đường dẫn nội bộ.

## Giới hạn hiện tại / việc nên làm tiếp

- **Redis**: rate limit đang lưu trong bộ nhớ, đủ cho một instance. Khi chạy nhiều instance, cần chuyển sang storage Redis cho throttler.
- Endpoint đăng ký trả về 409 khi email đã tồn tại, tức là có thể dò email. Chấp nhận được ở quy mô MVP. Nếu cần chặn, hãy chuyển sang luồng xác minh email.
- Chưa có: quên mật khẩu (cần gửi email), đính kèm file, cập nhật realtime (hiện dữ liệu tự làm mới khi focus cửa sổ hoặc sau mỗi thao tác), khóa tài khoản sau nhiều lần đăng nhập sai (hiện chỉ có rate limit theo IP).
- **Production**: đặt `NODE_ENV=production` (cookie `Secure`, tắt Swagger). Phục vụ SPA và API cùng origin, ví dụ reverse proxy `/api` sang API. Thêm CSP cho file tĩnh của SPA.
