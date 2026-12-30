import { expect, test } from '@playwright/test';

test('loads the app on a phone', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Spark');
  await expect(page.getByRole('heading', { name: 'Spark' })).toBeVisible();
});
