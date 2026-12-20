import { expect, test } from '@playwright/test';
import { axeFor, describeViolations } from '../helpers/axe';
import {
  BOARD,
  NOTE_A,
  NOTE_B,
  SAMPLE,
  craftZip,
  deflateBomb,
  freshPage,
  oldExport,
  openSettings,
  pickFiles,
  pickersOpened,
  sampleBackupText,
  sampleExport,
  seed,
  stored,
} from '../helpers/import';

/**
 * Import, end to end: a backup made by the app itself is read back on another
 * device, whatever else is in the picked files, and nothing is written until
 * the reader confirms.
 *
 * Each test that needs an export makes one: seeds a reader's work in one
 * browser context, presses Export, and takes the file the browser downloads.
 * "Another device" is a fresh context (its own IndexedDB).
 */

const zipFile = (buffer: Buffer, name = 'scriptura-notes.zip') => ({ name, buffer, mimeType: 'application/zip' });

test.describe('import', () => {
  test('a backup made by the app comes back whole on another device', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);

    await pickFiles(page, [zipFile(zip)]);
    const preview = page.getByTestId('import-preview');
    await expect(preview).toBeFocused();
    await expect(page.getByTestId('import-lede')).toContainText('Nothing on this device will be changed or deleted');
    const adds = page.getByTestId('import-adds');
    await expect(adds).toContainText('2 notes');
    await expect(adds).toContainText('1 board');
    await expect(adds).toContainText('2 highlights');
    await expect(adds).toContainText('1 colour name');
    // Nothing yet.
    expect((await stored(page)).notes).toHaveLength(0);

    await page.getByTestId('import-confirm').click();
    await expect(preview).toBeHidden();
    await expect(page.getByTestId('import-result')).toHaveText('Imported 2 notes, 1 board, 2 highlights, and 1 colour name.');
    await expect(page.getByTestId('announcer')).toContainText('Imported 2 notes');
    await expect(page.getByTestId('settings-import')).toBeFocused();

    // On screen, with no reload…
    await page.getByTestId('settings-close').click();
    await expect(page.getByTestId('note-select').locator('option')).toHaveCount(2);
    await expect(page.locator('.verse[data-verse="1"]')).toHaveAttribute('data-highlight', 'amber');
    await expect(page.locator('.verse[data-verse="2"]')).toHaveAttribute('data-highlight', 'rose');
    // The colour's name arrived too, and is what a screen reader hears on the verse.
    await expect(page.getByTestId('verse-1')).toHaveAccessibleName(/Covenant promises \(amber\)/);

    // …and in the stores, exactly as it was.
    const got = await stored(page);
    expect([...got.notes].sort((a, b) => a.id.localeCompare(b.id))).toEqual(SAMPLE.notes);
    expect(got.boards).toEqual(SAMPLE.boards);
    expect([...got.highlights].sort((a, b) => a.id.localeCompare(b.id))).toEqual(SAMPLE.highlights);
    expect(got.colorLabels).toEqual(SAMPLE.colorLabels);

    // And it survives a reload.
    await page.reload();
    await expect(page.getByTestId('chapter')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('note-select').locator('option')).toHaveCount(2);
    await page.context().close();
  });

  test('the same file again says everything is already here and adds nothing', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip)]);
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toBeVisible();
    const before = await stored(page);

    await pickFiles(page, [zipFile(zip)]);
    await expect(page.getByTestId('import-nothing-new')).toHaveText(
      'Everything in these files is already here, so nothing would be added.'
    );
    await expect(page.getByTestId('import-kept')).toContainText('2 notes are already here');
    await expect(page.getByTestId('import-kept')).toContainText('1 board is already here');
    await expect(page.getByTestId('import-confirm')).toHaveCount(0);
    await page.getByTestId('import-cancel').click();
    await expect(page.getByTestId('import-preview')).toBeHidden();
    expect(await stored(page)).toEqual(before);
    await page.context().close();
  });

  test('a late close from the last preview does not close the next one', async ({ browser, baseURL }) => {
    // Chrome fires a dialog's `close` at the next animation frame, not when close()
    // is called. On a macOS runner that made frames rarely, the first preview's
    // `close` arrived after the second preview had opened and closed it mid-click
    // (preview.24's release PR). Dispatched by hand here, so no runner's frame
    // timing decides whether the test sees it.
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip)]);
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toBeVisible();

    await pickFiles(page, [zipFile(zip)]);
    await expect(page.getByTestId('import-nothing-new')).toBeVisible();
    await page.getByTestId('import-preview').evaluate((dialog) => dialog.dispatchEvent(new Event('close')));
    await expect(page.getByTestId('import-preview')).toHaveJSProperty('open', true);
    await expect(page.getByTestId('import-cancel')).toBeVisible();
    await page.getByTestId('import-cancel').click();
    await expect(page.getByTestId('import-preview')).toBeHidden();
    await page.context().close();
  });

  test('a late close landing before the next preview opens leaves it whole, not empty', async ({ browser, baseURL }) => {
    // The same late `close`, arriving in the gap after the next preview is rendered and
    // before its effect opens the dialog. Checking `open` alone let it through: the new
    // preview was cancelled, then opened empty (1 run in 40 on macOS). Here the first
    // preview's real `close` is held back, and a late one is delivered at that very
    // moment, just before showModal() runs.
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip)]);
    await page.evaluate(() => {
      const w = window as unknown as { __held: number };
      w.__held = 0;
      const hold = (e: Event) => {
        if ((e.target as Element | null)?.getAttribute?.('data-testid') !== 'import-preview' || w.__held > 0) return;
        w.__held += 1;
        e.stopImmediatePropagation();
        window.removeEventListener('close', hold, true);
      };
      window.addEventListener('close', hold, true);
    });
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __held: number }).__held)).toBe(1);

    await page.evaluate(() => {
      const open = HTMLDialogElement.prototype.showModal;
      HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
        HTMLDialogElement.prototype.showModal = open;
        this.dispatchEvent(new Event('close'));
        return open.call(this);
      };
    });
    await pickFiles(page, [zipFile(zip)]);
    await expect(page.getByTestId('import-nothing-new')).toBeVisible();
    await expect(page.getByTestId('import-cancel')).toBeVisible();
    await page.getByTestId('import-cancel').click();
    await expect(page.getByTestId('import-preview')).toBeHidden();
    await page.context().close();
  });

  test('a note that differs comes in as a copy, and the original is untouched', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    const mine = { id: NOTE_A, title: '', body: 'My own words, written here.', created: SAMPLE.notes[0].created, updated: SAMPLE.notes[0].updated + 1 };
    await seed(page, { notes: [mine] });

    await pickFiles(page, [zipFile(zip)]);
    await expect(page.getByTestId('import-adds')).toContainText('1 note that differs from yours, as a copy');
    await expect(page.getByTestId('import-adds')).toContainText('1 note');
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toContainText('Imported 2 notes');

    const got = await stored(page);
    expect(got.notes).toHaveLength(3);
    expect(got.notes.find((n) => n.id === NOTE_A)).toEqual(mine);
    const copy = got.notes.find((n) => n.id !== NOTE_A && n.id !== NOTE_B)!;
    expect(copy.body).toBe(SAMPLE.notes[0].body);
    expect(copy.id).toMatch(/^[0-9a-f-]{36}$/);
    await page.context().close();
  });

  test('an export from before the backup file existed brings its notes and says what it could not', async ({ browser, baseURL }) => {
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(await oldExport(), 'old-export.zip')]);
    await expect(page.getByTestId('import-adds')).toContainText('2 notes');
    const skipped = page.getByTestId('import-skipped');
    await expect(skipped).toContainText('Left out (1)');
    await expect(page.getByTestId('import-skipped-board-without-data')).toContainText(
      'A board from an older export, which has no layout to restore'
    );
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toHaveText('Imported 2 notes.');
    const got = await stored(page);
    expect(got.notes.map((n) => n.id).sort()).toEqual([NOTE_A, NOTE_B]);
    expect(got.notes.find((n) => n.id === NOTE_B)?.body).toBe('More of it, with “quotes” and 日本語.');
    expect(got.boards).toHaveLength(0);
    await page.context().close();
  });

  test('plain Markdown files each become a note, and a picture is listed as left out', async ({ browser, baseURL }) => {
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [
      { name: 'Sermon notes.md', buffer: Buffer.from('# Grace\n\nBy grace you have been saved.\n') },
      { name: 'untitled.md', buffer: Buffer.from('Just a line of text.') },
      { name: 'cover.png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
    ]);
    await expect(page.getByTestId('import-adds')).toContainText('2 notes');
    await expect(page.getByTestId('import-skipped-not-markdown')).toContainText('File: cover.png');
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toHaveText('Imported 2 notes.');
    const got = await stored(page);
    expect(got.notes.map((n) => n.title).sort()).toEqual(['Grace', 'untitled']);
    expect(got.notes.find((n) => n.title === 'Grace')?.body).toBe('By grace you have been saved.');
    await page.context().close();
  });

  test('a file that is not UTF-8 is left out and the others still come in', async ({ browser, baseURL }) => {
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [
      { name: 'latin.md', buffer: Buffer.from([0x23, 0x20, 0xe9, 0xe9]) },
      { name: 'fine.md', buffer: Buffer.from('# Fine\n\nbody') },
    ]);
    await expect(page.getByTestId('import-adds')).toContainText('1 note');
    await expect(page.getByTestId('import-skipped-not-text')).toContainText('Not text (it is not UTF-8)');
    await expect(page.getByTestId('import-skipped-not-text')).toContainText('latin.md');
    await page.context().close();
  });

  test('a deflate bomb is refused with its message, and the page stays responsive', async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(deflateBomb(), 'bomb.zip')], 'error');
    await expect(page.getByTestId('import-error')).toHaveText(
      'These files are too large to import. A file can be up to 50 MB, and all of them together up to 100 MB.'
    );
    // Said once, through the app's one announcer; the visible paragraph is not a second live region.
    await expect(page.getByTestId('announcer-alert')).toContainText('These files are too large to import');
    await expect(page.getByTestId('import-error')).not.toHaveAttribute('role', /.*/);
    await expect(page.getByTestId('import-preview')).toBeHidden();
    // Responsive: a click is answered at once, and nothing was stored.
    await page.getByTestId('settings-close').click();
    await expect(page.getByTestId('settings-panel')).toBeHidden({ timeout: 2_000 });
    expect((await stored(page)).notes).toHaveLength(0);
    await page.context().close();
  });

  test('a file called .zip that is not a zip is refused', async ({ browser, baseURL }) => {
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [{ name: 'notes.zip', buffer: Buffer.from('this is plain text') }], 'error');
    await expect(page.getByTestId('import-error')).toHaveText('This file is not a zip.');
    await page.context().close();
  });

  test('a backup that is not a Scriptura backup, and one with nothing in it, say so', async ({ browser, baseURL }) => {
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [{ name: 'scriptura.json', buffer: Buffer.from('{"format":"something-else"}') }], 'error');
    await expect(page.getByTestId('import-error')).toHaveText('This file is not a Scriptura backup.');
    await pickFiles(page, [{ name: 'readme.txt', buffer: Buffer.from('hello') }], 'error');
    await expect(page.getByTestId('import-error')).toHaveText('There is nothing in these files that Scriptura can import.');
    await page.context().close();
  });

  test('Cancel writes nothing, and focus returns to the button', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip)]);
    await page.getByTestId('import-cancel').click();
    await expect(page.getByTestId('import-preview')).toBeHidden();
    await expect(page.getByTestId('settings-import')).toBeFocused();
    const got = await stored(page);
    expect([got.notes.length, got.boards.length, got.highlights.length, got.colorLabels]).toEqual([0, 0, 0, null]);
    await page.context().close();
  });

  test('Escape closes the preview and not Settings behind it', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip)]);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('import-preview')).toBeHidden();
    await expect(page.getByTestId('settings-panel')).toBeVisible();
    await expect(page.getByTestId('settings-import')).toBeFocused();
    expect((await stored(page)).notes).toHaveLength(0);
    await page.context().close();
  });

  test('a note that appeared after the preview stops the import, and nothing at all is written', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip)]);
    // Another tab saves a note with an id the preview said was new.
    await page.evaluate(
      (note) =>
        new Promise<void>((resolve) => {
          const open = indexedDB.open('scriptura');
          open.onsuccess = () => {
            const tx = open.result.transaction('notes', 'readwrite');
            tx.objectStore('notes').put(note, note.id);
            tx.oncomplete = () => resolve();
          };
        }),
      { ...SAMPLE.notes[1], body: 'written in another tab' }
    );
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-error')).toContainText('Your notes changed while the preview was open');
    await expect(page.getByTestId('import-preview')).toBeHidden();
    const got = await stored(page);
    expect(got.notes.map((n) => n.id)).toEqual([NOTE_B]);
    expect(got.notes[0].body).toBe('written in another tab');
    expect([got.boards.length, got.highlights.length, got.colorLabels]).toEqual([0, 0, null]);
    await page.context().close();
  });

  test('the board and what it points at survive, with the note card still pointing at its note', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip)]);
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toBeVisible();
    const [board] = (await stored(page)).boards;
    expect(board.id).toBe(BOARD);
    expect(board.nodes.find((n) => n.kind === 'note')?.noteId).toBe(NOTE_B);
    expect(board.edges).toEqual([{ id: 'e1', from: 'n1', to: 'n2', label: 'leads to' }]);
    await page.context().close();
  });

  test('with a notes folder chosen, the imported notes are written to it', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    // The folder is a directory in this context's private file system, as in mirror.spec.ts.
    await page.addInitScript(() => {
      (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle('import-mirror', { create: true });
    });
    await page.reload();
    await expect(page.getByTestId('chapter')).toBeVisible({ timeout: 30_000 });
    await openSettings(page);
    await page.getByTestId('settings-mirror').click();
    await expect(page.getByText('Your notes are also saved to a folder you chose.')).toBeVisible();
    await pickFiles(page, [zipFile(zip)]);
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('import-mirror');
          const names: string[] = [];
          for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
          return names.sort();
        })
      )
      .toEqual([`${NOTE_A}.md`, 'Café — 日本語 ✝.md'].sort());
    await page.context().close();
  });

  test('the open preview has no accessibility violations at AAA', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    // Something in every part of the preview: added, already here, left out.
    await seed(page, { notes: [SAMPLE.notes[0]] });
    await pickFiles(page, [zipFile(zip), { name: 'cover.png', buffer: Buffer.from([1, 2, 3]) }]);
    await expect(page.getByTestId('import-adds')).toBeVisible();
    await expect(page.getByTestId('import-kept')).toBeVisible();
    await expect(page.getByTestId('import-skipped')).toBeVisible();
    const results = await axeFor(page).analyze();
    expect(results.violations.length, describeViolations(results)).toBe(0);
    await page.context().close();
  });

  test('the button and its picker are reached from the keyboard, and open the picker inside the key press', async ({ browser, baseURL }) => {
    const page = await freshPage(browser, baseURL, { watchPicker: true });
    await openSettings(page);
    const button = page.getByTestId('settings-import');
    await button.focus();
    await expect(button).toBeFocused();
    await expect(button).toHaveAccessibleName('Import');
    await expect(button).toHaveAccessibleDescription(/Import a Scriptura export/);
    // The picker is not a second stop in the Tab order.
    await expect(page.getByTestId('import-input')).toHaveAttribute('tabindex', '-1');
    await expect(page.getByTestId('import-input')).toHaveAttribute('multiple', '');
    await page.keyboard.press('Enter');
    // Opened by the handler itself, while the key press still counted as a gesture.
    await expect.poll(() => pickersOpened(page)).toEqual([{ testid: 'import-input', gesture: true }]);
    await page.context().close();
  });

  test('an edit typed a moment before Confirm is kept on screen and in the store', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    const mine = { id: '44444444-4444-4444-8444-444444444444', title: 'mine', body: 'mine', created: Date.now() - 5000, updated: Date.now() - 1000 };
    await seed(page, { notes: [mine] });
    await page.getByTestId('note-title').fill('mine, edited just now');
    // Straight into the import, inside the autosave delay.
    await pickFiles(page, [zipFile(zip)]);
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toBeVisible();
    await page.getByTestId('settings-close').click();
    await expect(page.getByTestId('note-title')).toHaveValue('mine, edited just now');
    // The next keystroke saves the edit, not the old title.
    await page.getByTestId('note-title').press('End');
    await page.getByTestId('note-title').pressSequentially('!');
    await expect.poll(async () => (await stored(page)).notes.find((n) => n.id === mine.id)?.title).toBe('mine, edited just now!');
    expect((await stored(page)).notes).toHaveLength(3);
    await page.context().close();
  });

  test('a second Escape while the write is under way does not close the dialog', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    // Keep the transaction open for a while, as a big import does, by chaining reads on its store.
    await page.addInitScript(() => {
      const add = IDBObjectStore.prototype.add;
      let first = true;
      IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
        if (first) {
          first = false;
          const store = this;
          const until = performance.now() + 1500;
          const spin = () => {
            if (performance.now() < until) store.get('nothing').onsuccess = spin;
          };
          spin();
        }
        return add.apply(this, args);
      };
    });
    await page.reload();
    await expect(page.getByTestId('chapter')).toBeVisible({ timeout: 30_000 });
    await pickFiles(page, [zipFile(zip)]);
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-confirm')).toHaveText('Importing…');
    await expect(page.getByTestId('import-confirm')).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByTestId('import-confirm')).toBeFocused();
    // Back to back, with nothing in between: Chrome lets a page cancel only the first Escape,
    // and any click or key between the two gives the page a fresh user activation, which lets
    // it cancel the second as well and hides the bug this guards against.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('import-preview')).toHaveJSProperty('open', true);
    await expect(page.getByTestId('import-result')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('import-preview')).toHaveJSProperty('open', false);
    expect((await stored(page)).notes).toHaveLength(2);
    await page.context().close();
  });

  test('a colour name saved in another tab while the preview is open is kept', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip)]);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const open = indexedDB.open('scriptura');
          open.onsuccess = () => {
            const tx = open.result.transaction('settings', 'readwrite');
            tx.objectStore('settings').put({ amber: 'Theirs', sky: 'From the other tab' }, 'colorLabels');
            tx.oncomplete = () => resolve();
          };
        })
    );
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toBeVisible();
    expect((await stored(page)).colorLabels).toEqual({ amber: 'Theirs', sky: 'From the other tab' });
    await page.context().close();
  });

  test('a colour name the device already has is kept, and the preview says so', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await seed(page, { colorLabels: { amber: 'Mine' } });
    await pickFiles(page, [zipFile(zip)]);
    await expect(page.getByTestId('import-kept')).toContainText('1 colour name you already have (yours stays)');
    await expect(page.getByTestId('import-adds')).not.toContainText('colour name');
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).not.toContainText('colour name');
    expect((await stored(page)).colorLabels).toEqual({ amber: 'Mine' });
    await page.context().close();
  });

  test('a write that fails part way for any reason stores nothing and says so', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip)]);
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      let calls = 0;
      IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
        if (++calls === 3) throw new Error('the browser gave up');
        return add.apply(this, args);
      };
    });
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-error')).toHaveText(
      'The import did not finish, and nothing was imported. The device may be out of space.'
    );
    await expect(page.getByTestId('announcer-alert')).toContainText('The import did not finish');
    const got = await stored(page);
    expect([got.notes.length, got.boards.length, got.highlights.length, got.colorLabels]).toEqual([0, 0, 0, null]);
    await page.context().close();
  });

  test('a failure to read the device says so, and one to read a picked file does not', async ({ browser, baseURL }) => {
    const page = await freshPage(browser, baseURL);
    const file = { name: 'a.md', buffer: Buffer.from('# a') };
    await page.evaluate(() => {
      const w = window as unknown as { __getAll: typeof IDBObjectStore.prototype.getAll };
      w.__getAll = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function () {
        throw new DOMException('damaged', 'UnknownError');
      };
    });
    await pickFiles(page, [file], 'error');
    await expect(page.getByTestId('import-error')).toHaveText('Your saved notes could not be read just now, so nothing was imported.');
    await page.evaluate(() => {
      const w = window as unknown as { __getAll: typeof IDBObjectStore.prototype.getAll };
      IDBObjectStore.prototype.getAll = w.__getAll;
      // A cloud file the browser cannot fetch.
      Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotReadableError'));
    });
    await pickFiles(page, [file], 'error');
    await expect(page.getByTestId('import-error')).toHaveText('This could not be imported. Nothing was changed.');
    await page.context().close();
  });

  test('two exports picked together are refused; Markdown beside one is listed, not read', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await pickFiles(page, [zipFile(zip, 'one.zip'), zipFile(zip, 'two.zip')], 'error');
    await expect(page.getByTestId('import-error')).toHaveText('Pick one export at a time. Import the first, then the second.');
    await pickFiles(page, [zipFile(zip), { name: 'loose.md', buffer: Buffer.from('# Loose') }]);
    await expect(page.getByTestId('import-skipped-with-export')).toContainText('Picked with an export; import it on its own.');
    await expect(page.getByTestId('import-skipped-with-export')).toContainText('loose.md');
    await expect(page.getByTestId('import-adds')).toContainText('2 notes');
    await page.context().close();
  });

  test('deflated, folder-prefixed and Finder-style zips import, with no zip tool needed', async ({ browser, baseURL }) => {
    const json = sampleBackupText();
    const marker = `# Génesis\n\n<!-- scriptura:note ${NOTE_A} updated:${new Date(Date.UTC(2026, 5, 1)).toISOString()} -->\n\nhola\n`;
    const cases = [
      { name: 'deflated at the root', zip: craftZip([{ name: 'scriptura.json', data: json }]), adds: ['2 notes', '1 board', '2 highlights'] },
      {
        name: 'in one folder, with the notes as well',
        zip: craftZip([
          { name: 'export/scriptura.json', data: json, flag11: true },
          { name: 'export/notes/a.md', data: '# a\n', flag11: true },
        ]),
        adds: ['2 notes', '1 board'],
      },
      {
        // NFD names without the UTF-8 flag, the resource forks and .DS_Store Finder adds.
        name: 'as Finder writes it',
        zip: craftZip([
          { name: 'export/', data: '', method: 0 },
          { name: 'export/notes/Ge\u0301nesis.md', data: marker },
          { name: '__MACOSX/export/notes/._Ge\u0301nesis.md', data: '\u0000\u0005\u0016\u0007' },
          { name: 'export/.DS_Store', data: 'Bud1' },
        ]),
        adds: ['1 note'],
      },
    ];
    for (const c of cases) {
      const page = await freshPage(browser, baseURL);
      await pickFiles(page, [zipFile(c.zip)]);
      for (const text of c.adds) await expect(page.getByTestId('import-adds'), c.name).toContainText(text);
      await page.getByTestId('import-confirm').click();
      await expect(page.getByTestId('import-result'), c.name).toBeVisible();
      await page.context().close();
    }
  });

  test('a blank colour name on the device is filled in on screen too, and survives the next rename', async ({ browser, baseURL }) => {
    const zip = await sampleExport(browser, baseURL);
    const page = await freshPage(browser, baseURL);
    await seed(page, { colorLabels: { amber: '' } });
    await pickFiles(page, [zipFile(zip)]);
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('import-result')).toBeVisible();
    await page.getByTestId('settings-close').click();
    await expect(page.getByTestId('verse-1')).toHaveAccessibleName(/Covenant promises \(amber\)/);
    // Naming another colour saves the labels as the screen has them.
    await page.getByTestId('marks-open').click();
    await page.getByTestId('marks-label-rose').fill('Mine');
    await expect.poll(async () => (await stored(page)).colorLabels?.rose).toBe('Mine');
    expect((await stored(page)).colorLabels?.amber).toBe('Covenant promises');
    await page.context().close();
  });
});
