import { expect, type Page } from '@playwright/test';

/** Opens a section by way of the Settings menu, from anywhere the navigation is on screen. */
export async function openSection(page: Page, title: string) {
  const heading = page.getByRole('heading', { level: 1, name: title, exact: true });
  if (await heading.isVisible()) return;
  await openMenu(page);
  await page.getByRole('main').getByRole('link', { name: new RegExp(`^${title}`) }).tap();
  await expect(heading).toBeVisible();
}

export async function openMenu(page: Page) {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings', exact: true }).tap();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings', exact: true })).toBeVisible();
}

/** Unfolds one piece of equipment. */
export async function unfold(page: Page, name: string) {
  const item = page.getByRole('group', { name, exact: true });
  if ((await item.getAttribute('open')) === null) await item.locator('summary').tap();
  return item;
}
