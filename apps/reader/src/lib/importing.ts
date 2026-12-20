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
import { BOARD_FENCE, FENCE } from './markdown';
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
  titleChars: 1000,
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
  | 'not-markdown'
  | 'not-text'
  /** A loose `.md` picked beside a backup: the backup wins, import the file on its own. */
  | 'with-export';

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
  /**
   * Notes that were given a fresh id because their file had none (plain
   * Markdown), so the only way to know one is already on the device is its
   * content. Absent: every note of a `markdown` source, none of the others.
   */
  freshIds?: ReadonlySet<string>;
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
const BIDI = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const refOf = (value: unknown, fallback: string): string => {
  // Bidi controls stay in stored text but not in a label, where they could
  // make a file name read as something else in the preview.
  const text = typeof value === 'string' || typeof value === 'number' ? cleanLine(String(value)).replace(BIDI, '') : '';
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
  /** Null: no Bible to check against (the device's own boards), so any slug and chapter up to 200 passes. */
  books: BookChapters | null;
  now: number;
  newId: () => string;
  skipped: Skipped[];
  /** Entries past `SKIP_LIST_CAP` for a (kind, reason), folded into one at the end. */
  folded: Map<string, { kind: Skipped['kind']; reason: SkipReason; count: number }>;
  seen: Map<string, number>;
}

/** A junk file must not make a list the preview cannot show: 50 per (kind, reason), then one `+N`. */
const SKIP_LIST_CAP = 50;

function skip(ctx: Ctx, kind: Skipped['kind'], ref: string, reason: SkipReason): void {
  // `over-limit` entries are few (a handful, plus one per board) and each says
  // how many records went; folding them would make the count meaningless.
  if (reason === 'over-limit') {
    ctx.skipped.push({ kind, ref, reason });
    return;
  }
  const key = `${kind}:${reason}`;
  const n = ctx.seen.get(key) ?? 0;
  ctx.seen.set(key, n + 1);
  if (n < SKIP_LIST_CAP) {
    ctx.skipped.push({ kind, ref, reason });
    return;
  }
  const f = ctx.folded.get(key);
  if (f) f.count++;
  else ctx.folded.set(key, { kind, reason, count: 1 });
}

const finishSkipped = (ctx: Ctx): Skipped[] => {
  for (const f of ctx.folded.values()) ctx.skipped.push({ kind: f.kind, ref: `+${f.count}`, reason: f.reason });
  ctx.folded.clear();
  return ctx.skipped;
};

const makeCtx = (books: BookChapters | null, now: number, newId: () => string): Ctx => ({
  books,
  now,
  newId,
  skipped: [],
  folded: new Map(),
  seen: new Map(),
});

/** A stamp in range, or null. */
const stampOf = (v: unknown, now: number): number | null =>
  isNum(v) && v >= EARLIEST && v <= now + DAY ? v : null;

/**
 * A record's two stamps, repaired. `created` falls back to `updated`, and
 * `updated` to now, but a record with neither valid gets the earliest allowed
 * date for both: a corrupt file read twice must give the same record twice,
 * or each re-import would add another copy of it.
 */
function stampsOf(raw: Rec, now: number): { created: number; updated: number } {
  const u = stampOf(own(raw, 'updated'), now);
  const c = stampOf(own(raw, 'created'), now);
  if (u === null && c === null) return { created: EARLIEST, updated: EARLIEST };
  const updated = u ?? now;
  return { created: c ?? updated, updated };
}

/* ── The backup ─────────────────────────────────────────────────────────── */

function listOf(root: Rec, key: string, ctx: Ctx): unknown[] {
  const value = own(root, key);
  if (value === undefined) return [];
  if (Array.isArray(value)) return value;
  skip(ctx, 'file', key, 'bad-record');
  return [];
}

/** Keep the first `limit` that pass; say once how many more there were. */
function collect<T extends object>(
  kind: Skipped['kind'],
  records: unknown[],
  limit: number,
  ctx: Ctx,
  refFor: (raw: unknown) => string,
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
    if (typeof result === 'string') skip(ctx, kind, refFor(raw), result);
    else kept.push(result);
  }
  if (over > 0) skip(ctx, kind, `+${over}`, 'over-limit');
  return kept;
}

const idRef = (raw: unknown): string => refOf(isRec(raw) ? own(raw, 'id') : undefined, '?');
const anchorRef = (raw: unknown): string => {
  if (!isRec(raw)) return '?';
  const slug = own(raw, 'book_slug');
  const chapter = own(raw, 'chapter');
  const verse = own(raw, 'verse');
  return typeof slug === 'string' && isNum(chapter) && isNum(verse) ? refOf(`${slug}:${chapter}:${verse}`, '?') : '?';
};

/** A passage's anchor, checked against the open Bible; or why not. */
function anchorOf(
  r: Rec,
  books: BookChapters | null
): { book_slug: string; chapter: number; verse: number } | SkipReason {
  const slug = own(r, 'book_slug');
  const chapters = typeof slug === 'string' ? (books ? books.get(slug) : slug ? 200 : undefined) : undefined;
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
  const { created, updated } = stampsOf(raw, ctx.now);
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

/**
 * One card, or null: a card with a bad id, kind, position, anchor or text is
 * dropped (with its edges). An optional size or colour that is not valid is
 * just left off, since the card is still a card without it.
 */
function checkNode(raw: unknown, ctx: Ctx): BoardNode | null {
  if (!isRec(raw)) return null;
  const rawId = own(raw, 'id');
  // Clean first: an id of only control characters is empty, and is refused.
  const id = typeof rawId === 'string' ? cleanLine(rawId) : '';
  if (id.length === 0 || id.length > MAX_NODE_ID) return null;
  const kind = own(raw, 'kind');
  if (kind !== 'verse' && kind !== 'note' && kind !== 'text') return null;
  const x = own(raw, 'x');
  const y = own(raw, 'y');
  if (!isNum(x) || !isNum(y) || Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) return null;

  const node: BoardNode = { id, kind: kind as NodeKind, x, y };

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
    if (isNum(size) && size >= 0 && size <= MAX_SIZE) node[key] = size;
  }
  const color = own(raw, 'color');
  if (isColor(color)) node.color = color;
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
  // A board that lost anything on the way in is said so, once, though it is kept.
  let lost = (rawNodes !== undefined && !Array.isArray(rawNodes)) || (rawEdges !== undefined && !Array.isArray(rawEdges));
  const nodeList = Array.isArray(rawNodes) ? rawNodes : [];
  const edgeList = Array.isArray(rawEdges) ? rawEdges : [];

  const nodes: BoardNode[] = [];
  const nodeIds = new Set<string>();
  for (const candidate of nodeList.slice(0, IMPORT_LIMITS.boardNodes)) {
    const node = checkNode(candidate, ctx);
    if (!node || nodeIds.has(node.id)) {
      lost = true;
      continue;
    }
    nodeIds.add(node.id);
    nodes.push(node);
  }
  if (nodeList.length > IMPORT_LIMITS.boardNodes) {
    skip(ctx, 'board', `${lower}/nodes +${nodeList.length - IMPORT_LIMITS.boardNodes}`, 'over-limit');
  }

  const edges: BoardEdge[] = [];
  const edgeIds = new Set<string>();
  for (const candidate of edgeList.slice(0, IMPORT_LIMITS.boardEdges)) {
    const edge = checkEdge(candidate, ctx, nodeIds, edgeIds);
    if (edge) edges.push(edge);
    else lost = true;
  }
  if (edgeList.length > IMPORT_LIMITS.boardEdges) {
    skip(ctx, 'board', `${lower}/edges +${edgeList.length - IMPORT_LIMITS.boardEdges}`, 'over-limit');
  }
  if (lost) skip(ctx, 'board', lower, 'bad-record');

  const { created, updated } = stampsOf(raw, ctx.now);
  return { id: lower, name: cleanName, nodes, edges, created, updated };
}

/** An edge between two cards that are there; an edge to nowhere is dropped, not the board. */
function checkEdge(raw: unknown, ctx: Ctx, nodeIds: Set<string>, edgeIds: Set<string>): BoardEdge | null {
  if (!isRec(raw)) return null;
  const from = own(raw, 'from');
  const to = own(raw, 'to');
  if (typeof from !== 'string' || typeof to !== 'string') return null;
  const cleanFrom = cleanLine(from);
  const cleanTo = cleanLine(to);
  if (!nodeIds.has(cleanFrom) || !nodeIds.has(cleanTo)) return null;
  const rawId = own(raw, 'id');
  let id = typeof rawId === 'string' && rawId.length > 0 && rawId.length <= MAX_NODE_ID ? cleanLine(rawId) : '';
  if (id === '' || edgeIds.has(id)) id = ctx.newId();
  const edge: BoardEdge = { id, from: cleanFrom, to: cleanTo };
  const label = own(raw, 'label');
  if (label !== undefined) {
    if (typeof label !== 'string') return null;
    const clean = cleanLine(label);
    if (clean.length > IMPORT_LIMITS.titleChars) return null;
    edge.label = clean;
  }
  edgeIds.add(id);
  return edge;
}

function checkLabels(raw: unknown, ctx: Ctx): ColorLabels {
  const labels: ColorLabels = {};
  if (raw === undefined) return labels;
  if (!isRec(raw)) {
    skip(ctx, 'file', 'colorLabels', 'bad-record');
    return labels;
  }
  for (const key of Object.keys(raw)) {
    if (!isColor(key)) {
      skip(ctx, 'label', refOf(key, '?'), 'unknown-colour');
      continue;
    }
    const value = own(raw, key);
    if (typeof value !== 'string') {
      skip(ctx, 'label', key, 'bad-record');
      continue;
    }
    const text = cleanLine(value).trim();
    if (text.length > MAX_LABEL) skip(ctx, 'label', key, 'too-long');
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
    notes: collect('note', listOf(parsed, 'notes', ctx), IMPORT_LIMITS.notes, ctx, idRef, (r) =>
      checkNote(r, ctx, noteIds)
    ),
    boards: collect('board', listOf(parsed, 'boards', ctx), IMPORT_LIMITS.boards, ctx, idRef, (r) =>
      checkBoard(r, ctx, boardIds)
    ),
    highlights: collect(
      'highlight',
      listOf(parsed, 'highlights', ctx),
      IMPORT_LIMITS.highlights,
      ctx,
      anchorRef,
      (r) => checkHighlight(r, ctx, highlightIds)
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
 * The words an untitled note's heading may be, when no catalog is given: what
 * the English interface writes (`cards.untitledNote` in the export, and
 * `common.untitledNote`). The caller passes every language's word.
 */
const DEFAULT_UNTITLED: readonly string[] = ['Untitled note', 'Untitled'];

/**
 * One `.md` file as a note, or why not.
 *
 * `toMarkdown` (lib/export.ts) wrote `# <title or the untitled word>`, a blank
 * line, `<!-- scriptura:note <id> updated:<ISO> -->`, a blank line, the body and
 * one newline. This is its inverse, exact for a note without a board fence: the
 * marker is read only where the export put it (straight after the heading), so
 * the same text later in a body is just body. An untitled note's file is named
 * `<id>.md` (`mirrorFiles`) and its heading is the untitled word: a note has no
 * title only when both are so (a title that happens to be a file-name-hostile
 * string such as `///` is also stored as `<id>.md`, and keeps its heading).
 *
 * Without the marker the file is anyone's Markdown: a new note, titled by its
 * first-line `# ` heading or else its file name.
 */
function noteFromMarkdown(
  name: string,
  raw: string,
  ctx: Ctx,
  untitled: readonly string[]
): { note: Note; exported: boolean } | SkipReason {
  const text = cleanText(raw);
  const file = baseName(name);
  const marker = MARKER.exec(text);
  const stamp = marker ? new Date(marker[3]).getTime() : NaN;
  if (marker && UUID.test(marker[2]) && Number.isFinite(stamp)) {
    const id = marker[2].toLowerCase();
    const isUntitled = file.toLowerCase() === `${id}.md` && untitled.includes(marker[1]);
    const title = isUntitled ? '' : marker[1].normalize('NFC');
    let body = text.slice(marker[0].length);
    body = body.startsWith('\n\n') ? body.slice(2) : body.startsWith('\n') ? body.slice(1) : body;
    if (body.endsWith('\n')) body = body.slice(0, -1);
    if (title.length > IMPORT_LIMITS.titleChars || body.length > IMPORT_LIMITS.bodyChars) return 'too-long';
    const updated = stampOf(stamp, ctx.now) ?? ctx.now;
    return { note: { id, title, body, created: updated, updated }, exported: true };
  }

  let title = '';
  let body = text;
  const heading = /^# ([^\n]*)(?:\n|$)/.exec(text);
  if (heading) {
    const candidate = heading[1].normalize('NFC').replace(/\s+$/, '');
    // A heading too long to be a title stays where it is, in the body.
    if (candidate.length <= IMPORT_LIMITS.titleChars) {
      title = candidate;
      body = text.slice(heading[0].length).replace(/^\n+/, '');
    }
  }
  if (!title) title = cleanLine(file.replace(/\.md$/i, '')).trim();
  body = body.replace(/\n+$/, '');
  if (title.length > IMPORT_LIMITS.titleChars || body.length > IMPORT_LIMITS.bodyChars) return 'too-long';
  return { note: { id: ctx.newId(), title, body, created: ctx.now, updated: ctx.now }, exported: false };
}

/* ── Collecting ─────────────────────────────────────────────────────────── */

/** The export's own readable copies of what the backup holds: `notes/x.md`, `boards/x.md`, at the root or in one folder. */
const isMirrorOfBackup = (name: string): boolean => {
  const parts = name.split(/[\\/]/);
  return parts.length >= 2 && parts.length <= 3 && (parts[parts.length - 2] === 'notes' || parts[parts.length - 2] === 'boards');
};

/**
 * Everything importable in these files, checked and rebuilt, and what was left out.
 *
 * `files` are already read as text: from a zip through `readZip(wantedInZip)`,
 * or picked directly. A `scriptura.json` wins when there is one; a `.json` of
 * any other name is tried as a backup only when it is the one file picked
 * (otherwise it is listed as skipped, so a foreign file cannot take over).
 * Without a backup each `.md` is a note. When a backup wins, `.md` files that
 * are not the export's own `notes/` and `boards/` copies are listed as skipped
 * (`not-markdown`: not read as notes). Throws `ImportError` (`bad-json`,
 * `not-a-backup`, `newer-backup`, `nothing-to-import`).
 *
 * `untitledWords`: every language's word for an untitled note, so an exported
 * heading that is that word (in a file named `<id>.md`) is read as no title.
 */
export function collectImport(
  files: { name: string; text: string }[],
  books: BookChapters,
  opts: { now?: number; newId?: () => string; untitledWords?: readonly string[] } = {}
): Incoming {
  const ctx = makeCtx(books, opts.now ?? Date.now(), opts.newId ?? (() => crypto.randomUUID()));
  const untitled = opts.untitledWords ?? DEFAULT_UNTITLED;

  const depth = (name: string) => name.split(/[\\/]/).length;
  const jsons = files.filter((f) => /\.json$/i.test(f.name)).sort((a, b) => depth(a.name) - depth(b.name));
  const backup =
    jsons.find((f) => baseName(f.name) === BACKUP_FILE) ?? (files.length === 1 ? jsons[0] : undefined);

  let incoming: Incoming;
  if (backup) {
    for (const file of files) {
      if (file === backup) continue;
      if (/\.json$/i.test(file.name) || !isMirrorOfBackup(file.name)) {
        skip(ctx, 'file', refOf(file.name, '?'), /\.md$/i.test(file.name) ? 'with-export' : 'not-markdown');
      }
    }
    incoming = fromBackup(backup.text, ctx);
  } else {
    const notes: Note[] = [];
    const seen = new Set<string>();
    const freshIds = new Set<string>();
    let exported = false;
    let over = 0;
    for (const file of files) {
      const ref = refOf(file.name, '?');
      if (!/\.md$/i.test(file.name)) {
        skip(ctx, 'file', ref, 'not-markdown');
        continue;
      }
      // Boards in an old export were bullet lists: no positions, sizes or colours to rebuild from.
      const parts = file.name.split(/[\\/]/);
      if (parts.length >= 2 && parts[parts.length - 2] === 'boards') {
        skip(ctx, 'board', ref, 'board-without-data');
        continue;
      }
      if (notes.length >= IMPORT_LIMITS.notes) {
        over++;
        continue;
      }
      const result = noteFromMarkdown(file.name, file.text, ctx, untitled);
      if (typeof result === 'string') {
        skip(ctx, 'note', ref, result);
      } else if (seen.has(result.note.id)) {
        skip(ctx, 'note', ref, 'bad-record');
      } else {
        seen.add(result.note.id);
        exported ||= result.exported;
        if (!result.exported) freshIds.add(result.note.id);
        notes.push(result.note);
      }
    }
    if (over > 0) skip(ctx, 'note', `+${over}`, 'over-limit');
    incoming = {
      notes,
      boards: [],
      highlights: [],
      colorLabels: {},
      skipped: ctx.skipped,
      source: exported ? 'export-markdown' : 'markdown',
      freshIds,
    };
  }
  incoming.skipped = finishSkipped(ctx);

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
  /**
   * `merged` is the whole record to write: the device's names with the fills
   * added, so writing it never wipes a name the device has. `added` is how many
   * colours were filled and `kept` how many the device already named.
   */
  colorLabels: { merged: ColorLabels; added: number; kept: number };
  skipped: Skipped[];
}

const sameNode = (a: BoardNode, b: BoardNode): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if ((a as unknown as Rec)[key] !== (b as unknown as Rec)[key]) return false;
  }
  return true;
};

/** Same name, cards and connections. Edge ids are not compared: they name nothing the reader sees. */
const sameBoard = (a: Board, b: Board): boolean =>
  a.name === b.name &&
  a.nodes.length === b.nodes.length &&
  a.edges.length === b.edges.length &&
  a.nodes.every((n, i) => sameNode(n, b.nodes[i])) &&
  a.edges.every((e, i) => e.from === b.edges[i].from && e.to === b.edges[i].to && e.label === b.edges[i].label);

/**
 * Rewrite the id inside every ```scriptura-board fence of a body.
 *
 * Walks lines the way the renderer does (`FENCE` from markdown.ts, which allows
 * indentation, a space after the backticks and trailing spaces), so it touches
 * exactly the fences that draw a board and never fence-like text in a line of
 * prose. A fence is rewritten only if its one non-blank line is the id.
 */
function mapFenceIds(body: string, fn: (id: string) => string): string {
  if (!body.includes(BOARD_FENCE)) return body;
  const lines = body.split('\n');
  let changed = false;
  let i = 0;
  while (i < lines.length) {
    const open = FENCE.exec(lines[i]);
    if (!open) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < lines.length && !FENCE.test(lines[j])) j++;
    if (open[1] === BOARD_FENCE) {
      const at: number[] = [];
      for (let k = i + 1; k < j; k++) if (lines[k].trim() !== '') at.push(k);
      if (at.length === 1) {
        const id = lines[at[0]].trim();
        const next = fn(id);
        if (next !== id) {
          lines[at[0]] = lines[at[0]].replace(id, next);
          changed = true;
        }
      }
    }
    i = j + 1;
  }
  return changed ? lines.join('\n') : body;
}

const MASK = '\u0001';
/** A body with its board ids blanked, so two notes compare by what they say rather than by which board copy they embed. */
const maskFences = (body: string): string => mapFenceIds(body, (id) => (UUID.test(id) ? MASK : id));

/**
 * What importing would do to this device, and nothing else.
 *
 * By id: a note or board the device does not have is added. One it has with
 * the same content is unchanged. One that differs is added as a **copy with a
 * fresh id**, unless the device already holds a note or board with that very
 * content (an earlier import's copy): then it is unchanged, and whatever refers
 * to it is pointed there, so importing the same file again changes nothing.
 * Notes are compared with their board ids masked, boards with their note cards
 * mapped, so a note and a board that refer to each other can be matched.
 *
 * The device's own boards are compared as the same checks would rebuild them
 * (hence `books`, required: without the Bible a device's own cards could not be
 * checked and its backup would find boards to copy).
 *
 * What counts as "the device already holds that content" is narrow: the same
 * id, or for a conflicting id a note or board with the same content **and the
 * same `created`** (an earlier import's copy keeps it), so an unrelated empty
 * note is never taken for the one in the file. Only notes with fresh ids
 * (plain Markdown, `freshIds`) match on content alone.
 *
 * References follow: a board's note cards, and the ```scriptura-board fences
 * in notes that are added or copied. Plain `.md` files (fresh ids every read)
 * match a device note by title and body. Highlights are by passage: new ones
 * are added, and a verse the device already marked keeps the device's colour.
 * A colour name fills only a colour the device has not named.
 */
export function planImport(
  device: { notes: Note[]; boards: Board[]; highlights: Highlight[]; colorLabels: ColorLabels },
  incoming: Incoming,
  books: BookChapters,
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

  /* Notes: where each incoming note ends up. */
  const deviceNotes = new Map(device.notes.map((n) => [n.id.toLowerCase(), n]));
  const noteIndex = new Map<string, { id: string; masked: string; created: number }[]>();
  for (const n of device.notes) {
    const masked = maskFences(cleanText(n.body));
    const key = `${cleanLine(n.title)}\0${masked.length}`;
    const list = noteIndex.get(key);
    const entry = { id: n.id.toLowerCase(), masked, created: n.created };
    if (list) list.push(entry);
    else noteIndex.set(key, [entry]);
  }
  const noteTarget = new Map<string, string>();
  const noteFate = incoming.notes.map((note) => {
    const sameId = deviceNotes.get(note.id);
    const isFresh = incoming.freshIds ? incoming.freshIds.has(note.id) : incoming.source === 'markdown';
    // A new id with real content of its own is simply new: no scan.
    let hit: { id: string } | undefined;
    if (sameId || isFresh) {
      const masked = maskFences(note.body);
      let related: { id: string } | undefined;
      for (const e of noteIndex.get(`${note.title}\0${masked.length}`) ?? []) {
        if (e.masked !== masked) continue;
        if (e.id === note.id) {
          hit = e;
          break;
        }
        if (!related && (isFresh || e.created === note.created)) related = e;
      }
      hit ??= related;
    }
    if (hit) {
      noteTarget.set(note.id, hit.id);
      return 'same' as const;
    }
    if (sameId) {
      noteTarget.set(note.id, fresh());
      return 'copy' as const;
    }
    noteTarget.set(note.id, note.id);
    return 'add' as const;
  });

  /* Boards, with their note cards pointed at where the notes ended up. */
  const bookCtx = makeCtx(books, Date.now(), () => 'x');
  const deviceBoards = new Map(device.boards.map((b) => [b.id.toLowerCase(), b]));
  const boardKey = (b: Board) => `${b.name}\0${b.nodes.length}\0${b.edges.length}`;
  const boardIndex = new Map<string, { id: string; board: Board; created: number }[]>();
  for (const raw of device.boards) {
    const checked = checkBoard(raw, bookCtx, new Set());
    const board = typeof checked === 'string' ? raw : checked;
    const list = boardIndex.get(boardKey(board));
    const entry = { id: raw.id.toLowerCase(), board, created: raw.created };
    if (list) list.push(entry);
    else boardIndex.set(boardKey(board), [entry]);
  }
  const pointed = incoming.boards.map(
    (b): Board => ({
      ...b,
      nodes: b.nodes.map((n) => (n.noteId === undefined ? { ...n } : { ...n, noteId: noteTarget.get(n.noteId) ?? n.noteId })),
      edges: b.edges.map((e) => ({ ...e })),
    })
  );
  const boardTarget = new Map<string, string>();
  const boardFate = pointed.map((board) => {
    const sameId = deviceBoards.get(board.id);
    let hit: { id: string } | undefined;
    if (sameId) {
      let related: { id: string } | undefined;
      for (const e of boardIndex.get(boardKey(board)) ?? []) {
        if (!sameBoard(e.board, board)) continue;
        if (e.id === board.id) {
          hit = e;
          break;
        }
        if (!related && e.created === board.created) related = e;
      }
      hit ??= related;
    }
    if (hit) {
      boardTarget.set(board.id, hit.id);
      return 'same' as const;
    }
    if (sameId) {
      boardTarget.set(board.id, fresh());
      return 'copy' as const;
    }
    boardTarget.set(board.id, board.id);
    return 'add' as const;
  });

  const plan: ImportPlan = {
    notes: { add: [], copies: [], unchanged: 0 },
    boards: { add: [], copies: [], unchanged: 0 },
    highlights: { add: [], kept: 0 },
    colorLabels: { merged: {}, added: 0, kept: 0 },
    skipped: incoming.skipped,
  };

  const pointFence = (id: string): string => {
    const lower = id.toLowerCase();
    return boardTarget.get(lower) ?? (UUID.test(id) ? lower : id);
  };
  incoming.notes.forEach((note, i) => {
    const fate = noteFate[i];
    if (fate === 'same') {
      plan.notes.unchanged++;
      return;
    }
    const out: Note = {
      id: noteTarget.get(note.id)!,
      title: note.title,
      body: mapFenceIds(note.body, pointFence),
      created: note.created,
      updated: note.updated,
    };
    (fate === 'copy' ? plan.notes.copies : plan.notes.add).push(out);
  });

  pointed.forEach((board, i) => {
    const fate = boardFate[i];
    if (fate === 'same') {
      plan.boards.unchanged++;
      return;
    }
    (fate === 'copy' ? plan.boards.copies : plan.boards.add).push({ ...board, id: boardTarget.get(board.id)! });
  });

  const held = new Set(device.highlights.map((h) => highlightId(h)));
  for (const h of incoming.highlights) {
    if (held.has(h.id)) plan.highlights.kept++;
    else plan.highlights.add.push({ ...h });
  }

  const merged: ColorLabels = {};
  for (const color of HIGHLIGHT_COLORS) {
    const have = device.colorLabels[color];
    const theirs = incoming.colorLabels[color];
    if (have !== undefined) merged[color] = have;
    if (theirs === undefined) continue;
    if (have?.trim()) plan.colorLabels.kept++;
    else {
      merged[color] = theirs;
      plan.colorLabels.added++;
    }
  }
  plan.colorLabels.merged = merged;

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
