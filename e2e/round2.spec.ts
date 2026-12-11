import { APIRequestContext, Browser, expect, Page, test } from '@playwright/test';
import http from 'http';
import { AddressInfo } from 'net';
import { mailLink } from './helpers';

const stamp = Date.now();
const PASSWORD = 'password123';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKElEQVR42mNk+M9Qz0AEYBxVSF+FjP8ZGP4zUAAYRxWOKqSvQkYGBgYAkAkJ+pUL+QsAAAAASUVORK5CYII=',
  'base64',
);

interface ApiUser { id: string; email: string; name: string; token: string }

/** Tạo user qua API và xác thực email bằng link trong Mailpit (nhanh hơn đi qua UI). */
let seq = 0;
async function apiUser(request: APIRequestContext, label: string): Promise<ApiUser> {
  const email = `${label}${stamp}-${++seq}@e2e.dev`;
  const name = `${label[0].toUpperCase()}${label.slice(1)} E2E`;
  const r = await request.post('/api/auth/register', { data: { email, name, password: PASSWORD, locale: 'vi' } });
  expect(r.status()).toBe(201);
  const body = await r.json();
  const link = await mailLink(email, '/verify-email');
  const token = new URL(link).hash.split('token=')[1];
  expect((await request.post('/api/auth/verify-email', { data: { token } })).status()).toBe(200);
  return { id: body.user.id, email, name, token: body.accessToken };
}

const auth = (u: ApiUser) => ({ Authorization: `Bearer ${u.token}` });

async function login(browser: Browser, u: ApiUser): Promise<Page> {
  const ctx = await browser.newContext({ locale: 'vi-VN' });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(u.email);
  await page.getByLabel('Mật khẩu').fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByRole('heading', { name: 'Workspace của bạn' })).toBeVisible();
  return page;
}

async function setupTeam(request: APIRequestContext) {
  const owner = await apiUser(request, 'rtowner');
  const member = await apiUser(request, 'rtmember');
  const ws = await (await request.post('/api/workspaces', { headers: auth(owner), data: { name: 'Nhóm Realtime' } })).json();
  const inv = await (await request.post(`/api/workspaces/${ws.id}/invites`, { headers: auth(owner), data: { role: 'MEMBER' } })).json();
  expect((await request.post(`/api/invites/${inv.token}/accept`, { headers: auth(member) })).status()).toBe(201);
  const created = await (await request.post(`/api/workspaces/${ws.id}/boards`, {
    headers: auth(owner), data: { name: 'Bảng chung', columns: ['Cần làm', 'Đang làm', 'Xong'] },
  })).json();
  const board = await (await request.get(`/api/boards/${created.id}`, { headers: auth(owner) })).json();
  return { owner, member, ws, board };
}

test('real-time board: presence, live cards, attachments with preview, overwrite notice, reconnect sync', async ({ browser, request }) => {
  const { owner, member, board } = await setupTeam(request);
  const p = await login(browser, owner);
  const m = await login(browser, member);
  await p.goto(`/b/${board.id}`);
  await m.goto(`/b/${board.id}`);

  // Presence: mỗi bên thấy người còn lại.
  await expect(p.getByTestId('presence-user')).toHaveCount(1);
  await expect(m.getByTestId('presence-user')).toHaveCount(1);
  await expect(p.getByTestId('presence').getByRole('status')).toHaveAttribute('data-state', 'online');

  // Member thêm thẻ → Owner thấy ngay, không tải lại trang.
  const mcol = m.getByTestId('column').first();
  await mcol.getByRole('button', { name: '+ Thêm thẻ' }).click();
  await mcol.getByPlaceholder('Nhập tiêu đề thẻ…').fill('Thẻ trực tiếp');
  await mcol.getByPlaceholder('Nhập tiêu đề thẻ…').press('Enter');
  await mcol.getByRole('button', { name: 'Hủy' }).click();
  await expect(p.getByTestId('card').filter({ hasText: 'Thẻ trực tiếp' })).toBeVisible();

  // Owner đính kèm ảnh (chọn tệp) → member thấy 📎 1; xem trước ảnh.
  await p.getByTestId('card').filter({ hasText: 'Thẻ trực tiếp' }).click();
  const dialog = p.getByRole('dialog');
  await dialog.getByTestId('file-input').setInputFiles({ name: 'so-do.png', mimeType: 'image/png', buffer: PNG });
  await expect(dialog.getByTestId('attachment')).toContainText('so-do.png');
  await expect(m.getByTestId('card').filter({ hasText: 'Thẻ trực tiếp' }).getByTestId('attachment-count')).toContainText('1');
  await dialog.getByTestId('attachment').getByRole('button', { name: 'Xem trước' }).click();
  await expect(p.getByTestId('preview-image')).toBeVisible();
  expect(await p.getByTestId('preview-image').evaluate((img: HTMLImageElement) => img.src.startsWith('blob:'))).toBe(true);
  await p.keyboard.press('Escape');

  // Loại tệp không cho phép bị chặn.
  await dialog.getByTestId('file-input').setInputFiles({ name: 'evil.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
  await expect(dialog.getByRole('alert')).toContainText('evil.svg');

  // Xung đột: Owner sửa tiêu đề, Member (đang xem bản cũ) sửa tiếp → Owner được báo bị ghi đè.
  const cardId = new URL(p.url()).searchParams.get('card')!;
  const stale = await (await request.get(`/api/cards/${cardId}`, { headers: auth(member) })).json();
  const title = dialog.getByLabel('Tiêu đề');
  await title.fill('Tiêu đề của Owner');
  await title.press('Enter');
  await expect(m.getByTestId('card').filter({ hasText: 'Tiêu đề của Owner' })).toBeVisible();
  const r = await request.patch(`/api/cards/${cardId}`, { headers: auth(member), data: { title: 'Tiêu đề của Member', baseVersion: stale.version } });
  expect((await r.json()).overwrote[0].field).toBe('title');
  await expect(p.getByText(/vừa ghi đè thay đổi của bạn/)).toBeVisible();
  await expect(p.getByText('Giá trị của bạn: Tiêu đề của Owner')).toBeVisible();
  await expect(title).toHaveValue('Tiêu đề của Member');

  // Mất kết nối → tự kết nối lại và đồng bộ phần bị lỡ.
  await m.context().setOffline(true);
  // setOffline không cắt WebSocket đang mở → chủ động cắt transport (hook chỉ có ở bản dev).
  await m.evaluate(() => (window as unknown as { __tfSocket: { io: { engine: { close(): void } } } }).__tfSocket.io.engine.close());
  await expect(m.getByTestId('presence').getByRole('status')).toHaveAttribute('data-state', 'reconnecting', { timeout: 15_000 });
  await request.post(`/api/columns/${board.columns[1].id}/cards`, { headers: auth(owner), data: { title: 'Thẻ lúc offline' } });
  await m.context().setOffline(false);
  await expect(m.getByTestId('presence').getByRole('status')).toHaveAttribute('data-state', 'online', { timeout: 20_000 });
  await expect(m.getByTestId('card').filter({ hasText: 'Thẻ lúc offline' })).toBeVisible();

  await p.context().close();
  await m.context().close();
});

test('forgot password via email link, then lockout after repeated failures', async ({ browser, request }) => {
  const u = await apiUser(request, 'forgot');
  const ctx = await browser.newContext({ locale: 'vi-VN' });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByRole('link', { name: 'Quên mật khẩu?' }).click();
  await expect(page.getByRole('heading', { name: 'Quên mật khẩu' })).toBeVisible();
  await page.getByLabel('Email').fill(u.email);
  await page.getByRole('button', { name: 'Gửi link đặt lại' }).click();
  await expect(page.getByText(/link đặt lại mật khẩu đã được gửi/)).toBeVisible();

  const link = await mailLink(u.email, '/reset-password');
  await page.goto(link);
  await expect(page).toHaveURL(/\/reset-password$/); // token đã bị xóa khỏi thanh địa chỉ
  await page.getByLabel('Mật khẩu mới').fill('new-password-1');
  await page.getByLabel('Nhập lại mật khẩu').fill('new-password-1');
  await page.getByRole('button', { name: 'Đặt lại mật khẩu' }).click();
  await expect(page.getByText(/Đã đặt lại mật khẩu/)).toBeVisible();

  // Link chỉ dùng một lần (mở ở trang mới: cùng URL chỉ khác #fragment sẽ không tải lại trang).
  await page.goto('/login');
  await page.goto(link);
  await page.getByLabel('Mật khẩu mới').fill('another-pass-2');
  await page.getByLabel('Nhập lại mật khẩu').fill('another-pass-2');
  await page.getByRole('button', { name: 'Đặt lại mật khẩu' }).click();
  await expect(page.getByText(/Link không hợp lệ/)).toBeVisible();

  await page.goto('/login');
  await page.getByLabel('Email').fill(u.email);
  for (let i = 0; i < 5; i++) {
    await page.getByLabel('Mật khẩu').fill('wrong-password');
    await page.getByRole('button', { name: 'Đăng nhập' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
  }
  await expect(page.getByRole('alert')).toContainText('tạm bị khóa');
  await page.getByLabel('Mật khẩu').fill('new-password-1');
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByRole('alert')).toContainText('tạm bị khóa');
  await ctx.close();
});

test('API token shown once and usable; webhook created, test ping delivered and signed', async ({ browser, request }) => {
  const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { received.push({ headers: req.headers, body }); res.end('thanks'); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;

  const { owner, ws } = await setupTeam(request);
  const page = await login(browser, owner);

  // API token
  await page.goto('/account');
  const section = page.getByTestId('api-tokens');
  await section.getByLabel('Tên token').fill('CI script');
  await section.getByLabel('Phạm vi').selectOption('READ');
  await section.getByRole('button', { name: 'Tạo token' }).click();
  const token = await section.getByTestId('new-token').textContent();
  expect(token).toMatch(/^tfp_/);
  const me = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
  expect((await me.json()).email).toBe(owner.email);
  expect((await request.post('/api/workspaces', { headers: { Authorization: `Bearer ${token}` }, data: { name: 'x' } })).status()).toBe(403);
  await page.reload();
  await expect(section.getByTestId('new-token')).toHaveCount(0); // chỉ hiển thị một lần
  await section.getByRole('button', { name: 'Thu hồi' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Xác nhận' }).click();
  await expect(section.getByText('Chưa có token nào.')).toBeVisible();
  expect((await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } })).status()).toBe(401);

  // Webhook
  await page.goto(`/w/${ws.id}/webhooks`);
  await page.getByLabel('URL nhận').fill(hookUrl);
  await page.getByRole('button', { name: 'Thêm webhook' }).click();
  const secret = await page.getByTestId('webhook-secret').textContent();
  expect(secret).toMatch(/^whsec_/);
  const hook = page.getByTestId('webhook');
  await hook.getByRole('button', { name: 'Gửi thử' }).click();
  await expect(hook.getByTestId('delivery').first()).toContainText('Thành công', { timeout: 15_000 });
  expect(received[0].headers['x-taskflow-event']).toBe('webhook.ping');
  expect(String(received[0].headers['x-taskflow-signature'])).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);

  // Audit log ghi nhận token và webhook (nhóm Bảo mật).
  await page.goto(`/w/${ws.id}/audit`);
  await page.getByLabel('Nhóm').selectOption('SECURITY');
  await expect(page.getByTestId('audit-row').filter({ hasText: 'Tạo webhook' })).toHaveCount(1);

  await page.context().close();
  await new Promise((r) => server.close(r));
});
