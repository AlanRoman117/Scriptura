import { expect, test } from '@playwright/test';
import { axeFor, describeViolations } from '../helpers/axe';
import { freshPage, openSettings, pickFiles, pickersOpened, sampleExport, stored } from '../helpers/import';
import { describeSmall, tooSmall } from '../helpers/targets';

/**
 * Import on the phone layout: everything by tap, the preview inside a small
 * screen and scrolling there, every control at least 44 × 44.
 *
 * "Another device" is a fresh context (the export is made on one of its own).
 * The native picker cannot be driven here, so the button's tap is checked to
 * *open* it inside the gesture iOS Safari insists on, and the files are then
 * given to the input the way the picker would.
 */

test.describe('import on a phone', () => {
  test('a tap opens the picker, and the whole flow works by tap', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL, { watchPicker: true });
    await page.getByTestId('settings-open').tap();
    await expect(page.getByTestId('settings-panel')).toBeVisible();

    await page.getByTestId('settings-import').tap();
    // Opened inside the tap, while it still counted as a user gesture (iOS Safari).
    await expect.poll(() => pickersOpened(page)).toEqual([{ testid: 'import-input', gesture: true }]);

    await pickFiles(page, [{ name: 'scriptura-notes.zip', buffer: zip, mimeType: 'application/zip' }]);
    await expect(page.getByTestId('import-adds')).toContainText('2 notes');
    await page.getByTestId('import-confirm').tap();
    await expect(page.getByTestId('import-preview')).toBeHidden();
    await expect(page.getByTestId('import-result')).toContainText('Imported 2 notes');
    expect((await stored(page)).notes).toHaveLength(2);
    await page.context().close();
  });

  test('Cancel by tap writes nothing', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [{ name: 'a.zip', buffer: zip, mimeType: 'application/zip' }]);
    await page.getByTestId('import-cancel').tap();
    await expect(page.getByTestId('import-preview')).toBeHidden();
    expect((await stored(page)).notes).toHaveLength(0);
    await page.context().close();
  });

  for (const size of [
    { name: 'a small phone', width: 320, height: 568 },
    { name: 'a phone on its side', width: 667, height: 375 },
  ]) {
    test(`the preview fits ${size.name}, scrolls, and keeps both buttons on screen`, async ({ browser, baseURL }) => {
      const zip = await sampleExport(browser, baseURL);
      const page = await freshPage(browser, baseURL);
      await page.setViewportSize({ width: size.width, height: size.height });
      // A long list of left-out files, so the body has to scroll.
      const junk = Array.from({ length: 40 }, (_, i) => ({ name: `picture-${i}.png`, buffer: Buffer.from([1, 2, 3]) }));
      await pickFiles(page, [{ name: 'a.zip', buffer: zip, mimeType: 'application/zip' }, ...junk]);

      const box = page.locator('[data-testid="import-preview"] .proposal__box');
      const view = page.viewportSize()!;
      const rect = await box.boundingBox();
      expect(rect!.x).toBeGreaterThanOrEqual(0);
      expect(rect!.y).toBeGreaterThanOrEqual(0);
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(view.width + 0.5);
      expect(rect!.y + rect!.height).toBeLessThanOrEqual(view.height + 0.5);
      // No sideways scroll (1.4.10).
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      // The middle scrolls; the buttons stay in view.
      const body = page.locator('[data-testid="import-preview"] .import__body');
      expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      await expect(page.getByTestId('import-confirm')).toBeInViewport();
      await expect(page.getByTestId('import-cancel')).toBeInViewport();
      await page.context().close();
    });
  }

  test('every control is at least 44 by 44, and the open preview has no violations', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await openSettings(page);
    expect(describeSmall(await tooSmall(page))).toBe('');
    await pickFiles(page, [
      { name: 'a.zip', buffer: zip, mimeType: 'application/zip' },
      { name: 'cover.png', buffer: Buffer.from([1, 2, 3]) },
    ]);
    expect(describeSmall(await tooSmall(page))).toBe('');
    const results = await axeFor(page).analyze();
    expect(results.violations.length, describeViolations(results)).toBe(0);
    await page.context().close();
  });
});
