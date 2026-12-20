/**
 * The backup: a lossless, versioned copy of the reader's own work.
 *
 * The `.md` files in an export are written to be read, not restored: a board
 * is a bullet list, a highlight is nowhere, and a note has lost when it was
 * made. `scriptura.json` beside them holds everything exactly as stored, so
 * importing it on another device rebuilds what was exported. Bodies are raw:
 * a ```scriptura-board fence is kept as the fence, not inlined as Markdown.
 *
 * Only the reader's own content goes in. Device settings (the notes folder,
 * preferences, downloaded translations, the assistant switch) never do.
 *
 * Reading one back is `importing.ts`, which trusts nothing in the file.
 */
import type { Board, BoardEdge, BoardNode } from './canvas';
import type { ColorLabels, Highlight, Note } from './notes';
import { HIGHLIGHT_COLORS } from './notes';

/** Where the backup sits in the export zip: the root, next to `notes/` and `boards/`. */
export const BACKUP_FILE = 'scriptura.json';
export const BACKUP_FORMAT = 'scriptura-backup';
export const BACKUP_VERSION = 1;

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  /** When it was made, ISO 8601. */
  exported: string;
  notes: Note[];
  boards: Board[];
  highlights: Highlight[];
  colorLabels: ColorLabels;
}

const copyNode = (n: BoardNode): BoardNode => {
  const out: BoardNode = { id: n.id, kind: n.kind, x: n.x, y: n.y };
  if (n.book_slug !== undefined) out.book_slug = n.book_slug;
  if (n.chapter !== undefined) out.chapter = n.chapter;
  if (n.verse !== undefined) out.verse = n.verse;
  if (n.endVerse !== undefined) out.endVerse = n.endVerse;
  if (n.translation !== undefined) out.translation = n.translation;
  if (n.noteId !== undefined) out.noteId = n.noteId;
  if (n.text !== undefined) out.text = n.text;
  if (n.title !== undefined) out.title = n.title;
  if (n.w !== undefined) out.w = n.w;
  if (n.h !== undefined) out.h = n.h;
  if (n.color !== undefined) out.color = n.color;
  return out;
};

const copyEdge = (e: BoardEdge): BoardEdge => {
  const out: BoardEdge = { id: e.id, from: e.from, to: e.to };
  if (e.label !== undefined) out.label = e.label;
  return out;
};

/**
 * The reader's work as a backup, built into fresh plain objects: nothing in
 * app state is shared with it, and nothing but the known fields can ride along.
 */
export function toBackup(
  data: { notes: Note[]; boards: Board[]; highlights: Highlight[]; colorLabels: ColorLabels },
  now: Date = new Date()
): Backup {
  const colorLabels: ColorLabels = {};
  for (const color of HIGHLIGHT_COLORS) {
    const label = data.colorLabels[color];
    if (typeof label === 'string') colorLabels[color] = label;
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported: now.toISOString(),
    notes: data.notes.map((n) => ({ id: n.id, title: n.title, body: n.body, created: n.created, updated: n.updated })),
    boards: data.boards.map((b) => ({
      id: b.id,
      name: b.name,
      nodes: b.nodes.map(copyNode),
      edges: b.edges.map(copyEdge),
      created: b.created,
      updated: b.updated,
    })),
    highlights: data.highlights.map((h) => ({
      id: h.id,
      translation: h.translation,
      book_slug: h.book_slug,
      chapter: h.chapter,
      verse: h.verse,
      color: h.color,
      created: h.created,
    })),
    colorLabels,
  };
}
