import { test, expect } from '@playwright/test';

test('homepage has viewer, model editor and workspace cards', async ({ page }) => {
  await page.goto('launch.html');
  await expect(page.locator('.card-title', { hasText: 'Viewer' })).toBeVisible();
  await expect(page.locator('.card-title', { hasText: /^Model editor$/ })).toBeVisible();
  await expect(page.locator('.card-title', { hasText: /^Workspace$/ })).toBeVisible();
});

test('viewer card navigates to viewer.html', async ({ page }) => {
  await page.goto('launch.html');
  await page.click('.card-title:has-text("Viewer")');
  await expect(page).toHaveURL(/viewer\.html/);
});
