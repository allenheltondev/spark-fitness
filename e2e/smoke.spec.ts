import { expect, test } from '@playwright/test';

test('loads the app on a phone', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Today · Spark');
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});
