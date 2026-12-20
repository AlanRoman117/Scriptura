/**
 * Import, from the picked files to a stored result: the part that touches the
 * browser. `importing.ts` decides what the files mean and `unzip.ts` opens a
 * zip; this reads the `File`s, hands each to the right one, reads what the
 * device holds *now*, and writes a confirmed plan in one transaction.
 *
 * Nothing here writes until `applyImport`, and that is called only after the
 * reader has seen the preview.
 */
import { CATALOGS } from '../i18n/catalogs';
import { BOARDS, HIGHLIGHTS, NOTES, SETTINGS, all, get, writeTogether, type Write } from './db';
import type { Board } from './canvas';
import { ImportError } from './import-error';
import { flushPending } from './pending';
import {
  collectImport,
  planImport,
  wantedInZip,
  type BookChapters,
  type ImportPlan,
  type Skipped,
} from './importing';
import { COLOR_LABELS, HIGHLIGHT_COLORS, type ColorLabels, type Highlight, type Note } from './notes';
import { looksLikeZip, readZip, type ZipText } from './unzip';

/** What may be picked at once, checked from the files' sizes before a byte is read. */
export const PICK_LIMITS = {
  /** Every export has a few thousand files at most; a zip is one. */
  files: 5100,
  /** All the picked files together. */
  totalBytes: 100 * 1024 * 1024,
  /** One picked file (a zip is also held to this inside `readZip`). */
  fileBytes: 50 * 1024 * 1024,
} as const;

/** More than one export picked at once: the second would be silently dropped, so the pick is refused. */
export class OneExportError extends Error {
  constructor() {
    super('one-export');
    this.name = 'OneExportError';
  }
}

/** The device's own stores could not be read (as opposed to a picked file). */
export class DeviceReadError extends Error {
  constructor(cause: unknown) {
    super('device-unreadable', { cause });
    this.name = 'DeviceReadError';
  }
}

/** The list of skipped files is capped like the format's own (`importing.ts`). */
const SKIP_LIST_CAP = 50;

/** A name for the preview: short, one line, nothing that could reorder the text around it. */
// eslint-disable-next-line no-control-regex
const SHOWN = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const shown = (name: string): string => (name.replace(SHOWN, '').trim() || '?').slice(0, 80);

/** Every language's word for an untitled note: the export wrote whichever the reader's interface had. */
export function untitledWords(): string[] {
  const words = new Set<string>();
  for (const catalog of Object.values(CATALOGS)) {
    words.add(catalog.common.untitledNote);
    words.add(catalog.cards.untitledNote);
  }
  return [...words];
}

/** slug -> number of chapters, as `importing.ts` checks anchors against. */
export function booksOf(bible: { books: { slug: string; chapters: unknown[] }[] }): BookChapters {
  return new Map(bible.books.map((b) => [b.slug, b.chapters.length]));
}

/** Give the page a frame to paint "Reading…" between heavy steps. */
const breathe = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const decoder = (): TextDecoder => new TextDecoder('utf-8', { fatal: true });

/**
 * The picked files as text, by what each one is.
 *
 * - Over a limit (count, one file, all together): refused whole, `too-large`
 *   or `too-many-files`, before reading anything.
 * - Bytes that look like a zip: opened by `readZip`, whatever the file is called.
 *   A file named `.zip` whose bytes are not one is refused (`not-zip`).
 * - `.json` and `.md`: strict UTF-8. One that is not is skipped and listed
 *   (`not-text`), not fatal: the others may be fine.
 * - Anything else is passed on with no text so that `collectImport` lists it
 *   as skipped (`not-markdown`) without it being read.
 */
export async function readPicked(files: File[]): Promise<{ files: ZipText[]; skipped: Skipped[] }> {
  if (files.length > PICK_LIMITS.files) throw new ImportError('too-many-files', String(files.length));
  let total = 0;
  for (const file of files) {
    if (file.size > PICK_LIMITS.fileBytes) throw new ImportError('too-large', 'file');
    total += file.size;
  }
  if (total > PICK_LIMITS.totalBytes) throw new ImportError('too-large', 'all together');

  // Two exports at once would have one silently dropped (the backup wins), so say so.
  let backups = 0;
  for (const file of files) {
    if (/(^|[\\/])scriptura\.json$/i.test(file.name)) backups++;
    else if (/\.zip$/i.test(file.name)) backups++;
    else if (!/\.(json|md)$/i.test(file.name) && looksLikeZip(new Uint8Array(await file.slice(0, 4).arrayBuffer()))) backups++;
  }
  if (backups > 1) throw new OneExportError();

  const out: ZipText[] = [];
  const skipped: Skipped[] = [];
  let notText = 0;
  for (const file of files) {
    const name = file.name;
    const textual = /\.(json|md)$/i.test(name);
    // The first bytes say whether it is a zip, without reading a large text file twice.
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (looksLikeZip(head)) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await breathe();
      out.push(...(await readZip(bytes, wantedInZip)));
      continue;
    }
    // Named like a zip and not one: say so, rather than the vaguer "nothing to import".
    if (/\.zip$/i.test(name)) throw new ImportError('not-zip');
    if (!textual) {
      out.push({ name, text: '' });
      continue;
    }
    const bytes = await file.arrayBuffer();
    try {
      out.push({ name, text: decoder().decode(bytes) });
    } catch {
      // Only the decoder can throw here: the bytes are not UTF-8.
      if (notText++ < SKIP_LIST_CAP) skipped.push({ kind: 'file', ref: shown(name), reason: 'not-text' });
    }
    await breathe();
  }
  if (notText > SKIP_LIST_CAP) skipped.push({ kind: 'file', ref: `+${notText - SKIP_LIST_CAP}`, reason: 'not-text' });
  return { files: out, skipped };
}

/** What the device holds right now, read from the stores and not from what the page last showed. */
export interface Device {
  notes: Note[];
  boards: Board[];
  highlights: Highlight[];
  colorLabels: ColorLabels;
}

/**
 * ⚠️ Not `listNotes` and the other loaders: they return an empty list when a
 * store cannot be read, which here would make a damaged store look empty and
 * the colour names a single record to be replaced. A failure to read stops the
 * import instead.
 */
export async function readDevice(): Promise<Device> {
  try {
    const [notes, boards, highlights, labels] = await Promise.all([
      all<Note>(NOTES),
      all<Board>(BOARDS),
      all<Highlight>(HIGHLIGHTS),
      get<ColorLabels>(SETTINGS, COLOR_LABELS),
    ]);
    return { notes, boards, highlights, colorLabels: labels ?? {} };
  } catch (error) {
    throw new DeviceReadError(error);
  }
}

/** A plan, and the colour names it fills in (what the device did not have when it was made). */
export type PreparedImport = ImportPlan & { fill: ColorLabels };

/** Pick, check and plan. Throws `ImportError` for a file that cannot be imported; writes nothing. */
export async function prepareImport(files: File[], books: BookChapters): Promise<PreparedImport> {
  // What the reader has typed in the last moments is only in memory: put it in the stores first,
  // so the plan is made against what the reader sees.
  await flushPending();
  const read = await readPicked(files);
  await breathe();
  const incoming = collectImport(read.files, books, { untitledWords: untitledWords() });
  incoming.skipped.push(...read.skipped);
  await breathe();
  const device = await readDevice();
  const plan = planImport(device, incoming, books);
  const fill: ColorLabels = {};
  for (const color of HIGHLIGHT_COLORS) {
    const label = plan.colorLabels.merged[color];
    if (label !== undefined && label !== device.colorLabels[color]) fill[color] = label;
  }
  return { ...plan, fill };
}

/** Does the plan add anything at all? */
export const hasChanges = (plan: ImportPlan): boolean =>
  plan.notes.add.length + plan.notes.copies.length > 0 ||
  plan.boards.add.length + plan.boards.copies.length > 0 ||
  plan.highlights.add.length > 0 ||
  plan.colorLabels.added > 0;

/**
 * Write a confirmed plan in one transaction. Notes, boards and highlights are
 * `add`ed, so one that has appeared since the preview aborts everything. The
 * colour names are the one record that is updated, and from what it holds
 * *inside the transaction*: a name another tab saved while the preview was
 * open is kept, and only the colours still without one are filled (`fill`).
 */
export async function applyImport(plan: PreparedImport): Promise<void> {
  await flushPending();
  const adds: Write[] = [
    ...[...plan.notes.add, ...plan.notes.copies].map((n) => ({ store: NOTES, key: n.id, value: n })),
    ...[...plan.boards.add, ...plan.boards.copies].map((b) => ({ store: BOARDS, key: b.id, value: b })),
    ...plan.highlights.add.map((h) => ({ store: HIGHLIGHTS, key: h.id, value: h })),
  ];
  const patch =
    Object.keys(plan.fill).length > 0
      ? {
          store: SETTINGS,
          key: COLOR_LABELS,
          update: (current: unknown): ColorLabels => {
            const labels: ColorLabels = typeof current === 'object' && current !== null ? { ...(current as ColorLabels) } : {};
            for (const color of HIGHLIGHT_COLORS) {
              if (plan.fill[color] !== undefined && !labels[color]?.trim()) labels[color] = plan.fill[color];
            }
            return labels;
          },
        }
      : undefined;
  return writeTogether(adds, [], patch);
}
