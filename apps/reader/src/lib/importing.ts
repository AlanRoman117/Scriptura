/**
 * Reading a backup, an old export or plain Markdown back in: parse, check, plan.
 *
 * Everything in an imported file is hostile until proven otherwise, so:
 *
 * - Records are rebuilt **field by field** from an allowlist into fresh object
 *   literals. A parsed object is never spread, assigned or kept, so unknown
 *   keys, `__proto__`, `constructor` and `prototype` simply never get copied.
 * - Every value is checked for type, range and length. A bad record is skipped
 *   with a reason (`Skipped`) and never fails the import; a file that is not
 *   what it claims fails whole, with an `ImportError` code.
 * - Text is sanitised (`cleanText`): no BOM, LF line ends, no control
 *   characters other than tab and LF, and NFC for titles and names.
 * - Nothing here touches storage or the DOM. `planImport` says what *would* be
 *   written; the caller writes it, in one transaction, after the reader confirms.
 *
 * ⚠️ Line ends: the sanitising turns CR LF and lone CR into LF in every text,
 * so a note body written with CR LF is read back with LF. That is the one way
 * a round trip is not byte-exact, and it is deliberate (a stored `\r` shows up
 * as a stray character in some editors and breaks the Markdown inverse).
 */
import { BACKUP_FILE, BACKUP_FORMAT, BACKUP_VERSION } from './backup';
import type { Board, BoardEdge, BoardNode, NodeKind } from './canvas';
import { ImportError } from './import-error';
import { BOARD_FENCE } from './markdown';
import {
  HIGHLIGHT_COLORS,
  highlightId,
  type ColorLabels,
  type Highlight,
  type HighlightColor,
  type Note,
} from './notes';

export interface ImportLimits {
  notes: number;
  boards: number;
  highlights: number;
  bodyChars: number;
  titleChars: number;
  boardNodes: number;
  boardEdges: number;
}

export const IMPORT_LIMITS: ImportLimits = {
  notes: 5000,
  boards: 500,
  highlights: 40000,
  bodyChars: 200000,
  titleChars: 300,
  boardNodes: 1000,
  boardEdges: 5000,
};

/** What the reader's open Bible says exists: slug -> number of chapters. */
export type BookChapters = ReadonlyMap<string, number>;

export type SkipReason =
  | 'bad-record'
  | 'bad-id'
  | 'too-long'
  | 'unknown-book'
  | 'out-of-range'
  | 'unknown-colour'
  | 'over-limit'
  | 'board-without-data'
  | 'not-markdown';

/**
 * A record that was left out. `ref` is only for showing: a short, sanitised
 * name for what was skipped (an id, a file name, `book:1:1`), never trusted.
 * For `over-limit` it is `+N`: how many records past the limit were dropped
 * from that kind, in one entry rather than one per record.
 */
export interface Skipped {
  kind: 'note' | 'board' | 'highlight' | 'label' | 'file';
  ref: string;
  reason: SkipReason;
}

export interface Incoming {
  notes: Note[];
  boards: Board[];
  highlights: Highlight[];
  colorLabels: ColorLabels;
  skipped: Skipped[];
  source: 'backup' | 'export-markdown' | 'markdown';
}

/* ── Sanitising and small checks ────────────────────────────────────────── */

const DAY = 24 * 60 * 60 * 1000;
/** Nothing in Scriptura is older than this; an earlier stamp is a corrupt one. */
const EARLIEST = Date.UTC(2020, 0, 1);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSLATION = /^[a-z0-9-]{1,32}$/;
const MAX_VERSE = 200;
const MAX_NODE_ID = 64;
const MAX_LABEL = 100;
const MAX_COORD = 1e6;
const MAX_SIZE = 1e5;
const MAX_REF = 80;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

/**
 * Text as the app stores it: no leading BOM, LF line ends, no control
 * characters but tab and LF, no lone surrogates (which cannot be written as UTF-8).
 */
export function cleanText(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .replace(LONE_SURROGATE, '');
}

/** A title or name: cleaned, NFC, on one line. */
const cleanLine = (text: string): string => cleanText(text).normalize('NFC').replace(/\n/g, ' ');

/** For display in `Skipped.ref`: short, one line, harmless. */
const refOf = (value: unknown, fallback: string): string => {
  const text = typeof value === 'string' || typeof value === 'number' ? cleanLine(String(value)) : '';
  return (text || fallback).slice(0, MAX_REF);
};

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A field only if the object itself has it, never one inherited. */
const own = (o: Rec, key: string): unknown => (Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isColor = (v: unknown): v is HighlightColor => (HIGHLIGHT_COLORS as readonly unknown[]).includes(v);

interface Ctx {
  books: BookChapters;
  now: number;
  newId: () => string;
  skipped: Skipped[];
}

/** A stamp in range, or null. */
const stampOf = (v: unknown, now: number): number | null =>
  isNum(v) && v >= EARLIEST && v <= now + DAY ? v : null;

/* ── The backup ─────────────────────────────────────────────────────────── */

function listOf(root: Rec, key: string, ctx: Ctx): unknown[] {
  const value = own(root, key);
  if (value === undefined) return [];
  if (Array.isArray(value)) return value;
  ctx.skipped.push({ kind: 'file', ref: key, reason: 'bad-record' });
  return [];
}

/** Keep the first `limit` that pass; say once how many more there were. */
function collect<T extends object>(
  kind: Skipped['kind'],
  records: unknown[],
  limit: number,
  ctx: Ctx,
  check: (raw: unknown) => T | SkipReason
): T[] {
  const kept: T[] = [];
  let over = 0;
  for (const raw of records) {
    if (kept.length >= limit) {
      over++;
      continue;
    }
    const result = check(raw);
    if (typeof result === 'string') {
      ctx.skipped.push({ kind, ref: refOf(isRec(raw) ? own(raw, 'id') : undefined, '?'), reason: result });
    } else {
      kept.push(result);
    }
  }
  if (over > 0) ctx.skipped.push({ kind, ref: `+${over}`, reason: 'over-limit' });
  return kept;
}

/** A passage's anchor, checked against the open Bible; or why not. */
function anchorOf(
  r: Rec,
  books: BookChapters
): { book_slug: string; chapter: number; verse: number } | SkipReason {
  const slug = own(r, 'book_slug');
  const chapters = typeof slug === 'string' ? books.get(slug) : undefined;
  if (typeof slug !== 'string' || chapters === undefined) return 'unknown-book';
  const chapter = own(r, 'chapter');
  const verse = own(r, 'verse');
  if (!isInt(chapter) || !isInt(verse)) return 'bad-record';
  if (chapter < 1 || chapter > chapters || verse < 1 || verse > MAX_VERSE) return 'out-of-range';
  return { book_slug: slug, chapter, verse };
}

function checkNote(raw: unknown, ctx: Ctx, seen: Set<string>): Note | SkipReason {
  if (!isRec(raw)) return 'bad-record';
  const id = own(raw, 'id');
  if (typeof id !== 'string' || !UUID.test(id)) return 'bad-id';
  const title = own(raw, 'title');
  const body = own(raw, 'body');
  if (typeof title !== 'string' || typeof body !== 'string') return 'bad-record';
  const cleanTitle = cleanLine(title);
  const cleanBody = cleanText(body);
  if (cleanTitle.length > IMPORT_LIMITS.titleChars || cleanBody.length > IMPORT_LIMITS.bodyChars) return 'too-long';
  const lower = id.toLowerCase();
  if (seen.has(lower)) return 'bad-record';
  seen.add(lower);
  const updated = stampOf(own(raw, 'updated'), ctx.now) ?? ctx.now;
  const created = stampOf(own(raw, 'created'), ctx.now) ?? updated;
  return { id: lower, title: cleanTitle, body: cleanBody, created, updated };
}

function checkHighlight(raw: unknown, ctx: Ctx, seen: Set<string>): Highlight | SkipReason {
  if (!isRec(raw)) return 'bad-record';
  const anchor = anchorOf(raw, ctx.books);
  if (typeof anchor === 'string') return anchor;
  const color = own(raw, 'color');
  if (!isColor(color)) return 'unknown-colour';
  const translation = own(raw, 'translation');
  if (typeof translation !== 'string' || !TRANSLATION.test(translation)) return 'bad-record';
  // The id is the passage; whatever the file says it is, it is recomputed.
  const id = highlightId(anchor);
  if (seen.has(id)) return 'bad-record';
  seen.add(id);
  return {
    id,
    translation,
    book_slug: anchor.book_slug,
    chapter: anchor.chapter,
    verse: anchor.verse,
    color,
    created: stampOf(own(raw, 'created'), ctx.now) ?? ctx.now,
  };
}

/** One card, or null: a card that fails any check is dropped, with its edges. */
function checkNode(raw: unknown, ctx: Ctx): BoardNode | null {
  if (!isRec(raw)) return null;
  const id = own(raw, 'id');
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_NODE_ID) return null;
  const kind = own(raw, 'kind');
  if (kind !== 'verse' && kind !== 'note' && kind !== 'text') return null;
  const x = own(raw, 'x');
  const y = own(raw, 'y');
  if (!isNum(x) || !isNum(y) || Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) return null;

  const node: BoardNode = { id: cleanLine(id), kind: kind as NodeKind, x, y };

  if (kind === 'verse') {
    const anchor = anchorOf(raw, ctx.books);
    if (typeof anchor === 'string') return null;
    node.book_slug = anchor.book_slug;
    node.chapter = anchor.chapter;
    node.verse = anchor.verse;
    const end = own(raw, 'endVerse');
    if (end !== undefined) {
      if (!isInt(end) || end < anchor.verse || end > MAX_VERSE) return null;
      node.endVerse = end;
    }
    const translation = own(raw, 'translation');
    if (translation !== undefined) {
      if (typeof translation !== 'string' || !TRANSLATION.test(translation)) return null;
      node.translation = translation;
    }
  } else if (kind === 'note') {
    const noteId = own(raw, 'noteId');
    if (typeof noteId !== 'string' || !UUID.test(noteId)) return null;
    node.noteId = noteId.toLowerCase();
  }

  const text = own(raw, 'text');
  if (text !== undefined) {
    if (typeof text !== 'string') return null;
    const clean = cleanText(text);
    if (clean.length > IMPORT_LIMITS.bodyChars) return null;
    node.text = clean;
  }
  const title = own(raw, 'title');
  if (title !== undefined) {
    if (typeof title !== 'string') return null;
    const clean = cleanLine(title);
    if (clean.length > IMPORT_LIMITS.titleChars) return null;
    node.title = clean;
  }
  for (const key of ['w', 'h'] as const) {
    const size = own(raw, key);
    if (size === undefined) continue;
    if (!isNum(size) || size < 0 || size > MAX_SIZE) return null;
    node[key] = size;
  }
  const color = own(raw, 'color');
  if (color !== undefined) {
    if (!isColor(color)) return null;
    node.color = color;
  }
  return node;
}

function checkBoard(raw: unknown, ctx: Ctx, seen: Set<string>): Board | SkipReason {
  if (!isRec(raw)) return 'bad-record';
  const id = own(raw, 'id');
  if (typeof id !== 'string' || !UUID.test(id)) return 'bad-id';
  const name = own(raw, 'name');
  if (typeof name !== 'string') return 'bad-record';
  const cleanName = cleanLine(name);
  if (cleanName.length > IMPORT_LIMITS.titleChars) return 'too-long';
  const lower = id.toLowerCase();
  if (seen.has(lower)) return 'bad-record';
  seen.add(lower);

  const rawNodes = own(raw, 'nodes');
  const rawEdges = own(raw, 'edges');
  const nodeList = Array.isArray(rawNodes) ? rawNodes : [];
  const edgeList = Array.isArray(rawEdges) ? rawEdges : [];

  const nodes: BoardNode[] = [];
  const nodeIds = new Set<string>();
  for (const candidate of nodeList.slice(0, IMPORT_LIMITS.boardNodes)) {
    const node = checkNode(candidate, ctx);
    if (!node || nodeIds.has(node.id)) continue;
    nodeIds.add(node.id);
    nodes.push(node);
  }
  if (nodeList.length > IMPORT_LIMITS.boardNodes) {
    ctx.skipped.push({ kind: 'board', ref: `${lower}/nodes +${nodeList.length - IMPORT_LIMITS.boardNodes}`, reason: 'over-limit' });
  }

  const edges: BoardEdge[] = [];
  const edgeIds = new Set<string>();
  for (const candidate of edgeList.slice(0, IMPORT_LIMITS.boardEdges)) {
    if (!isRec(candidate)) continue;
    const from = own(candidate, 'from');
    const to = own(candidate, 'to');
    if (typeof from !== 'string' || typeof to !== 'string') continue;
    const cleanFrom = cleanLine(from);
    const cleanTo = cleanLine(to);
    // An edge to a card that is not there (or was dropped) is dropped, not the board.
    if (!nodeIds.has(cleanFrom) || !nodeIds.has(cleanTo)) continue;
    const rawId = own(candidate, 'id');
    let edgeId = typeof rawId === 'string' && rawId.length > 0 && rawId.length <= MAX_NODE_ID ? cleanLine(rawId) : '';
    if (edgeId === '' || edgeIds.has(edgeId)) edgeId = ctx.newId();
    edgeIds.add(edgeId);
    const edge: BoardEdge = { id: edgeId, from: cleanFrom, to: cleanTo };
    const label = own(candidate, 'label');
    if (label !== undefined) {
      if (typeof label !== 'string') continue;
      const clean = cleanLine(label);
      if (clean.length > IMPORT_LIMITS.titleChars) continue;
      edge.label = clean;
    }
    edges.push(edge);
  }
  if (edgeList.length > IMPORT_LIMITS.boardEdges) {
    ctx.skipped.push({ kind: 'board', ref: `${lower}/edges +${edgeList.length - IMPORT_LIMITS.boardEdges}`, reason: 'over-limit' });
  }

  const updated = stampOf(own(raw, 'updated'), ctx.now) ?? ctx.now;
  const created = stampOf(own(raw, 'created'), ctx.now) ?? updated;
  return { id: lower, name: cleanName, nodes, edges, created, updated };
}

function checkLabels(raw: unknown, ctx: Ctx): ColorLabels {
  const labels: ColorLabels = {};
  if (raw === undefined) return labels;
  if (!isRec(raw)) {
    ctx.skipped.push({ kind: 'file', ref: 'colorLabels', reason: 'bad-record' });
    return labels;
  }
  for (const key of Object.keys(raw)) {
    if (!isColor(key)) {
      ctx.skipped.push({ kind: 'label', ref: refOf(key, '?'), reason: 'unknown-colour' });
      continue;
    }
    const value = own(raw, key);
    if (typeof value !== 'string') {
      ctx.skipped.push({ kind: 'label', ref: key, reason: 'bad-record' });
      continue;
    }
    const text = cleanLine(value).trim();
    if (text.length > MAX_LABEL) ctx.skipped.push({ kind: 'label', ref: key, reason: 'too-long' });
    else if (text) labels[key] = text;
  }
  return labels;
}

function fromBackup(text: string, ctx: Ctx): Incoming {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new ImportError('bad-json');
  }
  if (!isRec(parsed) || own(parsed, 'format') !== BACKUP_FORMAT) throw new ImportError('not-a-backup');
  const version = own(parsed, 'version');
  if (!isInt(version) || version < 1) throw new ImportError('not-a-backup');
  if (version > BACKUP_VERSION) throw new ImportError('newer-backup', String(version));

  const noteIds = new Set<string>();
  const boardIds = new Set<string>();
  const highlightIds = new Set<string>();
  return {
    notes: collect('note', listOf(parsed, 'notes', ctx), IMPORT_LIMITS.notes, ctx, (r) => checkNote(r, ctx, noteIds)),
    boards: collect('board', listOf(parsed, 'boards', ctx), IMPORT_LIMITS.boards, ctx, (r) =>
      checkBoard(r, ctx, boardIds)
    ),
    highlights: collect('highlight', listOf(parsed, 'highlights', ctx), IMPORT_LIMITS.highlights, ctx, (r) =>
      checkHighlight(r, ctx, highlightIds)
    ),
    colorLabels: checkLabels(own(parsed, 'colorLabels'), ctx),
    skipped: ctx.skipped,
    source: 'backup',
  };
}

/* ── Markdown: the export's own files, and anyone else's ────────────────── */

const MARKER = /^# ([^\n]*)\n\n<!-- scriptura:note ([0-9a-fA-F-]{36}) updated:([^\s]+) -->/;

const baseName = (name: string): string => name.split(/[\\/]/).pop() ?? name;

/**
 * One `.md` file as a note, or why not.
 *
 * `toMarkdown` (lib/export.ts) wrote `# <title or the untitled word>`, a blank
 * line, `<!-- scriptura:note <id> updated:<ISO> -->`, a blank line, the body and
 * one newline. This is its inverse, exact for a note without a board fence: the
 * marker is read only where the export put it (straight after the heading), so
 * the same text later in a body is just body. An untitled note's file is named
 * `<id>.md` (`mirrorFiles`), and that is what tells its heading, which is the
 * untitled *word* in whatever language, from a title.
 *
 * Without the marker the file is anyone's Markdown: a new note, titled by its
 * first-line `# ` heading or else its file name.
 */
function noteFromMarkdown(
  name: string,
  raw: string,
  ctx: Ctx
): { note: Note; exported: boolean } | SkipReason {
  const text = cleanText(raw);
  const file = baseName(name);
  const marker = MARKER.exec(text);
  const stamp = marker ? new Date(marker[3]).getTime() : NaN;
  if (marker && UUID.test(marker[2]) && Number.isFinite(stamp)) {
    const id = marker[2].toLowerCase();
    const untitled = file.toLowerCase() === `${id}.md`;
    const title = untitled ? '' : marker[1].normalize('NFC');
    let body = text.slice(marker[0].length);
    body = body.startsWith('\n\n') ? body.slice(2) : body.startsWith('\n') ? body.slice(1) : body;
    if (body.endsWith('\n')) body = body.slice(0, -1);
    if (title.length > IMPORT_LIMITS.titleChars || body.length > IMPORT_LIMITS.bodyChars) return 'too-long';
    const updated = stampOf(stamp, ctx.now) ?? ctx.now;
    return { note: { id, title, body, created: updated, updated }, exported: true };
  }

  let title: string;
  let body: string;
  const heading = /^# ([^\n]*)(?:\n|$)/.exec(text);
  if (heading) {
    title = heading[1].normalize('NFC').replace(/\s+$/, '');
    body = text.slice(heading[0].length).replace(/^\n+/, '');
  } else {
    title = '';
    body = text;
  }
  if (!title) title = cleanLine(file.replace(/\.md$/i, '')).trim();
  body = body.replace(/\n+$/, '');
  if (title.length > IMPORT_LIMITS.titleChars || body.length > IMPORT_LIMITS.bodyChars) return 'too-long';
  return { note: { id: ctx.newId(), title, body, created: ctx.now, updated: ctx.now }, exported: false };
}

/* ── Collecting ─────────────────────────────────────────────────────────── */

/**
 * Everything importable in these files, checked and rebuilt, and what was left out.
 *
 * `files` are already read as text: from a zip through `readZip(wantedInZip)`,
 * or picked directly. A `scriptura.json` wins when there is one (any other
 * `.json` picked on its own is tried as a backup if there is no such name);
 * otherwise each `.md` is a note. Throws `ImportError` (`bad-json`,
 * `not-a-backup`, `newer-backup`, `nothing-to-import`).
 */
export function collectImport(
  files: { name: string; text: string }[],
  books: BookChapters,
  opts: { now?: number; newId?: () => string } = {}
): Incoming {
  const ctx: Ctx = {
    books,
    now: opts.now ?? Date.now(),
    newId: opts.newId ?? (() => crypto.randomUUID()),
    skipped: [],
  };

  const depth = (name: string) => name.split(/[\\/]/).length;
  const jsons = files.filter((f) => /\.json$/i.test(f.name)).sort((a, b) => depth(a.name) - depth(b.name));
  const backup = jsons.find((f) => baseName(f.name) === BACKUP_FILE) ?? jsons[0];

  let incoming: Incoming;
  if (backup) {
    incoming = fromBackup(backup.text, ctx);
  } else {
    const notes: Note[] = [];
    const seen = new Set<string>();
    let exported = false;
    let over = 0;
    for (const file of files) {
      const ref = refOf(file.name, '?');
      if (!/\.md$/i.test(file.name)) {
        ctx.skipped.push({ kind: 'file', ref, reason: 'not-markdown' });
        continue;
      }
      // Boards in an old export were bullet lists: no positions, sizes or colours to rebuild from.
      const parts = file.name.split(/[\\/]/);
      if (parts.length >= 2 && parts[parts.length - 2] === 'boards') {
        ctx.skipped.push({ kind: 'board', ref, reason: 'board-without-data' });
        continue;
      }
      if (notes.length >= IMPORT_LIMITS.notes) {
        over++;
        continue;
      }
      const result = noteFromMarkdown(file.name, file.text, ctx);
      if (typeof result === 'string') {
        ctx.skipped.push({ kind: 'note', ref, reason: result });
      } else if (seen.has(result.note.id)) {
        ctx.skipped.push({ kind: 'note', ref, reason: 'bad-record' });
      } else {
        seen.add(result.note.id);
        exported ||= result.exported;
        notes.push(result.note);
      }
    }
    if (over > 0) ctx.skipped.push({ kind: 'note', ref: `+${over}`, reason: 'over-limit' });
    incoming = {
      notes,
      boards: [],
      highlights: [],
      colorLabels: {},
      skipped: ctx.skipped,
      source: exported ? 'export-markdown' : 'markdown',
    };
  }

  const nothing =
    incoming.notes.length === 0 &&
    incoming.boards.length === 0 &&
    incoming.highlights.length === 0 &&
    Object.keys(incoming.colorLabels).length === 0;
  if (nothing) throw new ImportError('nothing-to-import');
  return incoming;
}

/* ── Planning ───────────────────────────────────────────────────────────── */

export interface ImportPlan {
  notes: { add: Note[]; copies: Note[]; unchanged: number };
  boards: { add: Board[]; copies: Board[]; unchanged: number };
  highlights: { add: Highlight[]; kept: number };
  colorLabels: { add: ColorLabels; kept: number };
  skipped: Skipped[];
}

const sameNode = (a: BoardNode, b: BoardNode): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if ((a as unknown as Rec)[key] !== (b as unknown as Rec)[key]) return false;
  }
  return true;
};

const sameBoard = (device: Board, incoming: Board): boolean =>
  cleanLine(device.name) === incoming.name &&
  device.nodes.length === incoming.nodes.length &&
  device.edges.length === incoming.edges.length &&
  incoming.nodes.every((n, i) => sameNode(device.nodes[i], n)) &&
  incoming.edges.every((e, i) => {
    const d = device.edges[i];
    return d.id === e.id && d.from === e.from && d.to === e.to && (d.label ?? undefined) === (e.label ?? undefined);
  });

/**
 * What importing would do to this device, and nothing else.
 *
 * By id: a note or board the device does not have is added; one the device has,
 * with the same content, is unchanged; one that differs is added as a **copy
 * with a fresh id** (the device's own is never overwritten). References follow
 * the copies: a board's note cards, and the ```scriptura-board fences in the
 * bodies of notes that are added or copied. Highlights are by passage: new ones
 * are added, and a verse the device already marked keeps the device's colour.
 * A colour name fills only a colour the device has not named.
 */
export function planImport(
  device: { notes: Note[]; boards: Board[]; highlights: Highlight[]; colorLabels: ColorLabels },
  incoming: Incoming,
  opts: { newId?: () => string } = {}
): ImportPlan {
  const mint = opts.newId ?? (() => crypto.randomUUID());
  const used = new Set<string>([
    ...device.notes.map((n) => n.id.toLowerCase()),
    ...device.boards.map((b) => b.id.toLowerCase()),
    ...incoming.notes.map((n) => n.id),
    ...incoming.boards.map((b) => b.id),
  ]);
  const fresh = (): string => {
    for (let i = 0; i < 100; i++) {
      const id = mint().toLowerCase();
      if (!used.has(id)) {
        used.add(id);
        return id;
      }
    }
    throw new Error('newId keeps returning ids already in use');
  };

  const deviceNotes = new Map(device.notes.map((n) => [n.id.toLowerCase(), n]));
  const deviceBoards = new Map(device.boards.map((b) => [b.id.toLowerCase(), b]));

  // First decide each note's and board's fate, then rewrite references, since
  // a note refers to boards and a board to notes.
  const noteCopies = new Map<string, string>();
  const boardCopies = new Map<string, string>();
  const noteFate = incoming.notes.map((note) => {
    const have = deviceNotes.get(note.id);
    if (!have) return 'add' as const;
    if (cleanLine(have.title) === note.title && cleanText(have.body) === note.body) return 'same' as const;
    noteCopies.set(note.id, fresh());
    return 'copy' as const;
  });
  const boardFate = incoming.boards.map((board) => {
    const have = deviceBoards.get(board.id);
    if (!have) return 'add' as const;
    if (sameBoard(have, board)) return 'same' as const;
    boardCopies.set(board.id, fresh());
    return 'copy' as const;
  });

  const remapBody = (body: string): string =>
    body.replace(new RegExp('```' + BOARD_FENCE + '\\n([\\s\\S]*?)\\n?```', 'g'), (whole, id: string) => {
      const to = boardCopies.get(id.trim().toLowerCase());
      return to ? whole.replace(id.trim(), to) : whole;
    });

  const plan: ImportPlan = {
    notes: { add: [], copies: [], unchanged: 0 },
    boards: { add: [], copies: [], unchanged: 0 },
    highlights: { add: [], kept: 0 },
    colorLabels: { add: {}, kept: 0 },
    skipped: incoming.skipped,
  };

  incoming.notes.forEach((note, i) => {
    const fate = noteFate[i];
    if (fate === 'same') {
      plan.notes.unchanged++;
      return;
    }
    const out: Note = {
      id: fate === 'copy' ? noteCopies.get(note.id)! : note.id,
      title: note.title,
      body: remapBody(note.body),
      created: note.created,
      updated: note.updated,
    };
    (fate === 'copy' ? plan.notes.copies : plan.notes.add).push(out);
  });

  incoming.boards.forEach((board, i) => {
    const fate = boardFate[i];
    if (fate === 'same') {
      plan.boards.unchanged++;
      return;
    }
    const out: Board = {
      id: fate === 'copy' ? boardCopies.get(board.id)! : board.id,
      name: board.name,
      nodes: board.nodes.map((n) => {
        const copy: BoardNode = { ...n };
        if (n.noteId !== undefined) copy.noteId = noteCopies.get(n.noteId) ?? n.noteId;
        return copy;
      }),
      edges: board.edges.map((e) => ({ ...e })),
      created: board.created,
      updated: board.updated,
    };
    (fate === 'copy' ? plan.boards.copies : plan.boards.add).push(out);
  });

  const held = new Set(device.highlights.map((h) => highlightId(h)));
  for (const h of incoming.highlights) {
    if (held.has(h.id)) plan.highlights.kept++;
    else plan.highlights.add.push({ ...h });
  }

  for (const color of HIGHLIGHT_COLORS) {
    const label = incoming.colorLabels[color];
    if (label === undefined) continue;
    if (device.colorLabels[color]?.trim()) plan.colorLabels.kept++;
    else plan.colorLabels.add[color] = label;
  }

  return plan;
}

/* ── Which zip entries to read ──────────────────────────────────────────── */

/**
 * The names `readZip` should read: `scriptura.json`, `notes/<name>.md` and
 * `boards/<name>.md`, each at the archive root or under exactly one leading
 * folder (an extracted export zipped again). Anything else is never read.
 *
 * `boards/*.md` is accepted although no board can be rebuilt from one: an old
 * export's board files are counted as `board-without-data` by `collectImport`,
 * which needs to see them to say so. They are never turned into anything.
 *
 * Refused outright: a `..` or `.` or empty segment, a backslash, a leading `/`,
 * a drive letter, NUL and other control characters, deeper nesting, macOS's
 * `__MACOSX` resource forks and `._*` files.
 */
export function wantedInZip(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || /[\u0000-\u001F\u007F]/.test(name)) {
    return false;
  }
  const parts = name.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return false;
  if (parts.length > 3) return false;
  const [first] = parts;
  if (first === '__MACOSX') return false;
  const file = parts[parts.length - 1];
  if (file.startsWith('._')) return false;
  // Drop the one leading folder, when there is one and what follows is a known shape.
  const tails = [parts, parts.slice(1)];
  return tails.some((tail) => {
    if (tail.length === 1) return tail[0] === BACKUP_FILE;
    return tail.length === 2 && (tail[0] === 'notes' || tail[0] === 'boards') && /^.+\.md$/.test(tail[1]);
  });
}
