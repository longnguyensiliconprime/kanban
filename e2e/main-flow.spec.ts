import { expect, Page, test } from '@playwright/test';

const stamp = Date.now();
const owner = { name: 'Owner An', email: `owner${stamp}@e2e.dev`, password: 'password123' };
const viewer = { name: 'Viewer Bình', email: `viewer${stamp}@e2e.dev`, password: 'password123' };

async function register(page: Page, u: typeof owner, path = '/register') {
  await page.goto(path);
  await page.getByLabel(/Họ tên|Full name/).fill(u.name);
  await page.getByLabel('Email').fill(u.email);
  await page.getByLabel(/^(Mật khẩu|Password)$/).fill(u.password);
  await page.getByLabel(/Nhập lại mật khẩu|Confirm password/).fill(u.password);
  await page.getByRole('button', { name: /Đăng ký|Sign up/ }).click();
}

test('owner builds a board, invites a viewer, viewer is read-only, owner audits', async ({ browser }) => {
  // ---- Owner ---------------------------------------------------------------
  const ownerCtx = await browser.newContext({ locale: 'vi-VN' });
  const p = await ownerCtx.newPage();
  await register(p, owner);
  await expect(p.getByRole('heading', { name: 'Workspace của bạn' })).toBeVisible();

  await p.getByPlaceholder('Tên workspace').fill('Nhóm E2E');
  await p.getByRole('button', { name: 'Tạo workspace' }).click();
  await expect(p.getByRole('heading', { name: 'Nhóm E2E' })).toBeVisible();

  await p.getByRole('button', { name: /Tạo board/ }).click();
  await p.getByLabel('Tên board').fill('Sprint 1');
  await p.getByRole('button', { name: 'Tạo', exact: true }).click();
  await expect(p.getByRole('heading', { name: 'Sprint 1' })).toBeVisible();
  const columns = p.getByTestId('column');
  await expect(columns).toHaveCount(3);
  await expect(columns.first()).toContainText('Cần làm');

  // Thêm 2 thẻ vào cột đầu
  await columns.first().getByRole('button', { name: '+ Thêm thẻ' }).click();
  for (const title of ['Viết tài liệu', 'Sửa lỗi đăng nhập']) {
    await columns.first().getByPlaceholder('Nhập tiêu đề thẻ…').fill(title);
    await columns.first().getByPlaceholder('Nhập tiêu đề thẻ…').press('Enter');
    await expect(columns.first().getByTestId('card').filter({ hasText: title })).toBeVisible();
  }
  await columns.first().getByRole('button', { name: 'Hủy' }).click();

  // Kéo thẻ sang cột "Đang làm"
  const card = columns.first().getByTestId('card').filter({ hasText: 'Viết tài liệu' });
  const target = columns.nth(1);
  const cb = (await card.boundingBox())!;
  const tb = (await target.boundingBox())!;
  await p.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
  await p.mouse.down();
  await p.mouse.move(cb.x + cb.width / 2 + 20, cb.y + cb.height / 2, { steps: 5 });
  await p.mouse.move(tb.x + tb.width / 2, tb.y + 60, { steps: 15 });
  await p.mouse.up();
  await expect(target.getByTestId('card').filter({ hasText: 'Viết tài liệu' })).toBeVisible();
  await p.reload();
  await expect(p.getByTestId('column').nth(1).getByTestId('card').filter({ hasText: 'Viết tài liệu' })).toBeVisible();

  // Mở thẻ: đặt độ ưu tiên, mô tả Markdown có nội dung độc hại
  await p.getByTestId('card').filter({ hasText: 'Sửa lỗi đăng nhập' }).click();
  const dialog = p.getByRole('dialog');
  await dialog.getByLabel('Độ ưu tiên').selectOption('URGENT');
  await dialog.getByRole('button', { name: 'Sửa', exact: true }).click();
  await dialog.locator('textarea').first().fill('**Quan trọng** <img src=x onerror="window.__xss=1"> [link](javascript:alert(1))');
  await dialog.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(dialog.locator('strong', { hasText: 'Quan trọng' })).toBeVisible();
  expect(await p.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  await expect(dialog.locator('a[href^="javascript"]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'close' }).click();
  await expect(p.getByTestId('card').filter({ hasText: 'Sửa lỗi đăng nhập' })).toContainText('Khẩn cấp');

  // Tạo link mời Viewer
  await p.getByRole('link', { name: 'Quay lại' }).click();
  await p.getByRole('link', { name: 'Thành viên' }).click();
  await p.getByLabel('Vai trò khi tham gia').selectOption('VIEWER');
  await p.getByRole('button', { name: 'Tạo link mời' }).click();
  const inviteUrl = await p.getByTestId('invite-link').inputValue();
  expect(inviteUrl).toContain('/invite/');

  // ---- Viewer --------------------------------------------------------------
  const viewerCtx = await browser.newContext({ locale: 'vi-VN' });
  const v = await viewerCtx.newPage();
  await v.goto(inviteUrl);
  await expect(v.getByText(/Bạn được mời vào/)).toContainText('Nhóm E2E');
  await v.getByRole('link', { name: 'Đăng ký' }).click();
  await register(v, viewer, v.url().replace(/^https?:\/\/[^/]+/, ''));
  await v.getByRole('button', { name: 'Tham gia' }).click();
  await expect(v.getByRole('heading', { name: 'Nhóm E2E' })).toBeVisible();
  await expect(v.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
  await expect(v.getByRole('button', { name: /Tạo board/ })).toHaveCount(0);
  await v.getByRole('link', { name: 'Sprint 1' }).click();
  await expect(v.getByText(/chế độ chỉ xem/)).toBeVisible();
  await expect(v.getByRole('button', { name: '+ Thêm thẻ' })).toHaveCount(0);
  await v.getByTestId('card').filter({ hasText: 'Viết tài liệu' }).click();
  const vd = v.getByRole('dialog');
  await expect(vd.getByLabel('Độ ưu tiên')).toHaveCount(0);
  await vd.getByPlaceholder('Viết bình luận…').fill('Mình đã xem, ổn!');
  await vd.getByRole('button', { name: 'Gửi' }).click();
  await expect(vd.getByTestId('comment')).toContainText('Mình đã xem, ổn!');

  // Chuyển ngôn ngữ sang tiếng Anh
  await v.keyboard.press('Escape');
  await v.getByRole('button', { name: 'EN' }).click();
  await expect(v.getByText(/view-only mode/)).toBeVisible();

  // ---- Owner xem audit log -------------------------------------------------
  await p.getByRole('link', { name: 'Audit log' }).click();
  const rows = p.getByTestId('audit-row');
  await expect(rows.filter({ hasText: 'Bình luận' }).first()).toContainText(viewer.email);
  await expect(rows.filter({ hasText: 'Di chuyển thẻ' }).first()).toContainText('Cần làm → ');
  await expect(rows.filter({ hasText: 'Thành viên tham gia' })).toHaveCount(1);
  await p.getByLabel('Nhóm').selectOption('SECURITY');
  await expect(rows.filter({ hasText: 'Di chuyển thẻ' })).toHaveCount(0);
  await expect(rows.filter({ hasText: 'Tạo link mời' })).toHaveCount(1);

  await ownerCtx.close();
  await viewerCtx.close();
});
