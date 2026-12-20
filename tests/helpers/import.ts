import { expect } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { deflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { toBackup } from '../../apps/reader/src/lib/backup';
import { createZip, crc32 } from '../../apps/reader/src/lib/zip';

/**
 * What the import specs share: a reader's work to start from, a way to put it
 * in IndexedDB and read it back, the file a hostile sender would make, and the
 * steps of the flow.
 */

export const NOTE_A = '11111111-1111-4111-8111-111111111111';
export const NOTE_B = '22222222-2222-4222-8222-222222222222';
export const BOARD = '33333333-3333-4333-8333-333333333333';

const T0 = Date.UTC(2026, 5, 1, 9);

export interface StoredNote {
  id: string;
  title: string;
  body: string;
  created: number;
  updated: number;
}

/** The reader's own work: an untitled note, a note with a Unicode title, a board with every kind of card and a connection, two colours, one colour name. */
export const SAMPLE = {
  notes: [
    { id: NOTE_A, title: '', body: 'First thought\n\nwith a second paragraph', created: T0, updated: T0 + 1000 },
    { id: NOTE_B, title: 'Café — 日本語 ✝', body: 'On [[john 1:1]], the Word.', created: T0 + 5000, updated: T0 + 6000 },
  ] as StoredNote[],
  boards: [
    {
      id: BOARD,
      name: 'Study plan',
      nodes: [
        { id: 'n1', kind: 'verse', x: 40, y: 40, book_slug: 'john', chapter: 1, verse: 1, translation: 'kjv', w: 220, h: 120, color: 'sky' },
        { id: 'n2', kind: 'note', x: 340, y: 40, noteId: NOTE_B },
        { id: 'n3', kind: 'text', x: 40, y: 240, title: 'Question', text: 'Who is the Word?' },
      ],
      edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'leads to' }],
      created: T0 + 8000,
      updated: T0 + 9000,
    },
  ],
  highlights: [
    { id: 'john:1:1', translation: 'kjv', book_slug: 'john', chapter: 1, verse: 1, color: 'amber', created: T0 + 100 },
    { id: 'john:1:2', translation: 'kjv', book_slug: 'john', chapter: 1, verse: 2, color: 'rose', created: T0 + 200 },
  ],
  colorLabels: { amber: 'Covenant promises' },
};

export async function openReader(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByTestId('chapter')).toBeVisible({ timeout: 30_000 });
}

interface Seed {
  notes?: unknown[];
  boards?: unknown[];
  highlights?: { id: string }[];
  colorLabels?: unknown;
}

/** Write records into the stores as the app does (keyed by id), then reload so the app loads them. */
export async function seed(page: Page, data: Seed): Promise<void> {
  await page.evaluate(
    (d) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('scriptura');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['notes', 'boards', 'highlights', 'settings'], 'readwrite');
          for (const n of (d.notes ?? []) as { id: string }[]) tx.objectStore('notes').put(n, n.id);
          for (const b of (d.boards ?? []) as { id: string }[]) tx.objectStore('boards').put(b, b.id);
          for (const h of d.highlights ?? []) tx.objectStore('highlights').put(h, h.id);
          if (d.colorLabels) tx.objectStore('settings').put(d.colorLabels, 'colorLabels');
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    data
  );
  await page.reload();
  await expect(page.getByTestId('chapter')).toBeVisible({ timeout: 30_000 });
}

export interface Stored {
  notes: StoredNote[];
  boards: { id: string; name: string; nodes: Record<string, unknown>[]; edges: Record<string, unknown>[]; created: number; updated: number }[];
  highlights: { id: string; color: string; created: number }[];
  colorLabels: Record<string, string> | null;
}

/** Everything the import touches, as IndexedDB holds it now. */
export function stored(page: Page): Promise<Stored> {
  return page.evaluate(
    () =>
      new Promise<Stored>((resolve, reject) => {
        const open = indexedDB.open('scriptura');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(['notes', 'boards', 'highlights', 'settings'], 'readonly');
          const out: Partial<Stored> = {};
          const read = (store: string, into: 'notes' | 'boards' | 'highlights') => {
            const r = tx.objectStore(store).getAll();
            r.onsuccess = () => {
              (out as Record<string, unknown>)[into] = r.result;
            };
          };
          read('notes', 'notes');
          read('boards', 'boards');
          read('highlights', 'highlights');
          const labels = tx.objectStore('settings').get('colorLabels');
          labels.onsuccess = () => {
            out.colorLabels = labels.result ?? null;
          };
          tx.oncomplete = () => resolve(out as Stored);
          tx.onerror = () => reject(tx.error);
        };
      })
  );
}

export async function openSettings(page: Page): Promise<void> {
  const panel = page.getByTestId('settings-panel');
  if (await panel.isVisible()) return;
  await page.getByTestId('settings-open').click();
  await expect(panel).toBeVisible();
}

/** The app's own export, through Settings: the bytes of the zip it downloads. */
export async function exportZip(page: Page): Promise<Buffer> {
  await openSettings(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('settings-export').click()]);
  const path = await download.path();
  expect(path).toBeTruthy();
  return readFileSync(path);
}

export interface Pick {
  name: string;
  buffer: Buffer;
  mimeType?: string;
}

/** Pick files in the native picker's place, and wait for the preview or the error. */
export async function pickFiles(page: Page, files: Pick[], outcome: 'preview' | 'error' = 'preview'): Promise<void> {
  await openSettings(page);
  await page
    .getByTestId('import-input')
    .setInputFiles(files.map((f) => ({ name: f.name, mimeType: f.mimeType ?? 'application/octet-stream', buffer: f.buffer })));
  await expect(page.getByTestId(outcome === 'preview' ? 'import-preview' : 'import-error')).toBeVisible({ timeout: 30_000 });
}

/** What an export looked like before `scriptura.json`: notes with their marker comments, and a board as a bullet list. */
export async function oldExport(): Promise<Buffer> {
  const marker = (title: string, id: string, updated: number, body: string) =>
    `# ${title}\n\n<!-- scriptura:note ${id} updated:${new Date(updated).toISOString()} -->\n\n${body}\n`;
  const blob = createZip([
    { name: 'notes/Old thoughts.md', content: marker('Old thoughts', NOTE_A, T0, 'Written before the backup existed.') },
    { name: 'notes/Another.md', content: marker('Another', NOTE_B, T0 + 1000, 'More of it, with “quotes” and 日本語.') },
    { name: 'boards/Study plan.md', content: '# Study plan\n\n- John 1:1\n' },
  ]);
  return Buffer.from(await blob.arrayBuffer());
}

const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};

/**
 * A deflate bomb: ~200 MB of zeros that compress to a few hundred KB, in an
 * archive whose headers declare 1 KB. The reader must stop at the declared
 * size, not inflate what the data really holds.
 */
export function deflateBomb(): Buffer {
  const data = deflateRawSync(Buffer.alloc(200 * 1024 * 1024), { level: 9 });
  const name = Buffer.from('scriptura.json');
  const crc = 0;
  const declared = 1024;
  const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(8), u16(0), u16(0), u32(crc), u32(data.length), u32(declared), u16(name.length), u16(0), name, data]);
  const central = Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(8), u16(0), u16(0), u32(crc), u32(data.length), u32(declared), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(0), name]);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(1), u16(1), u32(central.length), u32(local.length), u16(0)]);
  return Buffer.concat([local, central, end]);
}

/** A page on a device of its own: a fresh browser context, so its own IndexedDB. */
export async function freshPage(
  browser: Browser,
  baseURL: string | undefined,
  options: { watchPicker?: boolean } = {}
): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'en-US', acceptDownloads: true });
  const page = await context.newPage();
  if (options.watchPicker) await watchPicker(page);
  await openReader(page);
  return page;
}

/**
 * Record every time the page opens a file picker, and whether it did so while
 * the click that asked for it still counted as a user gesture. iOS Safari
 * opens a picker only then. Preferred to Playwright's `filechooser` event,
 * which races with the click under load (the interception is switched on
 * after the listener is added, and a picker opened before it is lost).
 */
export function watchPicker(page: Page): Promise<void> {
  return page.addInitScript(() => {
    const opened: { testid: string | null; gesture: boolean }[] = [];
    (window as unknown as { __pickerOpened: typeof opened }).__pickerOpened = opened;
    const click = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function (this: HTMLInputElement) {
      if (this.type === 'file') {
        opened.push({ testid: this.getAttribute('data-testid'), gesture: navigator.userActivation.isActive });
      }
      return click.call(this);
    };
  });
}

export const pickersOpened = (page: Page): Promise<{ testid: string | null; gesture: boolean }[]> =>
  page.evaluate(() => (window as unknown as { __pickerOpened: { testid: string | null; gesture: boolean }[] }).__pickerOpened);

/** The app's export of SAMPLE, made on a device of its own. */
export async function sampleExport(browser: Browser, baseURL: string | undefined): Promise<Buffer> {
  const page = await freshPage(browser, baseURL);
  await seed(page, SAMPLE);
  const zip = await exportZip(page);
  await page.context().close();
  return zip;
}

export interface CraftEntry {
  /** As the archive stores it: a string is written as UTF-8. */
  name: string;
  data: string;
  /** 8 (deflate) unless given. */
  method?: 0 | 8;
  /** Set bit 11 (the name is UTF-8). Finder and iOS do not, and write NFD names. */
  flag11?: boolean;
}

/** A zip the way some other tool wrote it: deflated, in a folder, Finder-style names. Nothing here needs `zip`. */
export function craftZip(entries: CraftEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.from(e.data, 'utf8');
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const flags = e.flag11 ? 0x800 : 0;
    const crc = crc32(raw);
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(flags), u16(method), u16(0), u16(0), u32(crc), u32(body.length), u32(raw.length), u16(name.length), u16(0), name, body]);
    centrals.push(Buffer.concat([u32(0x02014b50), u16(0x031e), u16(20), u16(flags), u16(method), u16(0), u16(0), u32(crc), u32(body.length), u32(raw.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
    locals.push(local);
    offset += local.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(central.length), u32(offset), u16(0)]);
  return Buffer.concat([...locals, central, end]);
}

/** The text of `scriptura.json` for SAMPLE, as the app would write it. */
export const sampleBackupText = (): string => JSON.stringify(toBackup(SAMPLE as never));
