# Import

Design record for importing a Scriptura export, a backup file or plain Markdown
back into the reader. Written before the work as the plan and contracts the
owner approved on 2026-12-19, and brought up to date with what was built.
The three parts (zip reader, backup format and plan, interface) were built and
reviewed separately; the contracts below are the ones they were held to.

## What was built

| Part | Where | What it does |
|---|---|---|
| Zip reader | `apps/reader/src/lib/unzip.ts` | Opens a zip with no dependency, counting inflated bytes as it goes. `tests/unit/unzip.test.ts`, fixtures in `tests/fixtures/unzip/` (made by `craft.py`) |
| The backup | `lib/backup.ts` | `scriptura.json`, a versioned, lossless copy of notes, boards, highlights and colour names, written into every export beside `notes/` and `boards/` |
| Checks and plan | `lib/importing.ts`, `lib/import-error.ts` | `collectImport` turns files into checked records, `planImport` says what would be added, copied, left alone and skipped. Pure: no storage, no DOM. `tests/unit/importing.test.ts` |
| Reading and writing | `lib/importer.ts`, `lib/db.ts` (`writeTogether`) | `readPicked` reads the `File`s, `prepareImport` plans against what the stores hold now, `applyImport` writes in one transaction. `tests/unit/importer.test.ts` |
| Interface | `components/ImportControl.tsx`, `components/SettingsPanel.tsx`, `i18n/messages/*` (`importer`) | Import beside Export, the preview, the messages. `tests/reader/import.spec.ts`, `tests/reader-touch/import.spec.ts` |

### How a pick becomes stored records

1. **The button** (`settings-import`) opens the hidden `<input type="file" multiple>` (`import-input`) from its own click handler, with nothing awaited first: iOS Safari only opens a picker from a user gesture. With no Bible open the button would explain why it cannot and do nothing; that branch is a defence only, since `App` shows no Settings until a Bible has loaded.
2. **`readPicked`** refuses more than 5,100 files, more than 100 MiB in all or one file over 50 MiB from their sizes, before reading a byte. Bytes that look like a zip go through `readZip(bytes, wantedInZip)` whatever the file is called (a `.zip` that is not one is `not-zip`). `.json` and `.md` are decoded as strict UTF-8; one that is not is skipped and listed (`not-text`), not fatal. Any other name is passed on empty and listed as `not-markdown`.
3. **`collectImport`** (with the 14 words for "Untitled" from all seven catalogs) checks every record and picks the backup when there is one.
4. **`readDevice`** reads notes, boards, highlights and colour names fresh from IndexedDB, not from what the page shows. It does not use the app's loaders, which return an empty list for a store that cannot be read: a damaged store would look empty and the colour names would be replaced by the incoming ones alone. A store that cannot be read stops the import (`unreadable`).
5. **`planImport`** builds the plan; the dialog (`import-preview`) shows it. Nothing has been written.
6. **Confirm** (`import-confirm`) calls `applyImport`: one transaction across the notes, boards, highlights and settings stores. Notes, boards and highlights are written with `add()`, so a record that has appeared since the preview (another tab) aborts the whole transaction (`ConstraintError`, said as "your notes changed while the preview was open"); the one record that is replaced, the colour names, is written from `plan.colorLabels.merged` only, which holds the device's names as well. The promise resolves on the transaction's `complete`, never on a request's success.
7. The app **adds what was written to what it shows, by id** (`showImported` in `App.tsx`), lets the folder mirror write the new notes, closes the dialog, returns focus to the button, and announces "Imported 12 notes, 2 boards, and 40 highlights.". It does not replace its lists from a fresh read: see the second review below.

### Limits

| Limit | Value | Where |
|---|---|---|
| Files picked at once | 5,100 | `PICK_LIMITS` in `importer.ts` |
| One picked file / one entry inflated | 50 MiB | `PICK_LIMITS`, `ZIP_LIMITS` |
| All picked files / all inflated entries | 100 MiB | the same |
| Entries in a zip | 10,000 | `ZIP_LIMITS` |
| Per import | 5,000 notes, 500 boards, 40,000 highlights | `IMPORT_LIMITS` |
| A note's text, a title or name | 200,000 / 1,000 characters | `IMPORT_LIMITS` |
| A board | 1,000 cards, 5,000 connections | `IMPORT_LIMITS` |
| Skipped items listed | 50 per kind and reason, then `+N`; the preview shows 20 per reason and "and N more" | `importing.ts`, `ImportControl.tsx` |

### Found in review, and fixed

- **A replace from the stores reverted an unsaved edit** (blocker). The first version re-read notes, boards, highlights and colour names after the write and put them into state; a title typed inside the 600 ms autosave delay was put back to the old text on screen and then saved over the new. Now pending saves are flushed before the plan is made and before it is written, and the result is **merged by id** into what is on screen from the plan's own records (import only adds; the device's colour name wins), so a failed re-read cannot blank anything either.
- The dialog stays modal while writing: Chrome lets a page cancel only the first Escape, so a second closes it regardless; `onClose` opens it again until the transaction has ended. Confirm and Cancel are `aria-disabled` (not `disabled`, which would drop focus), and Confirm says "Importing…".
- Colour names are updated **inside the transaction** from what the record holds then, filling only colours still unnamed, so a name saved in another tab during the preview survives.
- "Your saved notes could not be read" is said only when the device's stores fail to read; a picked file the browser cannot read (a cloud file) is the general "could not be imported".
- More than one export in a pick (two zips, or a zip and a `scriptura.json`) is refused, because the second would be dropped silently. A loose `.md` beside an export is listed as `with-export`.
- Settings cannot be closed while import is reading or writing, because closing unmounts the flow with its answer. The button says "Reading…" meanwhile.

### Trade-offs, decided and written down

- A note that differs only in which board its fence points at counts as the same note; the incoming board still arrives.
- Exports from before 57b2556 named untitled notes' files by the word ("Untitled.md"), so those notes come back titled, and become copies if the device has them untitled.
- Re-importing is idempotent: an incoming record equal to any device record, an earlier copy included, is "already here" and adds nothing. A record with no valid timestamp at all gets the earliest allowed date, not "now", so a corrupt file read twice is the same record twice.
- The CR LF and lone CR in a body become LF. That is the one way a round trip is not byte-exact.
- Reading is not off the main thread. The step that cannot yield is `JSON.parse` and the checks of one file (up to 50 MiB); the reader yields between files and between steps, and the button shows "Reading…". A 50 MiB backup may stall the page for a moment. A worker would remove that; it was not worth a second bundle entry for a file nobody has made yet.
- The Escape key and the backdrop are a cancel; during the write itself neither is, and the buttons are disabled, because a write cannot be taken back half way.
- Nothing on the device is ever changed, overwritten or deleted by an import. There is no replace mode and no merge of two versions of one note's text.

### Differences from the plan as first written

- Limits on the pick itself were added (5,100 files, 100 MiB in all, 50 MiB each), checked from the sizes before reading; the plan had a per-file limit only.
- `not-text` was added to `SkipReason`, and `not-zip` is raised for a `.zip` that is not one.
- The preview dialog reuses the proposal dialog's styles (`.proposal`), with its own lists.
- When nothing would be added the preview has only a "Close" button, not a disabled Import.

## Plan and contracts (as approved)

### Why

A reader exported their notes on one device and could not load them on
another: there is no import. The current export (`apps/reader/src/lib/export.ts`,
`exportNotes`) is a store-only zip (`lib/zip.ts`) of `.md` files written to be
read, not restored: highlights and colour names are missing, boards are bullet
lists (no positions, sizes, colours, edges), notes lose `created`, and board
fences inside notes are inlined as Markdown.

### Owner decisions (all as recommended)

1. The export zip also carries `scriptura.json`, a versioned, lossless copy of
   notes, boards, highlights and colour names. Import uses it when present.
2. A note or board that differs from the device's copy is imported **as a
   copy with a new id**; nothing on the device is ever overwritten.
3. Highlights and colour names are imported. A verse already highlighted on the
   device keeps the device's colour; a colour name the device already has keeps
   the device's name.
4. Zips exported before this change (no `scriptura.json`): their `notes/*.md`
   are imported as notes, using the id in each file's marker comment. Boards
   and highlights cannot be recovered from them; their board files are skipped
   and counted.
5. Plain `.md` files from elsewhere each become a new note.
6. The button is in Settings, beside Export.
7. Limits (refused with a clear message, never a freeze): 50 MB per file,
   5,000 notes, 500 boards, 40,000 highlights per import, 200,000 characters
   per note body.
8. Import never deletes anything. No "replace everything" mode.
9. Accepted input: a `.zip` (store or deflate), `scriptura.json` alone, or one
   or more `.md` files. On iOS a downloaded zip is often expanded by Files, and
   macOS/Windows re-zip with deflate; all must work.

### Security model

Everything in an imported file is hostile until proven otherwise.

- Nothing imported is ever written to disk or rendered as HTML. Markdown is
  already rendered via a tree (`lib/markdown.ts`, `MarkdownPreview`), and only
  `[[verse]]` links are clickable. Keep it that way.
- Size is checked before reading; inflated size is counted **while**
  inflating, never trusted from headers (zip bombs).
- Only the entries import wants are read: `scriptura.json` and `notes/*.md`,
  at the archive root or under exactly one leading folder (a re-zipped
  extracted export). Every other name, including anything with `..`, a
  backslash, a drive letter, a leading `/` or a NUL, is ignored.
- Text is decoded as strict UTF-8 (`TextDecoder('utf-8', { fatal: true })`).
  A BOM is dropped. CR LF and lone CR become LF. Control characters other than
  tab and LF are removed. Titles and names are NFC-normalised.
- JSON records are rebuilt field by field from an allowlist into fresh
  objects. Never spread, `Object.assign` or keep a parsed object; unknown keys,
  `__proto__`, `constructor` and `prototype` simply never get copied.
- Every value is checked for type, range and length. A bad record is skipped
  with a reason code and listed in the preview; it never fails the whole
  import. A file that is not what it claims (not a zip, wrong `format`,
  unknown `version`, invalid JSON, over a limit) fails as a whole, with a code.
- Nothing is written until the reader confirms a preview; the write is one
  IndexedDB transaction across stores, so a quota error leaves nothing half done.
- Device-level settings are never imported: the folder handle and its name
  record, preferences, downloaded translations, the WebMCP switch.

### Contracts between the three parts

### The zip reader: `apps/reader/src/lib/unzip.ts`

```ts
export interface ZipLimits {
  maxArchiveBytes: number;   // 50 * 1024 * 1024
  maxEntries: number;        // central directory records, 10_000
  maxEntryBytes: number;     // one inflated entry, 50 * 1024 * 1024 (raised after the T2 gate)
  maxTotalBytes: number;     // all inflated entries read, 100 * 1024 * 1024
}
export const ZIP_LIMITS: ZipLimits;

// ImportError and ImportErrorCode are in lib/import-error.ts, already committed
// on both branches (identical commit 10650bc). Import them; do not edit that file.

export interface ZipText { name: string; text: string }

/** Read the entries `wanted` accepts, as strict UTF-8 text. */
export function readZip(
  bytes: Uint8Array,
  wanted: (name: string) => boolean,
  limits?: ZipLimits
): Promise<ZipText[]>;

export function looksLikeZip(bytes: Uint8Array): boolean;  // PK\x03\x04 or empty-archive PK\x05\x06
```

Rules: find the end-of-central-directory record by scanning back at most
65,557 bytes; reject ZIP64 (any 0xFFFFFFFF/0xFFFF field or a ZIP64 locator),
multi-disk, encrypted entries (flag bit 0), and methods other than 0 (store)
and 8 (deflate) with `unsupported-zip`. Bounds-check every offset and length
against the buffer; check the local header's signature and that its name
matches the central record's. Names : flag bit 11
set means strict UTF-8; clear means ASCII, else UTF-8 if it decodes (macOS
Finder and iOS Files write NFD UTF-8 without the flag), else CP437 (the
APPNOTE default; old Windows Explorer). An undecodable name skips that entry,
never the archive. Encryption and method are refused only for entries `wanted`
accepts; structural checks apply to every record. Two wanted entries with the
same name (NFC, case-insensitive) are `corrupt`. The compressed input is fed
to the inflater in 4 KB slices with backpressure: Chromium inflates a whole
input chunk at once, so one big write defeats the byte count. Inflate with `DecompressionStream('deflate-raw')`,
reading the stream chunk by chunk and aborting (`too-large`) as soon as the
count passes the entry's declared size or `maxEntryBytes` or the running total
passes `maxTotalBytes`; a stream that yields more bytes than declared is
`too-large` (aborted as it passes), fewer is `corrupt`. Check CRC-32 (export `crc32` from `lib/zip.ts` and reuse it) and
size for every entry read. No `DecompressionStream` or no `deflate-raw`:
`no-inflate` (store-only zips still work). Text decode failure: `not-text`.
Directory entries (name ending `/`) are never passed to `wanted`.

### The format and the plan: `lib/backup.ts` and `lib/importing.ts`

`backup.ts`:

```ts
export const BACKUP_FILE = 'scriptura.json';
export const BACKUP_FORMAT = 'scriptura-backup';
export const BACKUP_VERSION = 1;
export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exported: string;            // ISO 8601
  notes: Note[];               // as stored: raw bodies, fences not inlined
  boards: Board[];
  highlights: Highlight[];
  colorLabels: ColorLabels;
}
export function toBackup(data: { notes; boards; highlights; colorLabels }, now?: Date): Backup;
```

`exportNotes` gains `highlights` and `colorLabels` (defaulted, so old callers
compile) and writes `scriptura.json` at the zip root next to `notes/` and
`boards/`. Update the caller in `App.tsx` (`doExport`) to pass them. The `.md`
files stay exactly as they are.

`importing.ts`:

```ts
export interface ImportLimits { notes: 5000; boards: 500; highlights: 40000; bodyChars: 200000; titleChars: 1000; boardNodes: 1000; boardEdges: 5000 }
export const IMPORT_LIMITS: ImportLimits;

/** What the reader's open Bible says exists: slug -> number of chapters. */
export type BookChapters = ReadonlyMap<string, number>;

export type SkipReason =
  | 'bad-record' | 'bad-id' | 'too-long' | 'unknown-book' | 'out-of-range'
  | 'unknown-colour' | 'over-limit' | 'board-without-data' | 'not-markdown';
export interface Skipped { kind: 'note' | 'board' | 'highlight' | 'label' | 'file'; ref: string; reason: SkipReason }

export interface Incoming {
  notes: Note[]; boards: Board[]; highlights: Highlight[]; colorLabels: ColorLabels;
  skipped: Skipped[];
  source: 'backup' | 'export-markdown' | 'markdown';
}

/** Files already read as text (from a zip via T1, or picked directly). Picks the backup when present. */
export function collectImport(files: { name: string; text: string }[], books: BookChapters, opts?: { now?: number; newId?: () => string }): Incoming;

export interface ImportPlan {
  notes: { add: Note[]; copies: Note[]; unchanged: number };
  boards: { add: Board[]; copies: Board[]; unchanged: number };
  highlights: { add: Highlight[]; kept: number };
  colorLabels: { add: ColorLabels; kept: number };
  skipped: Skipped[];
}
export function planImport(
  device: { notes: Note[]; boards: Board[]; highlights: Highlight[]; colorLabels: ColorLabels },
  incoming: Incoming,
  opts?: { newId?: () => string }
): ImportPlan;

/** The names `readZip` should read: scriptura.json and notes/*.md, at the root or under one folder. */
export function wantedInZip(name: string): boolean;
```

Throws `ImportError` from `lib/import-error.ts` (already committed, do not
edit) with `bad-json`, `not-a-backup` (wrong `format`), `newer-backup` (version
greater than supported), or `nothing-to-import`.

Checks, per record (fresh objects only):

- Note: `id` a UUID (any case, stored lower case); `title` string, NFC, at most
  `titleChars`; `body` string at most `bodyChars`; `created`, `updated` finite
  numbers between 2020-01-01 and now + 1 day, else repaired (`created` from
  `updated`, `updated` from now) rather than skipped.
- Highlight: `book_slug` in `books`; `chapter` an integer 1..chapters;
  `verse` an integer 1..200; `color` in `HIGHLIGHT_COLORS`; `translation`
  matching `/^[a-z0-9-]{1,32}$/` (else the empty string is not allowed: skip);
  `id` must equal `highlightId(...)` and is recomputed, never trusted;
  `created` as for notes.
- Board: `id` a UUID; `name` string at most `titleChars`; at most
  `boardNodes` nodes and `boardEdges` edges; node `id` a non-empty string at
  most 64 chars, unique in the board; `kind` one of `verse`, `note`, `text`;
  `x`, `y` finite within +-1e6; `w`, `h` optional, finite, 0..1e5; a verse
  node's anchor checked as a highlight's is, `endVerse` optional and at least
  `verse`, `translation` optional as above; a note node's `noteId` a UUID;
  `text` at most `bodyChars`; `title` at most `titleChars`; `color` optional in
  `HIGHLIGHT_COLORS`. Edges: `from`/`to` must name nodes in the board (others
  dropped, not the board); `label` at most `titleChars`. A node that fails is
  dropped with its edges; a board with a bad id or name is skipped.
- Colour labels: keys only from `HIGHLIGHT_COLORS`, values strings at most
  100 chars after trimming; others skipped.
- Over a count limit: the first N in file order are kept, the rest skipped
  with `over-limit`.

Markdown files (old exports and plain files): the export wrote
`# <title or the untitled word>\n\n<!-- scriptura:note <id> updated:<ISO> -->\n\n<body>\n`.
With that marker (UUID id, valid date): title from the heading, except that a
file named `<id>.md` was an untitled note (title `''`); body is the text after
the marker's blank line, minus the one trailing newline the export added. That
must invert `toMarkdown` exactly for a note without a board fence. Without the
marker: a new note (fresh id), title from a first-line `# ` heading or else the
file name without `.md`, body the rest. Files under `boards/` in an old export:
skipped with `board-without-data`. Anything not ending `.md` or `.json`:
skipped with `not-markdown`.

Planning: by id. A note whose id is new is added; one whose title and body
equal the device's is unchanged; otherwise it is added as a copy with a fresh
id (same title, `created`/`updated` as imported). Boards the same, comparing
name, nodes and edges. In every incoming note and board that is added or
copied, references to a note or board that was copied are remapped to the
copy's id: a board's note cards (`noteId`) and the ` ```scriptura-board ` fence
ids inside note bodies (see `BOARD_FENCE` in `lib/markdown.ts`). Highlights by
id: new ones are added, existing ones keep the device's colour (`kept`). Colour
labels: a colour without a device label takes the incoming one.

### Amendments after the review of the format and plan (2026-12-20)

- `titleChars` is 1,000 for every single-line field (the app has no maxLength;
  a device's own long title must never be skipped). `bodyChars` stays 200,000.
- `scriptura.json` is written compactly.
- Re-imports are idempotent: an incoming record whose content equals any device
  record (an earlier copy included) is `unchanged` and its id maps to it. Device
  boards go through the same check/clean pipeline before comparing.
- Skipped is capped at 50 per (kind, reason), the rest folded into `+N`.
- A non-`scriptura.json` `.json` is a backup only when it is the only file picked.
- Fence remapping follows `markdown.ts`'s `FENCE` grammar, line by line.
- `ImportPlan.colorLabels` carries the MERGED labels to write as the one
  SETTINGS record.
- `collectImport` takes `untitledWords`: the interface passes BOTH `untitledNote` keys
  (`common` and `cards`) from all seven catalogs, 14 words.
- `planImport(device, incoming, books, opts?)`: `books` is required. the interface refuses
  to import while no Bible is loaded.
- Content matching off the same id requires the same `created` for backup and
  old-export records; notes with fresh ids (plain `.md`) match on content only.
- Documented trade-offs: a note differing only in which board its fence points
  at counts as the same note (the incoming board still arrives); exports from
  before 57b2556 named untitled files by the word, so those notes return titled
  and become copies.

### Writing it, and the interface

Write added notes, boards and highlights with IndexedDB `add()`, not `put()`,
so a record that appeared between the preview and Confirm (another tab) fails
the whole transaction instead of being overwritten.

`db.ts` gains a single multi-store transaction write; `lib/importing.ts` or a
small `lib/importer.ts` reads `File`s (size check first, then
`arrayBuffer`), routes zips through `readZip(wantedInZip)` and the rest by
name, builds the plan with the open Bible's books, and applies a confirmed plan
in one transaction. Settings gets "Import" beside "Export" (a visually styled
`<input type="file" multiple accept=".zip,.json,.md,application/zip,application/json,text/markdown">`
behind a real button), and a preview dialog (reuse `ConfirmDialog` patterns)
listing counts and skipped items with localised reasons, Confirm and Cancel.
After confirming, App state is reloaded from the stores, the folder mirror runs,
and the result is announced. New texts in all seven catalogs plus reviewer
checklist lines; AAA targets, contrast and names; `data-testid`s; Playwright on
`reader` and `reader-touch` (round trip, old export, plain `.md`, conflict
copy, a hostile file refused with its message); docs.
