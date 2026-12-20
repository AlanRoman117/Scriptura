import { expect, test, type Page } from '@playwright/test';

/**
 * On a phone, with a finger: Settings opens at its top however far down the
 * chapter the reader was, and closing it brings back the verse they were at
 * (tests/reader/view-scroll.spec.ts has the rest). The menus recede here, so
 * the way into Settings is the one a reader takes: the title strip's button to
 * bring the menus back, then Settings.
 */

const pane = (page: Page) => page.locator('.pane').filter({ has: page.getByTestId('chapter') });

const reading = (page: Page) =>
  page.evaluate(() => {
    const line = document.querySelector('.chapter__head')!.getBoundingClientRect().bottom;
    const verse = [...document.querySelectorAll<HTMLElement>('#scripture .verse[data-verse]')].find(
      (v) => v.getBoundingClientRect().bottom > line
    )!;
    // Where it is on screen, from the top of the pane: the pinned title's own
    // edge moves a few pixels with its rule and with the menus.
    const top = document.querySelector('#scripture')!.closest('.pane')!.getBoundingClientRect().top;
    return { verse: verse.dataset.verse, offset: Math.round(verse.getBoundingClientRect().top - top) };
  });

/** Whether the control is on screen, below the top of the pane. */
const inView = (page: Page, id: string) =>
  page.getByTestId(id).evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.bottom > 0 && box.top >= -1 && box.height > 0;
  });

test('Settings opens at its top on a phone, and the chapter comes back to its verse', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('chapter')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('book-select').selectOption('psalms');
  await page.getByTestId('chapter-select').selectOption('119');
  await expect(page.getByTestId('chapter-title')).toContainText('119');

  await pane(page).evaluate((el) => el.scrollTo(0, 3000));
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  // Receded, the menus are parked above the pane: the title strip's button brings them back.
  if (!(await page.getByTestId('settings-open').isVisible()) || !(await inView(page, 'settings-open'))) {
    await page.getByTestId('chapter-menus-toggle').tap();
  }
  await expect.poll(() => inView(page, 'settings-open')).toBe(true);
  // Where the reader is as they press Settings: the menus pinned again move the title.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const before = await reading(page);
  expect(Number(before.verse)).toBeGreaterThan(20);
  await page.getByTestId('settings-open').tap();
  await expect(page.getByTestId('settings-panel')).toBeVisible();
  expect(await pane(page).evaluate((el) => el.scrollTop)).toBe(0);

  await pane(page).evaluate((el) => el.scrollTo(0, 600));
  await page.getByTestId('settings-open').tap();
  await expect(page.getByTestId('chapter')).toBeVisible();
  const after = await reading(page);
  expect(after.verse).toBe(before.verse);
  expect(Math.abs(after.offset - before.offset)).toBeLessThanOrEqual(2);
});
