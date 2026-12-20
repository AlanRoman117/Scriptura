/**
 * Notes and highlights — the user's own work.
 *
 * This is the data the product exists to protect, so every operation here is
 * written to survive the browser being unhelpful: a store that fails to read
 * must not take the others with it, and a write that fails must say so once
 * rather than silently or endlessly.
 */
import {
  HIGHLIGHTS,
  NOTES,
  SETTINGS,
  del,
  get,
  put,
  readSafely,
  writeSafely,
} from './db';
import { groupMarkNews, planGroupMark, type GroupMarks } from './selection';

export interface Note {
  id: string;
  title: string;
  body: string;
  created: number;
  updated: number;
}

/**
 * Five colours, and therefore five collections.
 *
 * A colour is not just a shade on the page: each one is a running list of the
 * verses marked with it, so highlighting in yellow for one study subject and
 * red for another gives two collections to walk rather than two colours to go
 * hunting for. The colours are the storage; `MarksPanel` is the reading of it.
 */
export const HIGHLIGHT_COLORS = ['amber', 'rose', 'sky', 'mint', 'violet'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

/**
 * A shape per collection, for readers who cannot tell the colours apart.
 *
 * Amber, sky and mint are under 3:1 against white as hues, and a reader with
 * a colour-vision deficiency may not separate rose from amber at all, so a
 * collection is never told by colour alone (1.4.1): Settings → "Show a symbol
 * on every highlight" draws these beside marked verses, on the swatches and in
 * the Marks panel. Distinct shapes rather than letters, so they read the same
 * in every language the text is in.
 */
export const HIGHLIGHT_GLYPHS: Record<HighlightColor, 'circle' | 'triangle' | 'square' | 'diamond' | 'star'> = {
  amber: 'circle',
  rose: 'triangle',
  sky: 'square',
  mint: 'diamond',
  violet: 'star',
};

/**
 * A highlight, anchored to the passage — not to the translation it was made in.
 *
 * `book_slug` is language-independent, so John 3:16 marked while reading
 * `rv1909` is the same mark in `kjv`; storing "Juan" would not be. The
 * translation is kept as provenance but is deliberately **not** part of the
 * key: a study collection that emptied itself when you changed translation
 * would not be a collection. (It was part of the key until colours became
 * collections, which is when that stopped being survivable.)
 */
export interface Highlight {
  id: string;
  translation: string;
  book_slug: string;
  chapter: number;
  verse: number;
  color: HighlightColor;
  created: number;
}

export type HighlightAnchor = Omit<Highlight, 'id' | 'color' | 'created'>;

export const highlightId = (h: Pick<Highlight, 'book_slug' | 'chapter' | 'verse'>) =>
  `${h.book_slug}:${h.chapter}:${h.verse}`;

/**
 * A colour's name, when the reader has given it one.
 *
 * "Amber" is a shade; "Covenant promises" is a subject. The colour stays the
 * visual anchor and the label is what makes the list worth returning to, so it
 * is optional and falls back to the colour name.
 */
export type ColorLabels = Partial<Record<HighlightColor, string>>;

/** The SETTINGS key the colour names are stored under. */
export const COLOR_LABELS = 'colorLabels';

export const loadColorLabels = (): Promise<ColorLabels> =>
  get<ColorLabels>(SETTINGS, COLOR_LABELS)
    .then((v) => v ?? {})
    .catch(() => ({}));

export const saveColorLabels = (labels: ColorLabels): Promise<unknown> =>
  put(SETTINGS, COLOR_LABELS, labels).catch(() => undefined);

/**
 * The label to show for a colour, falling back to the colour's own name —
 * in the interface language when the caller passes the catalog's names, and
 * in English otherwise (the assistant tools, which speak English).
 */
export const colorLabel = (
  color: HighlightColor,
  labels: ColorLabels,
  names?: Partial<Record<HighlightColor, string>>
): string => labels[color]?.trim() || names?.[color] || color.charAt(0).toUpperCase() + color.slice(1);

type Reporter = (store: string, error: unknown) => void;

/* ── Notes ──────────────────────────────────────────────────────────────── */

export const listNotes = (onFailure?: Reporter): Promise<Note[]> =>
  readSafely<Note[]>(NOTES, [], onFailure).then((notes) =>
    [...notes].sort((a, b) => b.updated - a.updated)
  );

export const saveNote = (note: Note, onFirstFailure?: Reporter): Promise<boolean> =>
  writeSafely(NOTES, note.id, note, onFirstFailure);

export const deleteNote = (id: string): Promise<unknown> => del(NOTES, id).catch(() => undefined);

/**
 * A new note. Its title starts empty rather than as the word "Untitled": a
 * stored word stays in the language it was stored in, so every screen shows
 * the placeholder in the interface language instead.
 */
export function newNote(title = ''): Note {
  const now = Date.now();
  return { id: crypto.randomUUID(), title, body: '', created: now, updated: now };
}

/* ── Highlights ─────────────────────────────────────────────────────────── */

export const listHighlights = (onFailure?: Reporter): Promise<Highlight[]> =>
  readSafely<Highlight[]>(HIGHLIGHTS, [], onFailure).then(migrateHighlights);

/**
 * Re-key highlights written under the old `translation:book:chapter:verse` id.
 *
 * Runs on read and rewrites in place, so a reader who marked verses before
 * colours became collections keeps every one of them. Two translations that
 * marked the same passage collapse to the older mark — it is the same verse,
 * and the first time it was noticed is the more useful date.
 */
function migrateHighlights(stored: Highlight[]): Promise<Highlight[]> {
  const stale = stored.filter((h) => h.id !== highlightId(h));
  if (stale.length === 0) return Promise.resolve(stored);

  const merged = new Map<string, Highlight>();
  for (const h of stored) {
    const id = highlightId(h);
    const existing = merged.get(id);
    if (!existing || h.created < existing.created) merged.set(id, { ...h, id });
  }

  const writes = [
    ...stale.map((h) => del(HIGHLIGHTS, h.id).catch(() => undefined)),
    ...[...merged.values()].map((h) => writeSafely(HIGHLIGHTS, h.id, h)),
  ];
  return Promise.all(writes).then(() => [...merged.values()]);
}

export function toggleHighlight(
  anchor: HighlightAnchor,
  color: HighlightColor,
  existing: Highlight[],
  onFirstFailure?: Reporter
): Promise<Highlight[]> {
  const id = highlightId(anchor);
  const current = existing.find((h) => h.id === id);

  // Same colour again clears it; a different colour recolours in place.
  if (current && current.color === color) {
    return deleteHighlight(id).then(() => existing.filter((h) => h.id !== id));
  }

  const next: Highlight = { ...anchor, id, color, created: current?.created ?? Date.now() };
  return writeSafely(HIGHLIGHTS, id, next, onFirstFailure).then((ok) =>
    ok ? [...existing.filter((h) => h.id !== id), next] : existing
  );
}

export const deleteHighlight = (id: string): Promise<unknown> =>
  del(HIGHLIGHTS, id).catch(() => undefined);

/** What a group's colour presses have done and not yet undone (lib/selection.ts). */
export type GroupMarkHistory = GroupMarks<Highlight>;

/**
 * A colour pressed for several verses at once.
 *
 * - The colour just pressed, pressed again with nothing changed in between:
 *   every verse goes back to what it held before that press (`undo`).
 * - Otherwise every verse is put in that collection (`mark`) — unless every
 *   one already is, in which case they are cleared (`clear`).
 *
 * ⚠️ Not `toggleHighlight` per verse. Each toggle clears a verse already in
 * the colour, so a press meant to bring a passage into a collection would
 * take out the verses that were in it.
 *
 * ⚠️ And the second press is an undo, not a clear. Marking moves a verse out
 * of the collection it was in; clearing afterwards left it in none, so the
 * press that was meant to take the colour back took the older mark with it.
 *
 * `history` is what the last call returned for this same selection, or null.
 * `said` is what happened, to be told; null when no write went through.
 */
export function markVerses(
  anchors: HighlightAnchor[],
  color: HighlightColor,
  existing: Highlight[],
  history: GroupMarkHistory | null = null,
  onFirstFailure?: Reporter
): Promise<{
  highlights: Highlight[];
  action: 'mark' | 'clear' | 'undo';
  said: { kind: 'marked' | 'cleared'; count: number } | null;
  history: GroupMarkHistory | null;
}> {
  const ids = anchors.map(highlightId);
  const current = new Map(existing.map((h) => [h.id, h]));
  const now = ids.map((id) => current.get(id));
  const { action, before, steps } = planGroupMark(ids, now, color, history);

  const target: (Highlight | undefined)[] =
    before ??
    (action === 'clear'
      ? ids.map(() => undefined)
      : anchors.map((anchor, i): Highlight => ({ ...anchor, id: ids[i], color, created: now[i]?.created ?? Date.now() })));

  const writes = target.map((wanted, i): Promise<boolean> => {
    if (wanted) return writeSafely(HIGHLIGHTS, wanted.id, wanted, onFirstFailure);
    return now[i] ? deleteHighlight(ids[i]).then(() => true) : Promise.resolve(true);
  });

  return Promise.all(writes).then((written) => {
    // A verse whose write failed keeps what it had.
    const final = target.map((wanted, i) => (written[i] ? wanted : now[i]));
    const held = new Set(ids);
    return {
      highlights: [...existing.filter((h) => !held.has(h.id)), ...final.filter((h): h is Highlight => !!h)],
      action,
      said: groupMarkNews(now, final, color),
      // A press that only half went through is not one to offer to undo.
      history: written.every(Boolean) ? { ids, steps, after: final.map((h) => h?.color) } : null,
    };
  });
}

/* ── Export bookkeeping ─────────────────────────────────────────────────── */

const LAST_EXPORT = 'lastExport';
/** Long enough not to nag, short enough that a loss is not months of work. */
const STALE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

export const markExported = (): Promise<unknown> =>
  put(SETTINGS, LAST_EXPORT, Date.now()).catch(() => undefined);

export async function exportIsStale(hasNotes: boolean): Promise<boolean> {
  if (!hasNotes) return false;
  const last = await get<number>(SETTINGS, LAST_EXPORT).catch(() => undefined);
  return last === undefined || Date.now() - last > STALE_AFTER_MS;
}
