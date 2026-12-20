import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Bible } from '@scriptura/core/types';
import { Layout, type Maximized, type SheetPosition, type Side } from './components/Layout';
import { BiblePane } from './components/BiblePane';
import { NotesPane } from './components/NotesPane';
import { DurabilityBanner, type Persistence } from './components/DurabilityBanner';
import { PreviewNotice } from './components/PreviewNotice';
import { DEFAULT_TRANSLATION, loadTranslation, type LoadStage } from './lib/translation';
import { openingOrder } from './lib/opening';
import { outsideCatalog } from './lib/stored';
import { requestPersistence, storageEstimate } from './lib/db';
import {
  MAX_COMPARE,
  downloadTranslation,
  installedIds,
  loadCatalog,
  storedOutsideCatalog,
  loadPrefs,
  removeTranslation,
  savePrefs,
  storeCurrentRights,
  type CatalogEntry,
} from './lib/library';
import { withCurrentRights } from './lib/rights';
import { LibraryPanel, type DownloadState } from './components/LibraryPanel';
import { ComparePane } from './components/ComparePane';
import { SearchResults } from './components/SearchResults';
import { CanvasView } from './components/CanvasView';
import { SettingsPanel } from './components/SettingsPanel';
import { HelpPanel } from './components/HelpPanel';
import { ProposalPreview } from './components/ProposalPreview';
import {
  configureAgent,
  isEnabled as agentIsEnabled,
  isSupported as agentIsSupported,
  setEnabled as setAgentEnabled,
  type Proposal,
} from './lib/webmcp';
import {
  boardToMarkdown,
  deleteBoard as removeBoard,
  freeSlot,
  listBoards,
  newBoard,
  nodeLabel,
  saveBoard,
  type Board,
  type BoardNode,
} from './lib/canvas';
import {
  exportIsStale,
  deleteHighlight,
  listHighlights,
  listNotes,
  loadColorLabels,
  newNote,
  saveColorLabels,
  saveNote,
  deleteNote as removeNote,
  colorLabel,
  markVerses,
  HIGHLIGHT_COLORS,
  type GroupMarkHistory,
  toggleHighlight,
  type ColorLabels,
  type Highlight,
  type HighlightColor,
  type Note,
} from './lib/notes';
import { MarksPanel } from './components/MarksPanel';
import type { PreparedImport } from './lib/importer';
import { chooseNotesFolder, downloadNotes, mirrorNotes, mirroring } from './lib/export';
import { SearchBar } from './components/SearchBar';
import { runQuery, resolveReference, type MatchOptions } from './lib/search';
import { quotePassage, resolveLink, toWikiLinks } from './lib/references';
import { formatRuns, toRuns } from './lib/selection';
import { boardEmbed } from './lib/markdown';
import { usePrefs } from './lib/prefs';
import type { NoteSurface } from './lib/surface';
import { useIsNarrow, useVisualViewport } from './lib/viewport';
import { announce } from './lib/announce';
import { setPendingFlush } from './lib/pending';
import type { SearchResult } from '@scriptura/core/types';
import { useI18n } from './i18n';
import { primaryLanguage } from './i18n/locales';
import { BibleOffer } from './components/BibleOffer';
import { dismissOffer, loadDismissed, offerFor } from './lib/offer';
import type { Messages } from './i18n/messages/en-US';
import type { BookExample } from './i18n/types';

interface Position {
  bookSlug: string;
  chapter: number;
}

/** Long enough not to write on every keystroke, short enough to lose nothing. */
const AUTOSAVE_MS = 600;
// A board is written whole, 80 KB at 500 cards, and a drag wrote it on every
// move. At this delay a 60-move drag writes 15 times, not 60 (median of 3,
// 4.8 MB down to 1.2 MB). What it saves is disk: the time in `put` falls only
// from 29 to 6ms against about 1600ms of rendering, so it does not make a drag
// measurably smoother. Short, so a crash mid-drag costs little.
const BOARD_SAVE_MS = 150;
/** A search is announced once the typing has paused, not per keystroke. */
const ANNOUNCE_SEARCH_MS = 400;
/** One empty list for "nothing searched", so an empty query is not a new answer each render. */
const NO_HITS: SearchResult[] = [];

/**
 * Say when a panel opens or closes (4.1.3). The chapter is replaced without
 * focus moving, so a screen reader would otherwise hear nothing happen.
 *
 * Keyed on the open state alone, compared with what it was: nothing has
 * opened on the first render, and a change of interface language changes the
 * panel's *name* without opening or closing anything.
 */
function useAnnounceOpen(open: boolean, name: string, words: Messages['app']) {
  const was = useRef(open);
  const latest = useRef({ name, words });
  latest.current = { name, words };
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    const now = latest.current;
    announce(open ? now.words.opened(now.name) : now.words.closed(now.name));
  }, [open]);
}

/** John, as the open translation names and abbreviates it: examples the reader can type and have resolve. */
function johnIn(bible: Bible): BookExample {
  const john = bible.book('john');
  return { john: john?.name ?? 'John', abbr: john?.abbreviation ?? 'Jhn' };
}

export function App() {
  const { t: words, fmt, locale } = useI18n();
  const fmtNow = useRef(fmt);
  fmtNow.current = fmt;
  /**
   * The catalog, for callbacks that are created once and fire later — a save
   * failure, a download's progress. They read the language current when they
   * fire, without being rebuilt whenever it changes.
   */
  const wordsNow = useRef(words);
  wordsNow.current = words;
  const [bible, setBible] = useState<Bible | null>(null);
  const [stage, setStage] = useState<LoadStage>('cache');
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState<Position>({ bookSlug: 'john', chapter: 1 });

  const [notes, setNotes] = useState<Note[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  /**
   * The last thing put into a note — or onto a board — from somewhere else,
   * in words ("Quoted John 1:2"), until the reader's next action. See
   * `confirmInsert`.
   */
  const [inserted, setInserted] = useState<string | null>(null);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  /** The last mark removed from the Marks list, until the next change to any mark. */
  const [undoMark, setUndoMark] = useState<Highlight | null>(null);
  const [colorLabels, setColorLabels] = useState<ColorLabels>({});
  const [marksOpen, setMarksOpen] = useState(false);

  const [translationId, setTranslationId] = useState(DEFAULT_TRANSLATION);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [catalogRead, setCatalogRead] = useState(false);
  const [installed, setInstalled] = useState<string[]>([]);
  /** Rows for stored translations the catalog does not list (lib/stored.ts). */
  const [storedRows, setStoredRows] = useState<CatalogEntry[]>([]);
  const [downloads, setDownloads] = useState<Record<string, DownloadState>>({});
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  /** Languages whose Bible offer was put away on this device. */
  const [offerDismissed, setOfferDismissed] = useState<string[]>(() => loadDismissed());

  const [boards, setBoards] = useState<Board[]>([]);
  const [boardId, setBoardId] = useState<string | null>(null);
  /** What the pane beside the Bible holds: the notes or the canvas. */
  const [side, setSide] = useState<Side>('notes');
  const [maximized, setMaximized] = useState<Maximized>('none');
  const [sheet, setSheet] = useState<SheetPosition>('peek');
  const narrow = useIsNarrow();
  /** Bring the Bible into view: a card's verse was followed, or Help opened. */
  const revealBible = () => {
    if (maximized === 'notes') setMaximized('none');
    if (narrow) setSheet('peek');
  };
  /** Bring the side pane into view, holding `next`. */
  const showSide = (next: Side) => {
    setSide(next);
    if (maximized === 'bible') setMaximized('none');
    // A board needs the room; a note opens at half, as the grip would.
    if (narrow) setSheet(next === 'board' ? 'full' : sheet === 'peek' ? 'half' : sheet);
  };
  /** The board fills the view: the window, or the phone's full sheet. */
  const boardInFront = side === 'board' && (narrow ? sheet === 'full' : maximized === 'notes');

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // Device-scoped display preferences; applied to <html> on every change.
  const [prefs, updatePrefs] = usePrefs();
  // `--vvh` / `--vv-top`: the viewport the reader sees, keyboard excluded.
  useVisualViewport();
  const [agentEnabled, setAgentOn] = useState(() => agentIsEnabled());
  /** One at a time: a second would swap the contents under an open preview. */
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [compareWith, setCompareWith] = useState<string[]>([]);
  const [compareBibles, setCompareBibles] = useState<Record<string, Bible>>({});

  const [persistence, setPersistence] = useState<Persistence>('unknown');
  const [isMirroring, setIsMirroring] = useState(false);
  const [staleExport, setStaleExport] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const [query, setQuery] = useState('');
  const [resultsOpen, setResultsOpen] = useState(false);
  /**
   * Not persisted, deliberately. The toggles are visible whenever the search
   * panel is open; one that quietly survived a reload is how someone ends up
   * asking why search has stopped finding anything.
   */
  const [matching, setMatching] = useState<MatchOptions>({ mode: 'substring' });
  /**
   * The search, computed in the keystroke's own render. A reference jumps;
   * anything else searches. Both run offline against the translation already
   * in memory.
   *
   * ⚠️ Not in an effect. The results were state set from an effect after
   * each key, so every keystroke in the search box committed with a second
   * render still queued behind it — the pattern that lost a character from a
   * note's title (`tests/reader/fast-typing.spec.ts`, "in the search box").
   * Memoised on the query, so a render for anything else does not search
   * again, and `matching` belongs in the key: without it, ticking a box left
   * stale results. Not `useDeferredValue` either: that would leave a
   * transition queued after each key, which is what the spec forbids.
   */
  const searching = !!bible && query.trim().length > 0;
  const reference = useMemo(
    () => (bible && query.trim() ? resolveReference(bible, query) : null),
    [bible, query]
  );
  /** Every match. The dropdown shows a slice; the results view walks them all. */
  const hits = useMemo(
    () => (bible && query.trim() ? runQuery(bible, query, matching) : NO_HITS),
    [bible, query, matching]
  );
  /**
   * The query `hits` answer: the query itself now, or nothing while there is
   * nothing to search. It is still carried separately and written onto the
   * count (`data-query`), so a test can wait for the count that answers the
   * question it just asked, which is what every search test does.
   */
  const hitsQuery = searching ? query : '';
  const [focusVerse, setFocusVerse] = useState<number | null>(null);
  /** Counts jumps to a verse, so the same verse jumped to twice is brought into view twice. */
  const [jumps, setJumps] = useState(0);
  /** The last verse of a range that was jumped to, so the whole of it is pointed out. */
  const [focusThrough, setFocusThrough] = useState<number | null>(null);

  const saveTimer = useRef<number | null>(null);
  /**
   * Edits waiting out the autosave delay, by note. Keyed per note: a single
   * pending edit meant that typing in a second note within the delay
   * cancelled the first note's save, and its last words were never written.
   */
  const pendingSaves = useRef(new Map<string, Note>());
  const notesNow = useRef<Note[]>([]);
  const mirroringNow = useRef(false);
  const surfaceRef = useRef<NoteSurface | null>(null);
  /** Where to leave the cursor after an insertion, applied once React repaints. */
  const caret = useRef<{ at: number; focus: boolean } | null>(null);

  useEffect(() => {
    const pending = caret.current;
    const el = surfaceRef.current;
    // No editor on screen (the preview): the caret waits for one.
    if (!pending || !el?.element()) return;
    caret.current = null;
    // Focus follows a quote from the Bible — you insert, then write. It does
    // not follow an insert from the search panel: that panel stays open on
    // purpose so several results can be added in a row.
    if (pending.focus) el.focus();
    el.setSelectionRange(pending.at, pending.at);
  }, [notes, activeId]);

  useEffect(() => {
    let cancelled = false;

    // The stored choice decides what to open, so it is read first. A stored
    // translation that has since been removed falls back rather than showing
    // an error screen — the app must always have something to read.
    void loadPrefs().then(async (prefs) => {
      if (cancelled) return;
      setCompareWith((prefs.compareWith ?? []).slice(0, MAX_COMPARE));

      const order = openingOrder(prefs.active, await installedIds());
      if (cancelled) return;
      for (const id of order) {
        try {
          const loaded = await loadTranslation(id, (st) => !cancelled && setStage(st));
          if (cancelled) return;
          setBible(loaded);
          setTranslationId(id);
          // Re-read after loading, not only before: on a first run the bundled
          // translation is written to IndexedDB *by* this call, so a listing
          // taken beforehand shows the library nothing — including the copy the
          // reader is at that moment reading from.
          void installedIds().then((ids) => !cancelled && setInstalled(ids));
          void storageEstimate().then((e) => !cancelled && setStorage(e));
          return;
        } catch (e: unknown) {
          if (id === order[order.length - 1] && !cancelled) {
            setError(e instanceof Error ? e.message : String(e));
          }
        }
      }
    });

    void loadCatalog().then((c) => {
      if (cancelled) return;
      setCatalog(c);
      setCatalogRead(true);
    });
    void installedIds().then((ids) => !cancelled && setInstalled(ids));
    void storageEstimate().then((e) => !cancelled && setStorage(e));

    // Each store is read independently: a translation that fails to parse must
    // not take the user's notes with it.
    void listNotes(reportStoreFailure).then((loaded) => {
      if (cancelled) return;
      setNotes(loaded);
      setActiveId(loaded[0]?.id ?? null);
      void exportIsStale(loaded.length > 0).then((s) => !cancelled && setStaleExport(s));
    });
    void listHighlights(reportStoreFailure).then((h) => !cancelled && setHighlights(h));
    void loadColorLabels().then((l) => !cancelled && setColorLabels(l));
    void listBoards(reportStoreFailure).then((b) => {
      if (cancelled) return;
      setBoards(b);
      setBoardId(b[0]?.id ?? null);
    });

    void requestPersistence().then((p) => !cancelled && setPersistence(p));
    void mirroring().then((m) => !cancelled && setIsMirroring(m));

    return () => {
      cancelled = true;
    };
  }, []);

  useAnnounceOpen(marksOpen, words.panels.marks, words.app);
  useAnnounceOpen(libraryOpen, words.panels.translations, words.app);
  useAnnounceOpen(settingsOpen, words.panels.settings, words.app);
  useAnnounceOpen(helpOpen, words.panels.help, words.app);
  useAnnounceOpen(resultsOpen, words.panels.results, words.app);

  // The count under the search box changes silently; say it once the typing
  // pauses. The true total, not the dropdown's slice.
  useEffect(() => {
    if (!hitsQuery) return;
    const t = window.setTimeout(() => {
      const said = wordsNow.current.search;
      announce(hits.length === 0 ? said.announceNone(hitsQuery) : said.announceCount(hits.length, hitsQuery));
    }, ANNOUNCE_SEARCH_MS);
    return () => window.clearTimeout(t);
  }, [hits, hitsQuery]);

  /**
   * A query cleared closes the results view, which has nothing left to show.
   * In the key's own handler, with the query, not in an effect on it.
   */
  const changeQuery = (next: string) => {
    setQuery(next);
    if (!next.trim()) setResultsOpen(false);
  };

  /**
   * Confirm an insertion in words, where it went, until the next action.
   *
   * By the time anyone looks, the control that did it has usually gone — the
   * verse actions close behind a Quote, the board closes behind "Add to note"
   * — and on a phone the note it went into is folded away under the grip. So
   * the confirmation is shown at the destination, or where the destination is
   * reached from while it is out of sight (the grip; a bar when the Bible is
   * maximized), and it is announced (4.1.3): a checkmark's alt text is only
   * read if someone happens to move onto it, which nobody does to something
   * that appeared on its own.
   *
   * Nothing clears it on a timer (2.2.3). The next insertion replaces it; an
   * edit, another note, a new chapter or bringing the notes into view clears
   * it. Those are cleared where they happen — never from an effect on the
   * active note, which would also fire for the quote that creates one and
   * wipe its confirmation in the same breath.
   */
  const confirmInsert = useCallback((shown: string, said: string = shown) => {
    setInserted(shown);
    // `force`: quoting the same verse twice is two actions, and both are news.
    announce(said, { force: true });
  }, []);
  const clearInserted = useCallback(() => setInserted(null), []);

  // A new chapter is a new action; the last confirmation has done its job.
  // While rendering, and only when the chapter has changed: from an effect,
  // clearing what is already clear still leaves an update in React's queue,
  // which comes due behind the next keystroke (tests/reader/fast-typing.spec.ts).
  const place = `${position.bookSlug}/${position.chapter}`;
  const [placeWas, setPlaceWas] = useState(place);
  if (placeWas !== place) {
    setPlaceWas(place);
    setInserted(null);
  }

  /**
   * Insert at the cursor, or append when the surface is not focused.
   *
   * Always leaves a blank line after the passage and parks the cursor on it:
   * quoting is nearly always followed by writing about what was quoted, and
   * spacing it out by hand afterwards is a chore the app can just not create.
   */
  const insertIntoNote = useCallback(
    (text: string, done: string, { focus = false }: { focus?: boolean } = {}) => {
      // One blank line after, however the caller punctuated its own text.
      const block = `${text.replace(/\n+$/, '')}\n\n`;

      if (!activeId) {
        const note = { ...newNote(), body: block };
        setNotes((c) => [note, ...c]);
        setActiveId(note.id);
        caret.current = { at: block.length, focus };
        // Reported like every other write. It used to save silently, so the
        // one quote that started a note left its status line blank.
        setSaving('saving');
        void saveNote(note).then((ok) => setSaving(ok ? 'saved' : 'failed'));
        confirmInsert(done, wordsNow.current.insert.inNewNote(done));
        return;
      }
      const current = notes.find((n) => n.id === activeId);
      if (!current) return;
      const el = surfaceRef.current;
      const at = el?.isFocused() ? el.selectionStart : current.body.length;
      const before = current.body.slice(0, at);
      const after = current.body.slice(at);
      const spacer = before && !before.endsWith('\n') ? '\n\n' : '';
      caret.current = { at: at + spacer.length + block.length, focus };
      changeNote(activeId, { body: `${before}${spacer}${block}${after}` });
      const title = current.title.trim();
      const said = wordsNow.current.insert;
      confirmInsert(done, title ? said.inNote(done, title) : said.inUntitledNote(done));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeId, notes, confirmInsert]
  );

  /**
   * The open chapter's verses in order, and the selected ones as runs of
   * adjacent verses: what a group is cited as, and one link or card per run.
   */
  const runsOf = useCallback(
    (verses: number[]) => {
      const chapter = bible?.book(position.bookSlug)?.chapters.find((c) => c.number === position.chapter);
      return toRuns(verses, chapter?.verses.map((v) => v.number) ?? verses);
    },
    [bible, position]
  );

  /** Quote the selected verses as one block under one citation (lib/references.ts). */
  const quoteVerses = useCallback(
    (verses: number[]) => {
      if (!bible) return;
      const b = bible.book(position.bookSlug);
      const ch = b?.chapters.find((c) => c.number === position.chapter);
      const picked = ch?.verses.filter((x) => verses.includes(x.number)) ?? [];
      if (!b || !ch || picked.length === 0) return;
      insertIntoNote(
        quotePassage(bible, b, position.chapter, picked),
        wordsNow.current.insert.quoted(`${b.name} ${position.chapter}:${formatRuns(runsOf(verses))}`),
        { focus: true }
      );
    },
    [bible, position, insertIntoNote, runsOf]
  );

  const linkVerses = useCallback(
    (verses: number[]) => {
      const name = bible?.book(position.bookSlug)?.name ?? position.bookSlug;
      const runs = runsOf(verses);
      insertIntoNote(
        toWikiLinks(
          {
            book_slug: position.bookSlug,
            chapter: position.chapter,
            // Which version, not only which passage: the same verse linked from
            // two translations is otherwise the same string twice.
            translation: translationId,
          },
          runs
        ),
        wordsNow.current.insert.linked(`${name} ${position.chapter}:${formatRuns(runs)}`),
        { focus: true }
      );
    },
    [bible, position, translationId, insertIntoNote, runsOf]
  );

  // Only for the library: each row outside the catalog costs reading that Bible.
  useEffect(() => {
    if (!libraryOpen || !catalogRead) return;
    let cancelled = false;
    void storedOutsideCatalog(catalog, installed).then((rows) => !cancelled && setStoredRows(rows));
    return () => {
      cancelled = true;
    };
  }, [libraryOpen, catalogRead, catalog, installed]);

  // For the library alone. Help keeps the catalog, its table being of what is
  // offered. Filtered here so a row goes as soon as its copy does, rather than
  // standing for a moment with a Download button for something not downloadable.
  const libraryRows = useMemo(() => {
    const outside = outsideCatalog(catalog, installed);
    return [...catalog, ...storedRows.filter((row) => outside.includes(row.id))];
  }, [catalog, installed, storedRows]);

  // Compared translations are read from IndexedDB — they are only offerable
  // once installed — so this never touches the network.
  useEffect(() => {
    let cancelled = false;
    for (const id of compareWith) {
      if (compareBibles[id]) continue;
      void loadTranslation(id)
        .then((loaded) => !cancelled && setCompareBibles((c) => ({ ...c, [id]: loaded })))
        .catch(() => {
          // A translation that will not load is dropped from the comparison
          // rather than leaving a column that never arrives.
          if (!cancelled) setCompareWith((current) => current.filter((x) => x !== id));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [compareWith, compareBibles]);

  // A stored Bible keeps the licence words of the day it was downloaded, so
  // whatever is open is checked against the catalogue as each of them arrives
  // (lib/rights.ts). Unchanged, nothing here sets a state.
  useEffect(() => {
    if (catalog.length === 0) return;
    const current = (b: Bible): Bible => {
      const meta = withCurrentRights(b.meta, catalog.find((t) => t.id === b.meta.id));
      if (meta === b.meta) return b;
      void storeCurrentRights(b.meta.id, meta);
      return { ...b, meta };
    };
    if (bible) {
      const next = current(bible);
      if (next !== bible) setBible(next);
    }
    const open = Object.values(compareBibles);
    const updated = open.map(current);
    if (updated.some((b, i) => b !== open[i])) {
      setCompareBibles(Object.fromEntries(updated.map((b) => [b.meta.id, b])));
    }
  }, [catalog, bible, compareBibles]);

  const goTo = useCallback((bookSlug: string, chapter: number, verse?: number, endVerse?: number) => {
    setPosition({ bookSlug, chapter });
    setFocusVerse(verse ?? null);
    setFocusThrough(endVerse ?? null);
    setJumps((n) => n + 1);
  }, []);

  const reportStoreFailure = (store: string, err: unknown) => {
    // Reported, not thrown: rendering what survived beats rendering nothing.
    console.warn(`Could not read "${store}" — continuing without it:`, err);
  };

  // The title says where you are (2.4.2, 2.4.8): passage and translation while
  // reading, the panel's name while one covers the text, the board in canvas.
  useEffect(() => {
    const where = boardInFront
      ? words.app.boardTitle(boards.find((b) => b.id === boardId)?.name || words.common.untitledBoard)
      : marksOpen
        ? words.panels.marks
        : libraryOpen
          ? words.panels.translations
          : settingsOpen
            ? words.panels.settings
            : helpOpen
              ? words.panels.help
              : resultsOpen
                ? words.panels.results
                : bible
                  ? words.app.passageTitle(
                      (bible.book(position.bookSlug) ?? bible.books[0]).name,
                      position.chapter,
                      bible.meta.id.toUpperCase()
                    )
                  : null;
    document.title = where ? words.app.title(where) : words.app.name;
  }, [words, boardInFront, boards, boardId, marksOpen, libraryOpen, settingsOpen, helpOpen, resultsOpen, bible, position]);

  notesNow.current = notes;
  mirroringNow.current = isMirroring;

  /** Write every pending edit now. The autosave timer calls it; so does anything about to end the page. */
  const flushSaves = useCallback(async () => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const batch = [...pendingSaves.current.values()];
    pendingSaves.current.clear();
    if (batch.length === 0) return;
    const results = await Promise.all(
      batch.map((note) =>
        saveNote(note, (_store, err) => {
          // Warned once per store by writeSafely — a quota failure repeats on
          // every keystroke, and a toast per keystroke trains people to
          // dismiss the one message that matters.
          console.error('Saving notes failed:', err);
        })
      )
    );
    const ok = results.every(Boolean);
    setSaving(ok ? 'saved' : 'failed');
    // The whole list, not the batch: names depend on it (lib/export.ts), and
    // mirrorNotes writes only what differs from what it last put in the folder.
    if (ok && mirroringNow.current) void mirrorNotes(notesNow.current, wordsNow.current.cards);
  }, []);

  /** Boards a drag or a held key has changed and the store has not caught up with. */
  const pendingBoards = useRef(new Map<string, Board>());
  const boardTimer = useRef<number | null>(null);

  const writeBoard = useCallback(
    (board: Board) =>
      saveBoard(board, (_store, err) => {
        console.error('Saving the board failed:', err);
        // The notes footer says this for notes; boards had no voice at all.
        announce(wordsNow.current.app.boardSaveFailed, { assertive: true });
      }),
    []
  );

  /** Write every board still held back, now. The timer calls it; so does whatever ends a gesture or the page. */
  const flushBoardSaves = useCallback(async () => {
    if (boardTimer.current !== null) {
      window.clearTimeout(boardTimer.current);
      boardTimer.current = null;
    }
    const batch = [...pendingBoards.current.values()];
    pendingBoards.current.clear();
    await Promise.all(batch.map(writeBoard));
  }, [writeBoard]);

  // The update notice flushes before it reloads; a phone putting the tab in
  // the background, where the system may discard it, flushes too.
  useEffect(() => {
    const flushAll = async () => {
      await Promise.all([flushSaves(), flushBoardSaves()]);
    };
    setPendingFlush(flushAll);
    const onHidden = () => {
      if (document.visibilityState === 'hidden') void flushAll();
    };
    // Not every way out of a page turns it hidden first (Safari, navigating
    // away), and a board is held back for a moment mid-drag.
    const onPageHide = () => void flushBoardSaves();
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      setPendingFlush(null);
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [flushSaves, flushBoardSaves]);

  // Another board or the notes tab: the gesture is over as far as the reader
  // can tell, even if no pointer or key said so. In an effect so that every
  // way of changing either counts; it sets no state.
  useEffect(() => {
    void flushBoardSaves();
  }, [boardId, side, flushBoardSaves]);

  const changeNote = useCallback(
    (id: string, patch: Partial<Pick<Note, 'title' | 'body'>>) => {
      setSaving('saving');
      setNotes((current) => {
        const next = current.map((n) =>
          n.id === id ? { ...n, ...patch, updated: Date.now() } : n
        );
        const edited = next.find((n) => n.id === id);
        if (edited) pendingSaves.current.set(id, edited);

        if (saveTimer.current) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => void flushSaves(), AUTOSAVE_MS);

        return next;
      });
    },
    [flushSaves]
  );

  const createNote = useCallback(() => {
    setInserted(null);
    const note = newNote();
    setNotes((c) => [note, ...c]);
    setActiveId(note.id);
    // Creating a note is a write like any other, so it reports like one. It
    // used to save silently, which meant the very first thing a user does gave
    // no signal that anything had been stored.
    setSaving('saving');
    void saveNote(note).then((ok) => setSaving(ok ? 'saved' : 'failed'));
  }, []);

  const deleteNote = useCallback(
    (id: string) => {
      setInserted(null);
      void removeNote(id);
      setNotes((current) => {
        const next = current.filter((n) => n.id !== id);
        setActiveId(next[0]?.id ?? null);
        return next;
      });
    },
    []
  );

  /**
   * What the agent tools may see.
   *
   * Held in a ref and re-pointed on every render, so tools registered once
   * still answer from current state rather than the closure they were built
   * with. `propose` refuses a second proposal while one is open — the preview
   * would otherwise swap contents under someone mid-review.
   */
  const agentState = useRef({ bible, notes, highlights, colorLabels, boards, translationId, installed });
  agentState.current = { bible, notes, highlights, colorLabels, boards, translationId, installed };

  /**
   * Whether a proposal is already open — held in a ref, not read from state.
   *
   * State is only current after a render, so two tool calls in the same tick
   * both saw "nothing pending" and the second replaced the first: the reader
   * would have been looking at one draft and confirming another. The guard has
   * to be true the instant it is set, which is what a ref is for.
   */
  const pendingProposal = useRef<Proposal | null>(null);

  const clearProposal = useCallback(() => {
    pendingProposal.current = null;
    setProposal(null);
  }, []);

  useEffect(() => {
    configureAgent({
      bible: () => agentState.current.bible,
      translationId: () => agentState.current.translationId,
      installed: () => agentState.current.installed,
      notes: () => agentState.current.notes,
      highlights: () => agentState.current.highlights,
      labels: () => agentState.current.colorLabels,
      boards: () => agentState.current.boards,
      propose: (next) => {
        if (pendingProposal.current) return false;
        pendingProposal.current = next;
        setProposal(next);
        return true;
      },
    });
  }, []);

  /**
   * Apply what the reader accepted — never what was proposed.
   *
   * The argument comes back from the preview, so an edited title or a verse
   * they unticked is what lands. Re-reading the staged proposal here would
   * quietly discard their review.
   */
  const acceptProposal = useCallback(
    (accepted: Proposal) => {
      clearProposal();
      if (accepted.kind === 'note') {
        setInserted(null);
        const note = { ...newNote(accepted.title), body: accepted.body };
        setNotes((c) => [note, ...c]);
        setActiveId(note.id);
        setSaving('saving');
        void saveNote(note).then((ok) => setSaving(ok ? 'saved' : 'failed'));
        return;
      }
      // Sequential rather than concurrent: each toggle derives from the list
      // before it, and firing them in parallel would have them overwrite.
      void accepted.refs
        .reduce(
          (chain, ref) =>
            chain.then((current) =>
              toggleHighlight(
                { translation: agentState.current.translationId, ...ref },
                accepted.color,
                current
              )
            ),
          Promise.resolve(agentState.current.highlights)
        )
        .then(setHighlights);
    },
    [clearProposal]
  );

  /**
   * A change to a board. The screen always follows at once; `continuous` says
   * more of the same is coming, so the store can wait for it.
   */
  const changeBoard = useCallback(
    (board: Board, continuous = false) => {
      setBoards((current) => current.map((b) => (b.id === board.id ? board : b)));
      if (continuous) {
        pendingBoards.current.set(board.id, board);
        // Started once and not pushed back by the next move: a debounce would
        // write nothing at all for as long as the pointer kept moving.
        boardTimer.current ??= window.setTimeout(() => void flushBoardSaves(), BOARD_SAVE_MS);
        return;
      }
      // This board is newer than anything held back for it. Written later, the
      // held one would put the old board over it.
      pendingBoards.current.delete(board.id);
      void writeBoard(board);
    },
    [flushBoardSaves, writeBoard]
  );

  const createBoard = useCallback(() => {
    const board = newBoard();
    setBoards((c) => [board, ...c]);
    setBoardId(board.id);
    void saveBoard(board);
  }, []);

  const deleteBoard = useCallback((id: string) => {
    // Or the timer would write it back after it was deleted.
    pendingBoards.current.delete(id);
    void removeBoard(id);
    setBoards((current) => {
      const next = current.filter((b) => b.id !== id);
      setBoardId(next[0]?.id ?? null);
      return next;
    });
  }, []);

  /**
   * Put a verse on a board without leaving the text.
   *
   * Creates the first board rather than refusing: "add to canvas" should not
   * answer "make a canvas first" the one time someone tries it.
   */
  /**
   * Put verses on the open board, or on a new one when none is open: one card
   * for each run of adjacent verses, so a passage is one card and not twenty.
   * From the verse actions, and from a search hit anywhere in the Bible.
   *
   * ⚠️ Every card is built against one board, in one go. `boards` is read from
   * this render, so a call per run would start each from the same board and
   * the last would overwrite the others.
   */
  const addVersesToBoard = useCallback(
    (bookSlug: string, chapter: number, runs: [number, number][]) => {
      const target = boards.find((b) => b.id === boardId) ?? newBoard(wordsNow.current.insert.studyBoard);
      let nodes = target.nodes;
      for (const [first, last] of runs) {
        const held = (n: BoardNode) =>
          n.kind === 'verse' &&
          n.book_slug === bookSlug &&
          n.chapter === chapter &&
          n.verse === first &&
          (n.endVerse ?? n.verse) === last;
        if (nodes.some(held)) continue;
        nodes = [
          ...nodes,
          {
            id: crypto.randomUUID(),
            kind: 'verse',
            book_slug: bookSlug,
            chapter,
            verse: first,
            endVerse: last === first ? undefined : last,
            translation: translationId,
            ...freeSlot(nodes),
          },
        ];
      }
      const already = nodes === target.nodes;
      const next = already ? target : { ...target, nodes, updated: Date.now() };

      setBoards((current) =>
        current.some((b) => b.id === next.id)
          ? current.map((b) => (b.id === next.id ? next : b))
          : [next, ...current]
      );
      setBoardId(next.id);
      pendingBoards.current.delete(next.id);
      void saveBoard(next);

      // The board is out of sight, so this is the only sign anything happened.
      const what = `${bible?.book(bookSlug)?.name ?? bookSlug} ${chapter}:${formatRuns(runs)}`;
      const said = wordsNow.current;
      const where = next.name || said.common.untitledBoard;
      confirmInsert(already ? said.insert.alreadyOnBoard(what, where) : said.insert.addedToBoard(what, where));
    },
    [bible, boards, boardId, translationId, confirmInsert]
  );
  /** One verse, from a search hit. */
  const addVerseToBoard = useCallback(
    (bookSlug: string, chapter: number, verse: number) => addVersesToBoard(bookSlug, chapter, [[verse, verse]]),
    [addVersesToBoard]
  );
  const sendToCanvas = useCallback(
    (verses: number[]) => addVersesToBoard(position.bookSlug, position.chapter, runsOf(verses)),
    [addVersesToBoard, position, runsOf]
  );

  /** A card in one line, for the export. */
  const describeCard = useCallback(
    (node: BoardNode): string => nodeLabel(node, { bible, notes }, words.cards),
    [bible, notes, words]
  );

  /**
   * An embedded board, written out as Markdown for the export.
   *
   * In the app the fence draws the board; a `.md` opened anywhere else would
   * otherwise show a code block containing a UUID, which is worse than useless.
   */
  const renderEmbeddedBoard = useCallback(
    (id: string): string | null => {
      const board = boards.find((b) => b.id === id);
      return board ? boardToMarkdown(board, describeCard, words.cards) : null;
    },
    [boards, describeCard]
  );

  const doExport = useCallback(() => {
    void downloadNotes(
      notes,
      boards,
      describeCard,
      renderEmbeddedBoard,
      words.cards,
      highlights,
      colorLabels
    ).then(() => setStaleExport(false));
  }, [notes, boards, highlights, colorLabels, describeCard, renderEmbeddedBoard, words]);

  /**
   * An import has been stored: show what it wrote.
   *
   * ⚠️ **Merged into what is on screen, by id, never replaced from a fresh
   * read of the stores.** Import only adds, and the page holds edits the stores
   * do not yet (a title typed a moment ago); a replacement would put the old
   * text back on screen, and the next keystroke would save it over the new.
   * It is also built from the plan's own records, so a failed re-read can
   * never blank the lists. What the device already names a colour stays.
   * Order is the loaders' (newest first).
   */
  const showImported = useCallback((plan: PreparedImport) => {
    const added = [...plan.notes.add, ...plan.notes.copies];
    const knownNotes = new Set(notesNow.current.map((n) => n.id));
    const fresh = added.filter((n) => !knownNotes.has(n.id));
    setNotes((cur) => {
      const ids = new Set(cur.map((n) => n.id));
      return [...cur, ...fresh.filter((n) => !ids.has(n.id))].sort((a, b) => b.updated - a.updated);
    });
    setBoards((cur) => {
      const ids = new Set(cur.map((b) => b.id));
      return [...cur, ...[...plan.boards.add, ...plan.boards.copies].filter((b) => !ids.has(b.id))].sort(
        (a, b) => b.updated - a.updated
      );
    });
    setHighlights((cur) => {
      const ids = new Set(cur.map((h) => h.id));
      return [...cur, ...plan.highlights.add.filter((h) => !ids.has(h.id))];
    });
    if (Object.keys(plan.fill).length > 0) {
      // The plan's own rule: a colour with no name, or a blank one, is unnamed.
      setColorLabels((cur) => {
        const next = { ...cur };
        for (const color of HIGHLIGHT_COLORS) {
          if (plan.fill[color] !== undefined && !cur[color]?.trim()) next[color] = plan.fill[color];
        }
        return next;
      });
    }
    if (mirroringNow.current && fresh.length > 0) {
      void mirrorNotes([...notesNow.current, ...fresh], wordsNow.current.cards);
    }
  }, []);

  const doChooseFolder = useCallback(() => {
    void chooseNotesFolder().then((ok) => {
      if (!ok) return;
      setIsMirroring(true);
      void mirrorNotes(notes, wordsNow.current.cards);
    });
  }, [notes]);

  /**
   * What the colour presses on the selected group have done, so the same
   * press again puts each verse back (lib/notes.ts). `group` is which
   * selection that was: clear it and select the same verses another day, and
   * a press there is a fresh one, not the undoing of an old one.
   */
  const groupMarks = useRef<{ group: number; history: GroupMarkHistory | null } | null>(null);

  const highlight = useCallback(
    (verses: number[], color: HighlightColor, group = 0) => {
      if (!bible) return;
      setUndoMark(null);
      const anchors = verses.map((verse) => ({
        // Kept as provenance. The mark itself is keyed on the passage, so a
        // colour's collection survives a change of translation.
        translation: bible.meta.id,
        book_slug: position.bookSlug,
        chapter: position.chapter,
        verse,
      }));
      if (anchors.length === 1) {
        void toggleHighlight(anchors[0], color, highlights).then(setHighlights);
        return;
      }
      // A group: all marked, or — when all already were — all cleared; and
      // the colour just pressed, pressed again, puts each verse back as it
      // was. Said in words, since the verses stay selected and show it only
      // by their tint; said every time, since the same words answer a new
      // press on another group of the same size.
      const before = groupMarks.current?.group === group ? groupMarks.current.history : null;
      void markVerses(anchors, color, highlights, before).then(({ highlights: next, said, history }) => {
        groupMarks.current = { group, history };
        setHighlights(next);
        if (!said) return;
        const words = wordsNow.current;
        const collection = colorLabel(color, agentState.current.colorLabels, words.colours);
        announce(
          (said.kind === 'marked' ? words.verseActions.marked : words.verseActions.unmarked)(
            said.count,
            collection,
            words.colourWords[color]
          ),
          { force: true }
        );
      });
    },
    [bible, position, highlights]
  );

  const refreshLocal = useCallback(() => {
    void installedIds().then(setInstalled);
    void storageEstimate().then(setStorage);
  }, []);

  /** Read a translation that is already on the device. */
  const readTranslation = useCallback(
    (id: string) => {
      setStage('cache');
      void loadTranslation(id)
        .then((loaded) => {
          setBible(loaded);
          setTranslationId(id);
          setLibraryOpen(false);
          announce(wordsNow.current.reader.readingAnnounce(loaded.meta.name));
          // Reading it and comparing against it are the same column, so drop
          // the duplicate rather than showing the text twice.
          setCompareWith((current) => {
            const next = current.filter((x) => x !== id);
            void savePrefs({ active: id, compareWith: next });
            return next;
          });
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    },
    []
  );

  /** The last quarter announced per download, so progress is said four times, not four hundred. */
  const announcedQuarter = useRef<Record<string, number>>({});

  const download = useCallback(
    /** `then: 'read'` opens the translation once it is installed — the offer's "Download and read". */
    (id: string, then?: 'read') => {
      const entry = catalog.find((t) => t.id === id);
      const approx = entry?.approxBytes;
      const name = entry?.name ?? id.toUpperCase();
      announcedQuarter.current[id] = 0;
      setDownloads((d) => ({ ...d, [id]: { received: 0, total: approx ?? 0 } }));

      void downloadTranslation(
        id,
        (received, total) => {
          setDownloads((d) => ({ ...d, [id]: { received, total } }));
          const quarter = total > 0 ? Math.floor(Math.min(received / total, 0.99) * 4) : 0;
          if (quarter > (announcedQuarter.current[id] ?? 0)) {
            announcedQuarter.current[id] = quarter;
            announce(wordsNow.current.library.progress(name, fmtNow.current.percent(quarter * 25)));
          }
        },
        approx
      )
        .then(() => {
          setDownloads(({ [id]: _done, ...rest }) => rest);
          announce(wordsNow.current.library.downloaded(name));
          refreshLocal();
          if (then === 'read') readTranslation(id);
        })
        .catch((e: unknown) => {
          // Kept on the row rather than thrown: one failed download must not
          // take down a library the rest of which is perfectly usable, and
          // "you are offline" is the likeliest cause.
          // The reader gets a sentence in their language; the detail (a
          // status code, a parse error) goes to the console.
          console.warn(`Could not download "${id}":`, e);
          const error = navigator.onLine ? wordsNow.current.library.failedOnline : wordsNow.current.library.offline;
          setDownloads((d) => ({ ...d, [id]: { received: 0, total: 0, error } }));
          announce(wordsNow.current.library.failed(name, error), { assertive: true });
        });
    },
    [catalog, refreshLocal, readTranslation]
  );

  const removeFromDevice = useCallback(
    (id: string) => {
      void removeTranslation(id).then((removed) => {
        if (!removed) return;
        setCompareBibles(({ [id]: _gone, ...rest }) => rest);
        setCompareWith((current) => {
          const next = current.filter((x) => x !== id);
          void savePrefs({ active: translationId, compareWith: next });
          return next;
        });
        refreshLocal();
      });
    },
    [translationId, refreshLocal]
  );

  const toggleCompare = useCallback(
    (id: string) => {
      setCompareWith((current) => {
        const next = current.includes(id)
          ? current.filter((x) => x !== id)
          : [...current, id].slice(-MAX_COMPARE);
        void savePrefs({ active: translationId, compareWith: next });
        return next;
      });
      setLibraryOpen(false);
    },
    [translationId]
  );

  const labelColor = useCallback((color: HighlightColor, label: string) => {
    setColorLabels((current) => {
      const next = { ...current, [color]: label };
      void saveColorLabels(next);
      return next;
    });
  }, []);

  const unmark = useCallback(
    (id: string) => {
      const removed = highlights.find((h) => h.id === id) ?? null;
      void deleteHighlight(id);
      setHighlights((current) => current.filter((h) => h.id !== id));
      // Reversible, not timed: the offer stands until the next change (2.2.3, 3.3.6).
      setUndoMark(removed);
      if (removed) announce(wordsNow.current.marks.removed);
    },
    [highlights]
  );

  const undoUnmark = useCallback(() => {
    if (!undoMark) return;
    const { id: _id, color, created: _created, ...anchor } = undoMark;
    void toggleHighlight(anchor, color, highlights).then((next) => {
      setHighlights(next);
      setUndoMark(null);
      announce(wordsNow.current.marks.restored);
    });
  }, [undoMark, highlights]);

  /** The active translation first, then each comparison that has loaded. */
  const comparing = bible
    ? [bible, ...compareWith.map((id) => compareBibles[id]).filter((b): b is Bible => !!b)]
    : [];

  /**
   * How a `[[…]]` link reads, for the follow button in the notes pane.
   *
   * Resolved against whatever is open, since the slug is language-independent —
   * and it says plainly when a link's own translation is not on this device
   * rather than offering navigation that would quietly land somewhere else.
   */
  const describeLink = (inner: string): string | null => {
    if (!bible) return null;
    const link = resolveLink(bible, inner);
    if (!link) return null;

    const span =
      link.verse === undefined
        ? ''
        : link.endVerse !== undefined && link.endVerse !== link.verse
          ? `:${link.verse}-${link.endVerse}`
          : `:${link.verse}`;
    const where = `${link.book.name} ${link.chapter}${span}`;
    if (!link.translation) return where;

    const id = link.translation.toUpperCase();
    return installed.includes(link.translation)
      ? words.notes.linkIn(where, id)
      : words.notes.linkMissing(where, id);
  };

  const followLink = (inner: string) => {
    if (!bible) return;
    const link = resolveLink(bible, inner);
    if (!link) return;
    // Switching is what makes a qualified link worth writing: a note quoting
    // KJV and VBL of one verse should take you back to the version it quoted.
    if (
      link.translation &&
      link.translation !== translationId &&
      installed.includes(link.translation)
    ) {
      readTranslation(link.translation);
    }
    goTo(link.book_slug, link.chapter, link.verse, link.endVerse);
  };

  /** Quote a search hit, from the translation the search ran against. */
  const insertSearchResult = (r: SearchResult) => {
    if (!bible) return;
    const b = bible.book(r.book_slug);
    const v = b?.chapters.find((c) => c.number === r.chapter)?.verses.find((x) => x.number === r.verse);
    if (b && v) insertIntoNote(quotePassage(bible, b, r.chapter, [v]), words.insert.quoted(r.ref));
  };

  /** Quote one column of a comparison, in that column's own words. */
  const quoteFrom = (id: string, verse: number) => {
    const from = comparing.find((b) => b.meta.id === id);
    const book = from?.book(position.bookSlug);
    const v = book?.chapters
      .find((c) => c.number === position.chapter)
      ?.verses.find((x) => x.number === verse);
    if (!from || !book || !v) return;
    // Which column, in the words: the point of quoting from a comparison.
    insertIntoNote(
      quotePassage(from, book, position.chapter, [v]),
      words.insert.quotedFrom(`${book.name} ${position.chapter}:${verse}`, id.toUpperCase()),
      { focus: true }
    );
  };

  if (error) {
    return (
      <div className="boot boot--error" role="alert">
        <p>{words.app.bootFailed}</p>
        {/* The technical detail, as the browser reported it: English (3.1.2). */}
        <p>
          <code lang="en">{error}</code>
        </p>
      </div>
    );
  }

  if (!bible) {
    return (
      <div className="boot" role="status" aria-live="polite">
        <p>{stage === 'download' ? words.app.downloading : words.app.opening}</p>
      </div>
    );
  }

  const book = bible.book(position.bookSlug) ?? bible.books[0];

  const staged = proposal && bible && (
    <ProposalPreview
      bible={bible}
      proposal={proposal}
      labels={colorLabels}
      onAccept={acceptProposal}
      onDiscard={clearProposal}
    />
  );

  // The canvas lives beside the Bible, as the notes do, in the same pane:
  // a reader building a diagram swaps to the note and back without leaving it.
  const boardView = (
    <CanvasView
      narrow={narrow}
      recede={prefs.recedeMenus}
      bible={bible}
      notes={notes}
      labels={colorLabels}
      boards={boards}
      activeId={boardId}
      inserted={inserted}
      onSelect={setBoardId}
      onCreate={createBoard}
      onDelete={deleteBoard}
      onChange={(next, continuous) => {
        // The reader's own edit: the confirmation has done its job.
        setInserted(null);
        changeBoard(next, continuous);
      }}
      onSettle={flushBoardSaves}
      onHelp={() => {
        setMarksOpen(false);
        setLibraryOpen(false);
        setSettingsOpen(false);
        setResultsOpen(false);
        setHelpOpen(true);
        revealBible();
      }}
      onGo={(bookSlug, chapter, verse, endVerse) => {
        goTo(bookSlug, chapter, verse, endVerse);
        revealBible();
      }}
      onAddToNote={(id) => {
        const name = boards.find((b) => b.id === id)?.name || words.common.untitledBoard;
        insertIntoNote(boardEmbed(id), words.insert.addedBoard(name));
        showSide('notes');
      }}
    />
  );

  const storageNotice = !bannerDismissed && (
    <DurabilityBanner
      persistence={persistence}
      mirroring={isMirroring}
      exportStale={staleExport}
      onChooseFolder={doChooseFolder}
      onExport={doExport}
      onDismiss={() => setBannerDismissed(true)}
    />
  );

  return (
    <>
      {staged}
      {/* First in the document (2.4.1): a keyboard user reaches the text or the
          notes in one press instead of tabbing through the bar and the search
          box — and, in Psalm 119, 176 verse numbers. */}
      <a className="skip" href="#scripture" data-testid="skip-scripture">
        {words.app.skipToScripture}
      </a>
      <a className="skip" href={side === 'notes' ? '#notes' : '#canvas'} data-testid="skip-notes">
        {side === 'notes' ? words.app.skipToNotes : words.app.skipToBoard}
      </a>
      <PreviewNotice />
      {/* Beside the Bible it sits above both panes. On a phone that pinned
          a tenth of the screen for as long as it showed, so there it goes
          into the Bible pane and scrolls off with the chapter. */}
      {!narrow && storageNotice}
      <Layout
        side={side}
        onSide={(next) => {
          setInserted(null);
          setSide(next);
        }}
        maximized={maximized}
        onMaximized={setMaximized}
        sheet={sheet}
        onSheet={setSheet}
        board={boardView}
        inserted={inserted}
        onNotesShown={clearInserted}
        bible={
          <BiblePane
            narrow={narrow}
            recede={prefs.recedeMenus}
            notice={narrow ? storageNotice : null}
            bible={bible}
            book={book}
            chapter={position.chapter}
            labels={colorLabels}
            highlights={highlights}
            focusVerse={focusVerse}
            focusThrough={focusThrough}
            jump={jumps}
            onNavigate={(bookSlug, chapter) => {
              setPosition({ bookSlug, chapter });
              setFocusVerse(null);
              setFocusThrough(null);
            }}
            onHighlight={highlight}
            onQuote={quoteVerses}
            onLink={linkVerses}
            onSendToCanvas={sendToCanvas}
            marksOpen={marksOpen}
            markCount={highlights.length}
            onToggleMarks={() => {
              setLibraryOpen(false);
              setResultsOpen(false);
              setSettingsOpen(false);
              setHelpOpen(false);
              setMarksOpen((o) => !o);
            }}
            libraryOpen={libraryOpen}
            onToggleLibrary={() => {
              setMarksOpen(false);
              setResultsOpen(false);
              setSettingsOpen(false);
              setHelpOpen(false);
              setLibraryOpen((o) => !o);
            }}
            settingsOpen={settingsOpen}
            onToggleSettings={() => {
              setMarksOpen(false);
              setResultsOpen(false);
              setLibraryOpen(false);
              setHelpOpen(false);
              setSettingsOpen((o) => !o);
            }}
            helpOpen={helpOpen}
            onToggleHelp={() => {
              setMarksOpen(false);
              setResultsOpen(false);
              setLibraryOpen(false);
              setSettingsOpen(false);
              setHelpOpen((o) => !o);
            }}
            // The same order as `overlay`: which view covers the chapter.
            view={
              helpOpen
                ? 'help'
                : marksOpen
                  ? 'marks'
                  : resultsOpen
                    ? 'results'
                    : settingsOpen
                      ? 'settings'
                      : libraryOpen
                        ? 'library'
                        : null
            }
            overlay={
              helpOpen ? (
                <HelpPanel
                  catalog={catalog}
                  book={johnIn(bible)}
                  onClose={() => setHelpOpen(false)}
                />
              ) : marksOpen ? (
                <MarksPanel
                  bible={bible}
                  highlights={highlights}
                  labels={colorLabels}
                  onLabel={labelColor}
                  onGo={(bookSlug, chapter, verse) => {
                    goTo(bookSlug, chapter, verse);
                    setMarksOpen(false);
                  }}
                  onRemove={unmark}
                  onUndo={undoMark ? undoUnmark : null}
                  onClose={() => setMarksOpen(false)}
                />
              ) : resultsOpen ? (
                <SearchResults
                  bible={bible}
                  query={query}
                  results={hits}
                  options={matching}
                  onOptions={setMatching}
                  onGo={(bookSlug, chapter, verse) => {
                    goTo(bookSlug, chapter, verse);
                    setResultsOpen(false);
                  }}
                  onInsert={(r) => insertSearchResult(r)}
                  onToCanvas={(r) => addVerseToBoard(r.book_slug, r.chapter, r.verse)}
                  onClose={() => setResultsOpen(false)}
                />
              ) : settingsOpen ? (
                <SettingsPanel
                  persistence={persistence}
                  mirroring={isMirroring}
                  storage={storage}
                  agentSupported={agentIsSupported()}
                  agentEnabled={agentEnabled}
                  onAgentToggle={(on) => {
                    setAgentEnabled(on);
                    setAgentOn(on);
                  }}
                  onChooseFolder={doChooseFolder}
                  onExport={doExport}
                  bible={bible}
                  onImported={showImported}
                  onClose={() => setSettingsOpen(false)}
                  onHelp={() => {
                    setSettingsOpen(false);
                    setHelpOpen(true);
                  }}
                  prefs={prefs}
                  onPrefs={updatePrefs}
                />
              ) : libraryOpen ? (
                <LibraryPanel
                  catalog={libraryRows}
                  installed={installed}
                  active={translationId}
                  compareWith={compareWith}
                  downloads={downloads}
                  storage={storage}
                  onRead={readTranslation}
                  onDownload={download}
                  onRemove={removeFromDevice}
                  onCompare={toggleCompare}
                  onClose={() => setLibraryOpen(false)}
                />
              ) : null
            }
            compare={
              comparing.length > 1 ? (
                <ComparePane
                  bibles={comparing}
                  bookSlug={position.bookSlug}
                  chapter={position.chapter}
                  onDrop={toggleCompare}
                  onQuote={quoteFrom}
                />
              ) : null
            }
            offer={
              <BibleOffer
                entries={offerFor(locale, catalog, installed, offerDismissed)}
                downloads={downloads}
                onDownloadAndRead={(id) => download(id, 'read')}
                onShowLibrary={() => {
                  setMarksOpen(false);
                  setResultsOpen(false);
                  setSettingsOpen(false);
                  setHelpOpen(false);
                  setLibraryOpen(true);
                }}
                onDismiss={() => setOfferDismissed(dismissOffer(primaryLanguage(locale)))}
              />
            }
            search={
              <SearchBar
                query={query}
                lang={bible.meta.language}
                example={`${johnIn(bible).john} 3:16`}
                results={hits.slice(0, 40)}
                reference={reference}
                total={hits.length}
                resultsFor={hitsQuery}
                options={matching}
                onOptions={setMatching}
                onQuery={changeQuery}
                onGo={goTo}
                onInsert={insertSearchResult}
                onToCanvas={(r) => addVerseToBoard(r.book_slug, r.chapter, r.verse)}
                onSeeAll={() => {
                  setMarksOpen(false);
                  setLibraryOpen(false);
                  setSettingsOpen(false);
                  setHelpOpen(false);
                  setResultsOpen(true);
                }}
              />
            }
          />
        }
        notes={
          <NotesPane
            notes={notes}
            activeId={activeId}
            saving={saving}
            inserted={inserted}
            onSelect={(id) => {
              setInserted(null);
              setActiveId(id);
            }}
            onCreate={createNote}
            onDelete={deleteNote}
            // The reader's own edits clear the confirmation; an insertion goes
            // through changeNote directly and sets a new one.
            onChange={(id, patch) => {
              setInserted(null);
              changeNote(id, patch);
            }}
            onExport={doExport}
            boardCount={boards.length}
            onSurfaceReady={(el) => {
              surfaceRef.current = el;
            }}
            editor={prefs.editor}
            narrow={narrow}
            recede={prefs.recedeMenus}
            describeLink={describeLink}
            onFollowLink={followLink}
            bible={bible}
            boards={boards}
            onOpenBoard={(id) => {
              setBoardId(id);
              showSide('board');
            }}
          />
        }
      />
    </>
  );
}
