import { expect, test, type Page } from '@playwright/test';

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `docs/evidence/issue-4/${name}.png`, animations: 'disabled' });

const tab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const stageSpark = (page: Page) => page.getByTestId('spark-traveller').getByTestId('spark');

/** Taps the middle of the stage Spark and expects the button underneath to get it. */
async function tapThroughSpark(page: Page, expected: number) {
  const spark = stageSpark(page);
  await spark.scrollIntoViewIfNeeded();
  // Wait out anchor travel before reading the position.
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="spark-traveller"]')!.getAnimations().length === 0,
  );
  const box = (await spark.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByLabel('Taps received')).toHaveText(`Taps: ${expected}`);
}

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('navigates the four destinations by tap', async ({ page }) => {
  await page.goto('/');
  await expect(heading(page, 'Today')).toBeVisible();
  await shot(page, 'today');
  for (const name of ['Calendar', 'Progress', 'Settings', 'Today']) {
    await tab(page, name).tap();
    await expect(heading(page, name)).toBeVisible();
    await expect(tab(page, name)).toHaveAttribute('aria-current', 'page');
    const box = (await tab(page, name).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(48);
    expect(box.width).toBeGreaterThanOrEqual(48);
    expect(await noHorizontalOverflow(page)).toBe(true);
  }
});

test('navigates by keyboard, starting with the skip link', async ({ page }) => {
  await page.goto('/');
  await expect(heading(page, 'Today')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  for (const name of ['Calendar', 'Progress', 'Settings', 'Today']) {
    for (let i = 0; i < 8 && !(await tab(page, name).evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(tab(page, name)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(heading(page, name)).toBeVisible();
    await expect(tab(page, name)).toHaveAttribute('aria-current', 'page');
  }
});

test('playground switches energies without blocking taps', async ({ page }) => {
  await page.goto('/playground');
  let taps = 0;
  for (const name of ['Chill', 'Excited', 'Determined', 'Ember', 'Ignition']) {
    await page.getByRole('button', { name, exact: true }).tap();
    await expect(stageSpark(page)).toHaveAttribute('data-energy', name.toLowerCase());
    await expect(stageSpark(page)).toHaveAttribute('data-motion', 'motion');
    await tapThroughSpark(page, ++taps);
  }
  await page.getByRole('button', { name: 'Proud', exact: true }).tap();
  await expect(stageSpark(page)).toHaveAttribute('data-energy', 'ignition');
  await expect(stageSpark(page)).toHaveAttribute('data-emotion', 'proud');
  for (const anchor of ['Left', 'Right']) {
    await page.getByRole('button', { name: anchor, exact: true }).tap();
    await tapThroughSpark(page, ++taps);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'playground');
  await page.getByRole('region', { name: 'All five energies' }).screenshot({
    path: 'docs/evidence/issue-4/energies.png',
    animations: 'disabled',
  });
  expect(await noHorizontalOverflow(page)).toBe(true);
});

test('reduced motion shows a still pose with a text cue', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const spark = page.getByTestId('spark');
  await expect(spark).toHaveAttribute('data-motion', 'reduced-motion');
  await expect(page.getByText('Chill: easy effort. Spark looks happy.')).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await shot(page, 'reduced-motion');

  await page.goto('/playground');
  await page.getByRole('button', { name: 'Right', exact: true }).tap();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await expect(page.getByText('Motion off · Chill: easy effort')).toBeVisible();
});

test('a missing sprite falls back to the static pose', async ({ page }) => {
  await page.goto('/playground');
  await page.getByRole('button', { name: 'Demo sprite', exact: true }).tap();
  await expect(stageSpark(page)).toHaveAttribute('data-rendering', 'sprite');
  await expect(stageSpark(page).locator('[data-spark-sprite]')).toBeVisible();

  await page.getByRole('button', { name: 'Missing sprite', exact: true }).tap();
  await expect(stageSpark(page)).toHaveAttribute('data-missing-sprite', 'true');
  await expect(stageSpark(page)).toHaveAttribute('data-rendering', 'static');
  await expect(stageSpark(page).locator('svg')).toBeVisible();
  await tapThroughSpark(page, 1);
});

test('stays usable at 200% text size', async ({ page }) => {
  await page.goto('/');
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  expect(await noHorizontalOverflow(page)).toBe(true);
  for (const name of ['Today', 'Calendar', 'Progress', 'Settings']) {
    const clipped = await tab(page, name).evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(clipped, `${name} label clipped`).toBe(false);
  }
  await shot(page, 'large-text');
  // Everything scrolls clear of the sticky navigation.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const text = (await page.getByRole('region', { name: 'No workout yet' }).boundingBox())!;
  const nav = (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!;
  expect(text.y + text.height).toBeLessThanOrEqual(nav.y);
  await shot(page, 'large-text-end');
  await tab(page, 'Progress').tap();
  await expect(heading(page, 'Progress')).toBeVisible();
});
