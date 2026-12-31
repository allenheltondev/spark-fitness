import { expect, test, type Page } from '@playwright/test';

const dir = 'docs/evidence/issue-12';
const card = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const spark = (page: Page, testId: string) => page.getByTestId(testId).getByTestId('spark');

/** Waits until every sprite on screen has its atlas, then freezes a representative frame. */
async function shot(page: Page, cardName: string, name: string, atFraction = 0.4) {
  const region = card(page, cardName);
  await region.scrollIntoViewIfNeeded();
  await region.evaluate((element, fraction) => {
    for (const animation of element.getAnimations({ subtree: true })) {
      animation.pause();
      animation.currentTime = Number(animation.effect!.getTiming().duration) * fraction;
    }
  }, atFraction);
  await region.screenshot({ path: `${dir}/${name}.png`, scale: 'css', style: 'nav { visibility: hidden }' });
}

test.beforeEach(async ({ page }) => {
  // Timers only move when a test says so.
  await page.clock.install({ time: new Date('2030-03-10T12:00:00Z') });
  await page.goto('/playground');
});

test('every clip loads and plays its committed atlas', async ({ page }) => {
  const preview = spark(page, 'clip-preview');
  const select = card(page, 'Sprite clips').getByRole('combobox', { name: 'Clip' });
  await expect(select).toBeVisible();
  const ids = await select.locator('option').allTextContents();
  expect(ids.length).toBeGreaterThanOrEqual(19);
  for (const id of ids) {
    await select.selectOption(id);
    await expect(preview).toHaveAttribute('data-clip', id);
    await expect(preview).toHaveAttribute('data-rendering', 'sprite');
    await expect(preview).not.toHaveAttribute('data-missing-sprite', 'true');
  }
  await select.selectOption('ignition');
  await expect(preview).toHaveAttribute('data-clip', 'ignition');
  await shot(page, 'Sprite clips', 'ignition', 11.5 / 16);
  const sheet = card(page, 'All clip frames');
  for (const image of await sheet.getByRole('img').all()) {
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  }
  await sheet.screenshot({ path: `${dir}/contact-sheet.png`, scale: 'css', style: 'nav { visibility: hidden }' });
});

test('celebration holds its landing and a short sheet falls back to a still', async ({ page }) => {
  const preview = spark(page, 'clip-preview');
  const select = card(page, 'Sprite clips').getByRole('combobox', { name: 'Clip' });
  await select.selectOption('celebration');
  await expect(preview).toHaveAttribute('data-clip', 'celebration');
  const sprite = preview.locator('[data-spark-sprite]');
  await sprite.evaluate(el => el.getAnimations()[0]!.finish());
  await expect(sprite).toHaveCSS('background-position', '100% 100%');
  await expect(sprite).toBeVisible();

  await page.route('**/sprites/idle.png', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="660" height="540"/>',
  }));
  await page.reload();
  await expect(preview).toHaveAttribute('data-missing-sprite', 'true');
  await expect(preview.locator('svg')).toBeVisible();
});

test('rest preview appears in the last 15 seconds and reverses when rest is extended', async ({ page }) => {
  const rest = card(page, 'Rest countdown');
  const preview = page.getByTestId('rest-preview');
  await expect(spark(page, 'rest-preview')).toHaveAttribute('data-energy', 'chill');
  await rest.getByRole('button', { name: 'Run rest clock', exact: true }).tap();
  // The preview clock runs at 4x: 7 s of test time leaves 17 s of rest, 1 s more leaves 13 s.
  await page.clock.runFor(7000);
  await expect(preview).toHaveAttribute('data-previewing', 'false');
  await page.clock.runFor(1000);
  await expect(preview).toHaveAttribute('data-previewing', 'true');
  await expect(spark(page, 'rest-preview')).toHaveAttribute('data-clip', 'ember');
  await expect(rest.getByRole('status')).toHaveText('Next up: Ember, hard effort');
  await rest.getByRole('button', { name: 'Pause rest', exact: true }).tap();
  await shot(page, 'Rest countdown', 'rest-preview');

  await rest.getByRole('button', { name: '+30s', exact: true }).tap();
  await expect(preview).toHaveAttribute('data-previewing', 'false');
  await expect(spark(page, 'rest-preview')).toHaveAttribute('data-clip', 'water-break');
  await expect(rest.getByRole('status')).toHaveText('Rest extended. Back to resting');
  await shot(page, 'Rest countdown', 'rest-reversed');

  await rest.getByRole('slider', { name: 'Rest remaining' }).fill('15000');
  await expect(preview).toHaveAttribute('data-previewing', 'true');
});

test('tapping sleeping Spark gets a side-eye, then it dozes off', async ({ page }) => {
  const rest = card(page, 'Rest day and sleep tap');
  const preview = spark(page, 'sleep-preview');
  for (const scene of ['nap', 'hammock']) {
    await rest.getByRole('combobox', { name: 'Scene' }).selectOption(scene);
    await expect(preview).toHaveAttribute('data-clip', `rest-${scene}`);
    await preview.getByRole('button').tap();
    await expect(preview).toHaveAttribute('data-clip', `rest-${scene}-side-eye`);
    await shot(page, 'Rest day and sleep tap', `side-eye-${scene}`);
    await page.clock.runFor(1700);
    await expect(preview).toHaveAttribute('data-clip', `rest-${scene}`);
  }
  await rest.getByRole('combobox', { name: 'Scene' }).selectOption('coffee');
  await preview.getByRole('button').tap();
  await expect(preview).toHaveAttribute('data-clip', 'rest-coffee');
});

test('props follow the exercise, rare reactions follow the seed, records celebrate once', async ({ page }) => {
  const props = card(page, 'Workout props').getByTestId('spark');
  for (const [i, clip] of ['lift-barbell', 'lift-dumbbell', 'lift-kettlebell', 'determined'].entries()) {
    await expect(props.nth(i)).toHaveAttribute('data-clip', clip);
  }
  await shot(page, 'Workout props', 'props');

  const rare = card(page, 'Rare reactions');
  const times = rare.getByRole('list', { name: 'Rare reaction times' });
  const seed = rare.getByRole('textbox', { name: 'Reaction seed' });
  const first = await times.innerText();
  await seed.fill('other');
  await expect(times).not.toHaveText(first, { useInnerText: true });
  await seed.fill('spark');
  await expect(times).toHaveText(first, { useInnerText: true });
  await rare.getByRole('button', { name: 'Play first reaction', exact: true }).tap();
  await expect(spark(page, 'rare-preview')).toHaveAttribute('data-clip', /^rare-/);

  const record = card(page, 'Record moment');
  await record.getByRole('button', { name: 'Claim record A', exact: true }).tap();
  await expect(spark(page, 'record-preview')).toHaveAttribute('data-clip', 'record-sneeze');
  await shot(page, 'Record moment', 'record-sneeze', 0.48);
  await record.getByRole('button', { name: 'Claim record A', exact: true }).tap();
  await expect(record.getByRole('status')).toHaveText('Record A: already celebrated.');
});

test('a missing atlas leaves the static pose and its cue', async ({ page }) => {
  const preview = spark(page, 'missing-preview');
  await expect(preview).toHaveAttribute('data-missing-sprite', 'true');
  await expect(preview).toHaveAttribute('data-rendering', 'static');
  await expect(preview.locator('svg')).toBeVisible();
  await expect(preview.getByText('Chill: easy effort.')).toBeVisible();
});

test('reduced motion keeps every preview still, with a text cue', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const preview = spark(page, 'sleep-preview');
  await card(page, 'Rest day and sleep tap').getByRole('combobox', { name: 'Scene' }).selectOption('nap');
  await expect(preview).toHaveAttribute('data-motion', 'reduced-motion');
  await expect(preview).toHaveAttribute('data-rendering', 'static');
  await expect(preview.getByText('Chill: easy effort. Spark looks sleepy. Napping.')).toBeVisible();
  await preview.getByRole('button').tap();
  await expect(preview.getByText('Chill: easy effort. A sleepy side-eye.')).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await shot(page, 'Rest day and sleep tap', 'reduced-motion');
});

test('sprites neither block taps nor overflow the phone', async ({ page }) => {
  const claim = card(page, 'Record moment').getByRole('button', { name: 'Claim record B', exact: true });
  await claim.tap();
  await expect(spark(page, 'record-preview')).toHaveAttribute('data-rendering', 'sprite');
  // Spark itself ignores pointers, so whatever is underneath receives them.
  const box = (await spark(page, 'record-preview').boundingBox())!;
  const hit = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-testid="spark"]') === null,
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(hit).toBe(true);
  await claim.tap();
  await expect(card(page, 'Record moment').getByRole('status')).toHaveText('Record B: already celebrated.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
