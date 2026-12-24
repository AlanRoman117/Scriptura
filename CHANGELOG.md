# Changelog

All notable changes to Scriptura are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). A preview carries a `-preview.N`
suffix and is published as a GitHub pre-release.

## [Unreleased]

### Changed

- `tsx`, which runs the API server during development, is updated to 4.23.16.
  Nothing in the reader or the published site changes.

## [0.1.0-preview.24] - 2026-12-20

The twenty-fourth preview adds import. A Scriptura export can now be brought
back on another device, or on the same one, without anything already there
being changed or lost. It has new texts for reviewers.

### Added

- Import. Settings has an **Import** button beside Export. Pick a Scriptura
  export (a `.zip`), a `scriptura.json`, or Markdown files, and you see what
  would be added before anything is. Nothing on your device is changed or
  deleted: a note or board that differs from yours comes in as a copy, a verse
  you already marked keeps your colour, and a colour you already named keeps
  its name. Importing the same file twice adds nothing the second time.
- Export now includes a backup file, `scriptura.json`, with your notes, boards
  (with their positions, sizes, colours and connections), highlights and colour
  names. The Markdown files in the zip are unchanged. Exports made before this
  bring their notes back; their boards, which were only bullet lists, are
  listed as left out.
- New texts for reviewers, in all seven languages: the whole `importer` section
  of the catalog, listed in the reviewers' checklist.

## [0.1.0-preview.23] - 2026-12-20

The twenty-third preview fixes where things open. Settings and the other panels
start at their top, closing them brings you back to the verse you were reading,
and a new chapter starts at its first verse. There are no new texts for
reviewers.

### Fixed

- Settings, Help, your marks, the search results and the library open at their
  top. They used to open as far down as you had scrolled in the chapter, often
  at the very end of Settings.
- Closing one of them brings you back to the verse you were reading, even after
  changing the text size. The chapter used to come back wherever you had left
  the view, so your place was lost.
- A new chapter opens at its first verse, not at the depth of the one before.
- Going to the same verse twice from your marks or from search results shows it
  both times. The second time used to leave the chapter where it was.

### Changed

- The React type definitions are updated to 19.3.4. Nothing in how the reader
  behaves changes.

## [0.1.0-preview.22] - 2026-12-19

The twenty-second preview changes nothing you can see. It brings the tools the
reader is built and tested with up to date and clears one security advisory in
them. There are no new texts for reviewers.

### Changed

- The tools the reader is built and tested with are updated: Playwright to 1.66.0
  (Chromium 160), Vite to 8.4.4 and its React plugin to 6.3.1, and the Node type
  definitions. Nothing in how the reader behaves changes.

### Security

- `semver` 6.3.2 and 7.8.6 (GHSA-rfgr-cjwv-66j6, moderate), in the test and
  build tooling (jest, ts-jest and Babel). It is not part of the reader as it is
  served.

## [0.1.0-preview.21] - 2026-12-01

The twenty-first preview changes nothing you can see. It brings the tools the
reader is built and tested with up to date and clears four security advisories in
them. There are no new texts for reviewers.

### Changed

- The tools the reader is built and tested with are updated: Playwright to 1.65.1,
  the accessibility checker (axe) to 4.14.1, Vite to 8.4.0, and the Node and React
  type definitions. Nothing in how the reader behaves changes.

### Security

- `cross-spawn` 7.1.2 (GHSA-ghv9-86vm-4v8m), `terser` 5.51.4
  (GHSA-6jpm-p5cq-9q44), `glob` 14.0.7 (GHSA-qxr8-q827-836c) and `minimatch`
  11.0.10 (GHSA-cf2h-pxjq-68xw and two moderate advisories), all in the build and
  test tooling. None is part of the reader as it is served. The overrides that hold
  `glob` and `minimatch` now start at the fixed versions.

## [0.1.0-preview.20] - 2026-11-21

The twentieth preview changes nothing you can see. It brings two of the tools
the reader is built with up to date. There are no new texts for reviewers.

### Changed

- Vite is updated to 8.3.8 and its React plugin to 6.3.0. Nothing in how the
  reader behaves changes.

## [0.1.0-preview.19] - 2026-11-10

The nineteenth preview changes nothing you can see. It brings the tools the
reader is built and tested with up to date, and closes the update requests that
were open for them. There are no new texts for reviewers.

### Changed

- The tools the reader is built and tested with are updated: Playwright to 1.65.0
  (the tests run in Chromium 158), Vite to 8.3.6 and its React plugin to 6.2.1.
  Nothing in how the reader behaves changes.

## [0.1.0-preview.18] - 2026-11-09

The eighteenth preview is about writing on a phone. It fixes a note being pushed
past the bottom of the notes sheet when the keyboard opened, found on an iPhone,
and nearly doubles the room to type in above the keyboard.

For reviewers, new texts in every language: the names of the new button that
hides and shows the formatting tools. They are listed in
`docs/plans/reader-i18n/README.md`.

### Fixed

- Typing in a note you had scrolled through no longer pushes it past the bottom of
  the notes sheet on a phone, with "Saved" drawn inside it. When the menus stepped
  aside, the note kept their room as padding sized for the full sheet, and once the
  keyboard shrank the sheet the note could not get small enough to fit.

### Added

- Above the keyboard on a phone, an **Aa** button beside a note's title hides the
  formatting tools to give the note more room, and shows them again. The choice is
  remembered on the device. A tall sheet always shows the tools.

### Changed

- While you type in a note above the keyboard, its title is set smaller (a long
  title still shows in full), and the line naming the heading you are under steps
  aside. With the tools hidden too, the note has nearly twice the room it had.

## [0.1.0-preview.17] - 2026-11-05

The seventeenth preview clears a code-scanning alert. Nothing you can see changes.

### Security

- A regular expression that turns a book name into a key is written so that
  CodeQL no longer rates it as slow on long input (js/polynomial-redos). It could
  not be slow in practice, and every book name gives the same key as before.

## [0.1.0-preview.16] - 2026-11-05

The sixteenth preview brings the Psalm titles back, takes headings and references
out of verses, and follows each Bible's current source more closely. It also makes
exporting and saving notes safer, and the reader easier to use from the keyboard
at high zoom.

For reviewers, changed texts: a board picture's card count in English and
Portuguese, the Japanese words for marking into a collection, and the name of the
chapter menu in both Chinese scripts. They are listed in
`docs/plans/reader-i18n/README.md`.

### Added

- **Psalm titles** are shown before verse 1, in the World English Bible, the Berean
  Standard Bible, the American Standard Version, the Versión Biblia Libre, the
  Bíblia Livre and the 文語訳聖書. They were dropped before. A title is not part of
  verse 1, so quoting, linking and search are unchanged. In the data and the API,
  a chapter can carry an optional `superscription`.

### Fixed

- **Headings and cross-references no longer appear inside verses:** 15 in the
  Louis Segond, the Hebrew letters in Psalm 119 in the World English Bible, and six
  headings in the Song of Songs in the Berean Standard Bible.
- The **文語訳聖書** no longer repeats a verse where its source joins two verse
  numbers into one, in 24 places.
- An **exported zip** names every note as the folder does, so no two notes share a
  file. Untitled notes are now named by their id there too.
- **Saving to a folder** never removes a file the app did not create, a file
  another tab has just written, or the note's own file on a disk that ignores
  letter case. A rename that only changes case no longer leaves the old spelling
  behind on a disk that keeps them apart.
- A board picture's name counts its cards correctly in every language ("1 card").

### Changed

- The **Berean Standard Bible** now follows the publisher's official text, in
  place of an older copy. The World English Bible and the Louis Segond follow
  eBible's current files.
- Typing in the search box no longer leaves a redraw queued after each key.
- Two tests that measured time now count work, so a busy computer cannot fail them.

## [0.1.0-preview.15] - 2026-11-01

The fifteenth preview makes the reader lighter on your device, from a measured
review of the notes, the board and the Bible pane. Nothing looks different, and
there are no new texts for reviewers. If you save your notes to a folder, that is
more careful now too.

### Fixed

- Notes with similar titles no longer overwrite each other in the folder you save
  to. "T", another "T" and "T (2)" could share a file, and so could titles
  differing only by capital letters on Windows and macOS. Each note now has a file
  of its own. A note whose name collided may change filename once.
- Renaming a note no longer leaves old files in your folder. The app removes only
  a file it wrote for that same note. Deleting a note still leaves its file there,
  as a safety net.

### Changed

- Typing a search of several words no longer stutters on a slower device. The
  results and their order are unchanged.
- Typing in a very long note is quicker, and finding the cursor no longer copies
  the note on every key.
- Typing and dragging stay quicker when a note shows a board, because card labels
  are no longer measured again each time.
- Typing on a heading line in the Plain text editor no longer queues an extra
  redraw per key. The heading shown beside the note also stays right when you
  switch editors or leave preview.
- Moving or resizing a card on a large board writes to storage far less often,
  and nothing is lost if you leave in the middle of a move.
- Saving to a folder now writes only the notes you changed, not every note on
  every save.
- Express, in the example API server, is updated to 5.3.0.

## [0.1.0-preview.14] - 2026-11-01

The fourteenth preview says plainly which Bible you are reading and corrects what
we said about the Bibles themselves. A review of every translation found three
that were not what we had recorded, so they are withdrawn, and two whose licences
we were not fully meeting, which are now met.

For reviewers, new texts in every language: a licence link's words in the
translation's footer, and the words for a Bible no longer offered. They are
listed in `docs/plans/reader-i18n/README.md`.

### Removed

- **Three translations are withdrawn:** both Chinese Union Version Bibles
  (`cuvs`, `cuvt`) and the Bible Ostervald (`ostervald`). We had recorded them as
  public domain texts of 1919 and 1867, on a source's label. They are the 1988/89
  and 1996 revisions, for which others claim copyright. `scripts/validate.py` now
  refuses those sources, and `docs/translations-status.md` gives the evidence.
  A reader who has one on their device keeps it, and can still read or remove it.
  There is no Chinese Bible for now, and the interface stays in Chinese. The 1867
  Ostervald was assessed as a replacement and not added, because the available
  transcription departs from the printing it copies.

### Changed

- The chapter now says which Bible you are reading, in full, under its title:
  "Berean Standard Bible", where the button alone said "BSB". The name is the
  Bible's own, in its language, so there are no new texts for reviewers.
- The Bible the app opens on is now the King James Version, the one most
  readers of the Bible in English know by name, in place of the Berean Standard
  Bible, which stays one download away. A device already reading the Berean
  Standard Bible stays on it. The King James Version is public domain outside
  the United Kingdom; `docs/translations-status.md` says what applies there.
- The button that shows the translation has an arrow, like the book and
  chapter menus beside it, so it is clear that it opens a list.
- **Bible Martin:** 2 Chronicles and Job are now Martin's own text. The source
  we used carried a different Bible in those two books. Its attribution now names
  Pierre Roques's 1744 revision.
- **Bíblia Livre** is recorded under CC BY 3.0 Brasil, as its authors state, in
  place of the 4.0 eBible lists. **Bíblia Livre and Versión Biblia Libre** now
  credit their authors, link their licences, and say what we leave out of their
  text. Bibles already on a device get the corrected words.
- The King James Version shows a one-line note on its status in the United
  Kingdom.
- Every picture in the interface is now drawn by the app instead of by the
  system's fonts: the settings gear, the arrows, the close and check marks, and
  the shapes on marked verses. They look the same on every system and follow
  each style's colours. They are copied from Lucide, with no new dependency;
  the licence is in `LICENSE-lucide.txt` beside the app.

### Security

- `glob` and `minimatch`, used by the build and test tooling, are held at 14.0.3
  and 11.0.3 by an npm override, for GHSA-3g3m-2fjr-6pw4 and GHSA-g3hv-75wg-m249.
  Neither is part of the reader as it is served. A low advisory in `deepmerge`
  (GHSA-gcqx-w48m-w2h4), under the same tooling, has no fixed release yet.

## [0.1.0-preview.13] - 2026-10-28

The thirteenth preview brings the tools up to date, clears four security
advisories, and fixes three controls whose names a screen reader or voice
control used did not match what they show.

For reviewers, three changed texts in every language, all heard rather than
seen: the names of the H1–H3 buttons, the numbered-list button and the Marks
button. They are listed in `docs/plans/reader-i18n/README.md`.

### Fixed

- Three controls are now named with the words they show, so someone using
  voice control can say what they see (WCAG 2.5.3, Label in Name). The
  heading buttons are "H1, heading 1" and so on, where they were "Heading 1";
  the numbered-list button is "1. Numbered list"; and the Marks button's name
  has its count as the button shows it, not in brackets. The newer
  accessibility checker found them; the older one had passed them.

### Changed

- React and React DOM are updated to 19.3.1, Vite to 8.3.5, the
  accessibility checker (axe) to 4.14.0 and the Node type definitions to
  24.19.2.

### Security

- `body-parser` 2.4.0 (GHSA-27r3-jxmh-p828) and `qs` 6.17.0
  (GHSA-6pq8-jhm2-2vcw), under Express in the example API server, and
  `fast-uri` 3.1.9 (four advisories) and `serialize-javascript` 7.1.4
  (GHSA-m5mm-p8h7-m29v), used while the reader is built. None is part of the
  reader as it is served. A low advisory in `deepmerge`
  (GHSA-gcqx-w48m-w2h4), under the build and test tooling, has no fixed
  release yet.

## [0.1.0-preview.12] - 2026-10-22

The twelfth preview changes nothing in the reader, and has no new texts for
reviewers. The README says what the project is today: which languages are
being reviewed, where each reviewer's guide is, and the current counts of
translations and tests.

### Changed

- The README is brought up to date: the preview is for reviewers of six
  interface languages, each with a guide in `docs/human-language-review/`,
  whose scripts are now listed; all 14 translations are ingested; and the
  test and static-build counts are current.

## [0.1.0-preview.11] - 2026-10-21

The eleventh preview changes nothing you can see or hear, and has no new
texts for reviewers. It closes the last open security advisory.

### Security

- `sprintf-js` (GHSA-hp3w-g68c-fv3c), left open in the ninth preview, is gone
  from the project. It came in under the test coverage tooling, through an
  old `js-yaml` that needed it only for a command-line tool nothing here runs.
  That tooling now uses `js-yaml` 4.3.2, which does not depend on it. It was
  never part of the reader as it is served.

## [0.1.0-preview.10] - 2026-10-19

The tenth preview is for the people reviewing the interface languages: each
of the seven now has a guide, written from the app's own texts, that shows
every screen with every text that belongs to it. There are no new texts for
reviewers, and the app reads as it did in the ninth preview.

### Added

- A guide for the reviewer of each interface language, in
  `docs/human-language-review/`: what to check first, a picture of every
  screen with every text that belongs to it, what to try in the app, and room
  for notes. They are written from the app's own texts, and the tests fail
  when a text has changed and its guide has not been written again.

### Changed

- The tools the reader is built and tested with are updated: Playwright to
  1.64.1 (the tests run in Chromium 156), ts-jest to 29.4.15, Vite to 8.3.4,
  its React plugin to 6.1.2 and its PWA plugin to 2.0.0. Nothing in how the
  reader behaves changes.

### Security

- `handlebars`, under ts-jest in the test tooling, is updated to 4.7.10 for
  GHSA-p8wg-vrv2-v86f, GHSA-8r5x-fm3f-whwj and GHSA-xw65-4hp5-5hc7. It is not
  part of the reader as it is served. The `sprintf-js` advisory noted in the
  ninth preview still has no fix and stays open.

## [0.1.0-preview.9] - 2026-10-06

The ninth preview fixes dictation into a note. There are no new texts for
reviewers.

### Fixed

- Dictating into a note drawn as it is written no longer loses characters.
  Voice typing that delivers its words as fast keystrokes (Omarchy's Voxtype,
  a thousand a second) reached the note with about half of them missing;
  the editor had been redrawing the line and resetting the cursor after every
  key, which the system's keyboard handling could not keep up with. A line the
  browser types into is now left as it is, and the cursor is left where the
  browser put it. The Plain text editor was never affected.

### Security

- `proxy-addr`, under Express in the example API server, is updated to 2.0.8
  for GHSA-jqcg-44mw-7w3h, and `source-map-js`, used while the reader is
  built, to 1.2.2 for GHSA-68fv-2mgg-jv7q. Neither is part of the reader as
  it is served. A third advisory, in `sprintf-js` under the test coverage
  tooling, has no fix short of a breaking downgrade and is left open.

## [0.1.0-preview.8] - 2026-10-04

The eighth preview changes nothing you can see or hear. It brings the tools
the reader is built and tested with up to date, and closes the update
requests that were open for them. There are no new texts for reviewers.

### Changed

- The tools the reader is built and tested with are updated: Vite to 8.3.2,
  tsx to 4.23.15, jest to 30.5.2, ts-jest to 29.4.14 and the Node type
  definitions to 24.19.1. Nothing in how the reader behaves changes.

## [0.1.0-preview.7] - 2026-10-04

The seventh preview lets you select several verses and act on them as one:
quote a passage into a note as a single block under one reference, mark it,
link it, or put it on the board.

For reviewers, new texts in every language: the row of verse actions when
several verses are selected (its summary, its **Select** button and the names a
screen reader says), a new paragraph in Help under Marks, and the changed
Keyboard line about Enter. They are listed in
`docs/plans/reader-i18n/README.md`.

### Added

- Several verses can be selected and acted on as one. Press a verse to add it
  and press it again to take it out; the one row of actions applies to all of
  them, and says which in words. **Quote** writes them into a note as one
  passage under one reference, with a verse number before each verse, and
  **Link** writes one link for a run of verses. The verses need not be next to
  each other: John 1:1 and 1:14 are cited as "John 1:1, 14", with a link for
  each.
- A long passage without a press per verse: press the first verse and the
  last, then **Select 3-18** in the row. Holding Shift while pressing a verse
  does the same.
- From the keyboard, Enter on a verse number adds or removes that verse and
  Shift+Enter takes in every verse up to it. A screen reader hears each number
  as a toggle, and hears what is selected when it changes.
- A colour pressed for several verses marks them all, or clears them when all
  already have it. The verses stay selected, and the same colour pressed again
  puts each one back as it was, in the collection it came from if it had one.
- **Canvas** puts a passage on the board as one card that holds the range.
- Following a link to a range of verses points out the whole range, not only
  its first verse.

### Changed

- Pressing a second verse adds it to the selection. It used to move the
  actions to that verse; to act on a different verse, press the first again
  to take it out, or close the row.
- A selected verse is shown by an outline and a filled verse number as well as
  a tint, so it does not depend on colour, and is visible in Windows high
  contrast, where it was not before.
- A verse number is named "Select John 1:2" to a screen reader. It was "Mark
  John 1:2".

### Fixed

- A character could go missing from a note's title, a board's name or a long
  passage in a note when it was typed faster than the page could settle
  between keys, as a script, a dictation burst or a slow device can. A part
  of the page that had nothing to do with the field asked to be drawn again
  after every keystroke, and after fifty of those in a row the next keystroke
  was thrown away. Present since preview.6; found by the tests on a Mac.
- In Windows high contrast, the focus ring on the delete button of a
  confirmation takes the system's highlight colour. It kept the style's own
  colour there.

### Security

- Three packages used while the reader is built and tested are updated for
  published advisories: `brace-expansion` (to 2.1.7 and 5.0.12),
  `serialize-javascript` (to 7.1.2) and `fast-uri` (to 3.1.8). None of them is
  part of the reader as it is served.

## [0.1.0-preview.6] - 2026-10-02

The sixth preview makes room on a small phone, upright and on its side: the
menus step aside while you read, write or arrange a board. It also adds a
fourth column width, Full, and fixes the text moving when Tab is pressed
along the reading bar.

For reviewers, new texts in every language: the fourth column width in
Settings; the three buttons that show and hide a pane's menus, which a screen
reader says and the screen does not show; the switch for them in Settings;
and one sentence in Help, under Finding a passage. They are listed in
`docs/plans/reader-i18n/README.md`.

### Added

- On a small screen the menus step aside while you read. Scrolling on through
  a chapter sends the reading bar and the search box away and leaves the
  chapter title; scrolling back a little, reaching the top, or the button at
  the end of the title brings them back. A note does the same with its picker
  row and the Notes/Canvas tabs, and a board with its bar and the tabs when
  you start to pan, drag a card or pinch. On an iPhone SE held on its side,
  scripture goes from 164 to 286 px of the screen's 375, a note's text from
  about 30 to 126, and a board from 130 to 240; upright, of 667, from 406 to
  578, about 175 to 346, and 348 to 509. The menus are never removed: they
  stay reachable by keyboard and by a screen reader, and moving focus into
  them shows them.
- **On a small screen, hide the menus while reading** in Settings, on by
  default. Off, the menus move only when their button is pressed.
- A fourth column width in Settings: **Full**. The chapter fills its pane
  instead of keeping to a centred column, which shows most when the Bible is
  maximized on a wide screen. Narrow, Normal and Wide are unchanged, and Normal
  is still the default. Under Full, a verse's actions open at the start of the
  verse rather than in the middle of the pane.

### Changed

- On a phone the storage notice sits at the top of the Bible pane and scrolls
  away with the chapter, instead of staying pinned above it.
- On a phone a board's name and its zoom buttons are in a strip of their own
  under the board's bar, where they stay while the bar is away.

### Fixed

- Pressing Tab along the reading bar moved the text back by most of a screen
  each time, until the chapter was at its top. The text now stays where it is.
- A verse reached with the Tab key could come to rest under the pinned chapter
  title, 37px of it covered. The title's height now counts in where focus
  comes to rest.
- On a short board, a card's Move and Size panel could leave the board's frame
  when its card was reached by keyboard or by a screen reader, which scroll
  the frame. Such a scroll now moves the view instead, and the panel is never
  taller than the board.

## [0.1.0-preview.5] - 2026-09-29

The fifth preview adds two reading switches, so a chapter can be read as
running prose without verse numbers.

For reviewers, three new texts in every language: the two switches in
Settings and one sentence about them in Help, under Marks. They are listed in
`docs/plans/reader-i18n/README.md`.

### Added

- Two reading switches in Settings: **Start each verse on a new line** and
  **Show verse numbers**. Off, a chapter reads as running prose without
  numbers, closer to how it was first written. They change only how the
  chapter looks: pressing a sentence still picks the verse it belongs to, and
  highlighting, quoting, linking and the canvas work as before. Japanese and
  Chinese run their verses together without a space; a comparison keeps its
  rows and numbers.

## [0.1.0-preview.4] - 2026-09-27

The fourth preview. The reader gains eight styles, each light and dark and
chosen from tiles that show them, and a round of fixes found by using it: a
tapped link in a note now opens on a phone or tablet, a long title is shown
whole, and the canvas bar is shorter beside the Bible. It also gets proper
icons for a phone's home screen.

For reviewers, a few new words in every language: Style, Light or dark, and
the canvas bar's More. They are listed in `docs/plans/reader-i18n/README.md`.

**Try it:** <https://alanroman117.github.io/Scriptura/>

### Added

- **App icons for phones.** Adding the reader to an iPhone's home screen shows its icon, and Android gets a maskable icon whose artwork survives any launcher shape.
- **Styles.** Settings → Reading & display now offers a style, chosen from tiles that each show that style, and, separately, light or dark. Five styles are new, each with a light and a dark palette: **Vellum** (an illuminated page, with rubric-red verse numbers and small-capital titles), **Emerald** (deep green on a jade-tinted page), **Slate** (cool, flat and exact), **Nocturne** (ink-blue night with gold; navy by day) and **Ember** (amber on true black for reading in the dark). Sepia gains a dark version. A theme chosen before this carries over.
- **Design tokens.** Every colour, corner, shadow and type size in the reader comes from a token, in three tiers: palettes, fills derived from them, and style (corners, depth, type, the reading face). A style can change all of them.

### Changed

- **A shorter canvas bar beside the Bible.** Add note, Add to note, Delete board and the pan buttons fold behind **More** there, giving the board a row back; maximized, they sit in the bar as before.
- **Classic, refreshed.** Rounder corners, softer and warmer shadows, a slightly tighter chapter title. The colours barely move.
- **High contrast** keeps its colours and gains 2px control edges; it drops shadows and the blur behind the sticky bars.
- The contrast test now measures every fill the reader draws, evaluated from its formula, in every style and polarity: 944 pairs.
- Every style is tested in every appearance: following the device, and pinned light and dark on a device set to the opposite, under axe and on the phone's layout gates.
- `npm run dev:api` runs the packages from their sources, subpaths included, so it needs no build and reloads on any edit.

### Fixed

- **A long note title or board name is shown whole.** Its field wraps and grows, where it used to scroll the title out of sight. And typing a long board name no longer pushes the buttons beside it along the bar.
- **A tapped link in a note now opens its passage** on a phone or tablet. A touch screen has no Ctrl or ⌘, so a tap only put the cursor in the link and raised the keyboard (found on an iPad). A tap on a link the note is showing now opens it; on the line being edited, a tap still places the cursor so the link can be changed.
- The chapter title's book name, and the names in the book picker, now carry their Bible's language: a screen reader speaks them in its voice, and a Japanese or Chinese name no longer takes a style's Latin letter-spacing (Vellum, Nocturne).
- Secondary text on hovered rows, pressed buttons and tags fell just under the 7:1 AAA ratio in the light, dark and sepia themes. It is darker in light and sepia, lighter in dark.
- The number of the verse being acted on fell under 7:1 on its blue wash. It is now drawn in ink, as a highlighted verse's number is.
- In dark, the accent on its own tint (a link in a previewed note) was 6.5:1. The dark accent is lighter, and a hovered link reads in ink.

## [0.1.0-preview.3] - 2026-09-22

The third preview. Notes take shape as they are written, and the canvas moves
beside the Bible, sharing a pane with the notes. The interface gains a few new
words in every language, for the reviewers to check: the note editor setting,
the Notes and Canvas tabs, and the Canvas button on search results.

**Try it:** <https://alanroman117.github.io/Scriptura/>

### Added

- **Notes take shape as they are written.** Markdown is drawn as it is typed, the way Obsidian's live preview works: a `## ` line becomes a heading, `**word**` turns bold, a quote gets its rule and an embedded board is drawn in place. A line's symbols come back while the cursor is on it, for editing. Ctrl or ⌘ + click follows a `[[link]]`. Built without an editor library.
- **Settings → Note editor → Plain text** keeps the Markdown source in a plain text box, for anyone who prefers it or whose keyboard or screen reader copes badly with the live editor. **Preview** now appears only there; in the live editor the note is already drawn.
- **The canvas beside the Bible.** The board now shares the pane beside the text with the notes: two tabs, Notes and Canvas, switch between them, and either can fill the window. Building a diagram no longer means leaving the Bible, and a note and a board are one click apart. Following a card's verse brings the Bible back beside the board. On a phone the tabs sit in the notes sheet.
- **Search results onto the board.** Every search result has a Canvas button beside its `+`, in the suggestions and in the full results, which puts the verse on the open board.
- **Right-to-left lines in notes.** Each line takes its direction from its own text, so a Hebrew or Arabic line (a quoted Hebrew word, say) runs right to left beside English.

### Fixed

- The focus ring around the note and its title no longer covers the cursor at the start of a line: both have room inside their edge.
- With the notes or the board maximized, the page kept no main landmark and no level-1 heading; the maximized pane now carries both.
- Undo after a formatting button now undoes the formatting. The plain text box lost its undo history whenever a button changed the note; the live editor keeps its own.

### Changed

- `@types/node` 24.13.3 → 24.13.4 (Dependabot, #12): type definitions only, still Node 24.

## [0.1.0-preview.2] - 2026-09-17

The second preview. It adds three Bibles and the three interface languages
that go with them, so the reader again speaks every language it holds a Bible
in — and the reviewers for Portuguese and Chinese have something to review.

**Try it:** <https://alanroman117.github.io/Scriptura/>

### Added

- **Three more Bibles, in two new languages.** The Chinese Union Version of 1919 in both scripts (`cuvs` simplified, `cuvt` traditional) and the Brazilian **Bíblia Livre** (`blivre`), all from eBible. Chinese scripture gets its own font stacks, by script, so characters shared with Japanese are drawn the way Chinese readers write them.
- **CC BY 4.0** joins the licences the project accepts. Bíblia Livre is the first text under it, and it shows its attribution beside the text, as the Spanish VBL does.
- **Three more interface languages**, so the reader again speaks every language it holds a Bible in: **Português (Brasil)**, **中文（简体）** and **中文（繁體）**. The browser chooses, or Settings does. Chinese is chosen by script — a browser reporting Taiwan, Hong Kong or Macau gets Traditional — and the two Chinese catalogs are separate texts rather than a character conversion, because Taiwan and the mainland use different words for the same things. A reader in Chinese is offered both Bibles, their own script first.
- **A correction form for each new language** (`.github/ISSUE_TEMPLATE/translation-pt.yml`, `-zh-hans.yml`, `-zh-hant.yml`), written in it, linked from the preview notice and from Help.

### Notes

- **No Korean Bible yet, and the reason is written down.** The texts offered as "Korean Bible 1910" by eBible and CrossWire are the 개역한글판 of 1952/1961: public domain in Korea since 2012, and restored in the United States by the URAA until 2056 — the same trap as the Japanese Kougo text. `docs/translations-status.md` shows the verse-by-verse check, and the validator now refuses it.
- The interface and the library now name the same seven languages again. The test that names any Bible language still waiting for an interface passes with nothing to name, and stays in place for the next one.

## [0.1.0-preview.1] - 2026-09-17

The first release. It is a preview for the people reviewing the reader's
interface in Spanish, French and Japanese.

**Try it:** <https://alanroman117.github.io/Scriptura/>

### Added

- **Eleven Bible translations** in one canonical JSON format, each with a verified licence:
  - English: King James Version, World English Bible, Berean Standard Bible, American Standard Version and Young's Literal Translation.
  - Spanish: Reina Valera 1909 and Versión Biblia Libre.
  - French: Louis Segond 1910, Bible Ostervald and Bible Martin.
  - Japanese: 文語訳聖書 (Classical).

  All are in the public domain except Versión Biblia Libre (CC BY-SA 4.0).
- **TypeScript packages:**
  - `@scriptura/core` loads translations and resolves book names in any of their languages.
  - `@scriptura/search` and `@scriptura/compare` search and compare them.
  - `@scriptura/validate` checks the data.
  - `@scriptura/api` is a REST router with no framework.

  A static build of the same API gives identical JSON.
- **The reader**, a web app that keeps everything on the device and works offline:
  - reading, searching and comparing translations, each downloaded when wanted;
  - notes in Markdown, with quotes of and links to passages;
  - colour collections of marked verses;
  - boards that lay verses and notes out as cards;
  - export to a zip of Markdown files;
  - optional tools for AI assistants (WebMCP), which can only propose changes.
- **Four interface languages:** English (United States), Spanish (Mexico), French (France) and Japanese. The reader follows the browser's language, and Settings can change it.
- **Accessibility.** The reader's interface aims at WCAG 2.2 Level AAA. Automated checks cover it on every change.
- **Asking before deleting.** Deleting a note or board, and removing a card, mark or translation, first asks in a dialog that names what will go.
- **The preview site** on GitHub Pages. It shows a link for reporting a translation correction, and each language has its own issue form.

### Not yet done

- **Native review** of the Spanish, French and Japanese interface text. This preview exists for it.
- **Checks by hand** on real phones, with screen readers, and in Windows high-contrast mode.
- **Planned, not built:** GraphQL, the hosted JSON API and the AWS deployment.

[0.1.0-preview.24]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.24
[0.1.0-preview.23]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.23
[0.1.0-preview.22]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.22
[0.1.0-preview.21]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.21
[0.1.0-preview.20]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.20
[0.1.0-preview.19]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.19
[0.1.0-preview.18]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.18
[0.1.0-preview.17]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.17
[0.1.0-preview.16]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.16
[0.1.0-preview.15]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.15
[0.1.0-preview.14]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.14
[0.1.0-preview.13]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.13
[0.1.0-preview.12]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.12
[0.1.0-preview.11]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.11
[0.1.0-preview.10]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.10
[0.1.0-preview.9]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.9
[0.1.0-preview.8]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.8
[0.1.0-preview.7]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.7
[0.1.0-preview.6]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.6
[0.1.0-preview.5]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.5
[0.1.0-preview.4]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.4
[0.1.0-preview.3]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.3
[0.1.0-preview.2]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.2
[0.1.0-preview.1]: https://github.com/AlanRoman117/Scriptura/releases/tag/v0.1.0-preview.1
