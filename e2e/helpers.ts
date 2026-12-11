import { expect, Page } from '@playwright/test';

export const MAILPIT = process.env.MAILPIT_API ?? 'http://127.0.0.1:58025';

export interface E2EUser { name: string; email: string; password: string }

export async function register(page: Page, u: E2EUser, path = '/register') {
  await page.goto(path);
  await page.getByLabel(/Họ tên|Full name/).fill(u.name);
  await page.getByLabel('Email').fill(u.email);
  await page.getByLabel(/^(Mật khẩu|Password)$/).fill(u.password);
  await page.getByLabel(/Nhập lại mật khẩu|Confirm password/).fill(u.password);
  await page.getByRole('button', { name: /Đăng ký|Sign up/ }).click();
}

/** Lấy link mới nhất (chứa `pathPart`) trong email gửi tới `to` qua API của Mailpit. */
export async function mailLink(to: string, pathPart: string, notEqual?: string): Promise<string> {
  let link = '';
  await expect.poll(async () => {
    const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const { messages } = (await r.json()) as { messages: { ID: string }[] };
    for (const m of messages) {
      const full = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { Text: string };
      const found = new RegExp(`https?://\\S+${pathPart}#token=[A-Za-z0-9_-]+`).exec(full.Text)?.[0];
      if (found && found !== notEqual) { link = found; return true; }
    }
    return false;
  }, { timeout: 15_000 }).toBe(true);
  return link;
}

/** Mở link xác thực trong email (đang đăng nhập) rồi quay lại `back`. */
export async function verifyEmail(page: Page, email: string, back = '/') {
  await page.goto(await mailLink(email, '/verify-email'));
  await expect(page.getByText(/Email đã được xác thực|Your email is verified/)).toBeVisible();
  await page.goto(back);
}
