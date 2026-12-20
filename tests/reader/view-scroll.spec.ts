import { expect, test, type Page } from '@playwright/test';

/**
 * The chapter and every view over it (Settings, Help, the marks, the results,
 * the library) share one scrolling pane. Each used to open where the last had
 * left it: Settings at its foot because the chapter was 3,000px down, the
 * chapter back wherever Settings had been, and a new chapter at the old one's
 * depth (Psalm 119 opened at verse 32). A view and a new chapter now open at
 * the top, and the chapter comes back to the verse the reader was at.
 *
 * Buttons are pressed from inside the page where Playwright would otherwise
 * scroll them into view first, which moves the very thing under test.
 */

const pane = (page: Page) => page.locator('.pane').filter({ has: page.getByTestId('chapter') });
const scrollTop = (page: Page) => pane(page).evaluate((el) => el.scrollTop);
const press = (page: Page, id: string) => page.getByTestId(id).evaluate((el) => (el as HTMLElement).click());

/** The first verse not gone under the pinned title, and where its top is on screen. */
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

async function openPsalm(page: Page, chapter: string) {
  await page.goto('/');
  await expect(page.getByTestId('chapter')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('book-select').selectOption('psalms');
  await page.getByTestId('chapter-select').selectOption(chapter);
  await expect(page.getByTestId('chapter-title')).toContainText(chapter);
}

/** Deep into the chapter, then a frame for the place to be noted. */
async function scrollChapter(page: Page, top: number) {
  await pane(page).evaluate((el, to) => el.scrollTo(0, to), top);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

test.describe('the pane opens each view at its top', () => {
  test('Settings opens at the top, and the chapter comes back to its verse', async ({ page }) => {
    await openPsalm(page, '119');
    await scrollChapter(page, 3000);
    const before = await reading(page);
    expect(Number(before.verse)).toBeGreaterThan(20);

    await press(page, 'settings-open');
    await expect(page.getByTestId('settings-panel')).toBeVisible();
    expect(await scrollTop(page)).toBe(0);

    // Down into Settings, then back by the bar's own button.
    await pane(page).evaluate((el) => el.scrollTo(0, 600));
    await press(page, 'settings-open');
    await expect(page.getByTestId('chapter')).toBeVisible();
    const after = await reading(page);
    expect(after.verse).toBe(before.verse);
    expect(Math.abs(after.offset - before.offset)).toBeLessThanOrEqual(2);
  });

  test('one view opened from another starts at the top too', async ({ page }) => {
    await openPsalm(page, '119');
    await scrollChapter(page, 2000);
    await press(page, 'settings-open');
    await pane(page).evaluate((el) => el.scrollTo(0, 600));
    expect(await scrollTop(page)).toBeGreaterThan(0);

    await press(page, 'help-open');
    await expect(page.getByTestId('help-panel')).toBeVisible();
    expect(await scrollTop(page)).toBe(0);
  });

  test('a larger text size in Settings keeps the verse, not the pixels', async ({ page }) => {
    await openPsalm(page, '119');
    await scrollChapter(page, 4000);
    const before = await reading(page);

    await press(page, 'settings-open');
    await page.getByTestId('pref-text-size').selectOption('150');
    await press(page, 'settings-open');
    await expect(page.getByTestId('chapter')).toBeVisible();
    // A verse an and a half times the size wraps differently, so the verse is
    // what is held; its offset is within a line.
    expect((await reading(page)).verse).toBe(before.verse);
  });

  test('a new chapter opens at its top', async ({ page }) => {
    await openPsalm(page, '78');
    await scrollChapter(page, 2500);
    await page.getByTestId('chapter-select').evaluate((el) => {
      (el as HTMLSelectElement).value = '119';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(page.getByTestId('chapter-title')).toContainText('119');
    expect(await scrollTop(page)).toBe(0);
  });

  test('a verse gone to from the marks is shown, the same one again included', async ({ page }) => {
    await openPsalm(page, '119');
    const verse = page.locator('.verse[data-verse="100"]');
    await verse.click();
    await page.getByTestId('swatch-mint').click();
    await expect(verse).toHaveAttribute('data-highlight', 'mint');

    // Twice: the second jump is to the verse the first already asked for, and
    // used to leave the chapter where it was.
    for (let i = 0; i < 2; i++) {
      await scrollChapter(page, 0);
      await press(page, 'marks-open');
      await page.getByTestId('marks-go-psalms-119-100').click();
      await expect(page.getByTestId('chapter')).toBeVisible();
      await expect(verse).toBeInViewport();
    }
  });

  test('a chapter changed while a view is open opens at its top', async ({ page }) => {
    await openPsalm(page, '119');
    await scrollChapter(page, 3000);
    await press(page, 'settings-open');
    await page.getByTestId('chapter-select').evaluate((el) => {
      (el as HTMLSelectElement).value = '118';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await press(page, 'settings-open');
    await expect(page.getByTestId('chapter')).toBeVisible();
    await expect(page.getByTestId('chapter-title')).toContainText('118');
    expect(await scrollTop(page)).toBe(0);
  });
});
