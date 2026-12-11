import { expect, test } from '@playwright/test';

test('login page renders without horizontal overflow on tablet', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: /Đăng nhập|Sign in/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});
