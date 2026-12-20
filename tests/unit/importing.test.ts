import { BACKUP_FILE, toBackup } from '../../apps/reader/src/lib/backup';
import { exportNotes } from '../../apps/reader/src/lib/export';
import {
  IMPORT_LIMITS,
  cleanText,
  collectImport,
  planImport,
  wantedInZip,
  type Incoming,
} from '../../apps/reader/src/lib/importing';
import { ImportError } from '../../apps/reader/src/lib/import-error';
import type { Board } from '../../apps/reader/src/lib/canvas';
import type { Highlight, Note } from '../../apps/reader/src/lib/notes';
import { entries } from './helpers/zip-entries';

const NOW = Date.UTC(2026, 11, 19, 12);
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const books = new Map([
  ['john', 21],
  ['genesis', 50],
]);

const EARLIEST = Date.UTC(2020, 0, 1);
const FORMAT = { format: 'scriptura-backup', version: 1 };
const backupText = (extra: Record<string, unknown>) => JSON.stringify({ ...FORMAT, ...extra });
const collect = (extra: Record<string, unknown>) =>
  collectImport([{ name: BACKUP_FILE, text: backupText(extra) }], books, { now: NOW });
const note = (over: Record<string, unknown> = {}) => ({ id: A, title: 'T', body: 'b', created: NOW - 2, updated: NOW - 1, ...over });
const hl = (over: Record<string, unknown> = {}) => ({
  id: 'x', translation: 'kjv', book_slug: 'john', chapter: 3, verse: 16, color: 'amber', created: NOW - 1, ...over,
});
const board = (over: Record<string, unknown> = {}) => ({
  id: C, name: 'B', nodes: [], edges: [], created: NOW - 2, updated: NOW - 1, ...over,
});
const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof ImportError ? e.code : `other:${String(e)}`;
  }
  return undefined;
};

describe('a loose .md picked beside a backup', () => {
  test('is listed as with-export, and other files stay not-markdown', () => {
    const got = collectImport(
      [
        { name: BACKUP_FILE, text: backupText({ notes: [note()] }) },
        { name: 'loose.md', text: '# Loose' },
        { name: 'cover.png', text: '' },
      ],
      books,
      { now: NOW }
    );
    expect(got.skipped).toEqual([
      { kind: 'file', ref: 'loose.md', reason: 'with-export' },
      { kind: 'file', ref: 'cover.png', reason: 'not-markdown' },
    ]);
  });
});

describe('whole-file refusals', () => {
  test('invalid JSON', () => {
    expect(code(() => collectImport([{ name: BACKUP_FILE, text: '{nope' }], books))).toBe('bad-json');
  });
  test('JSON that is not a backup', () => {
    expect(code(() => collectImport([{ name: BACKUP_FILE, text: '{"format":"other","version":1}' }], books))).toBe('not-a-backup');
    expect(code(() => collectImport([{ name: BACKUP_FILE, text: '[1,2]' }], books))).toBe('not-a-backup');
    expect(code(() => collectImport([{ name: BACKUP_FILE, text: '{"format":"scriptura-backup"}' }], books))).toBe('not-a-backup');
  });
  test('a newer version', () => {
    expect(code(() => collect({ version: 2, notes: [note()] }))).toBe('newer-backup');
  });
  test('nothing to import', () => {
    expect(code(() => collect({}))).toBe('nothing-to-import');
    expect(code(() => collect({ notes: [{ id: 'bad' }] }))).toBe('nothing-to-import');
    expect(code(() => collectImport([], books))).toBe('nothing-to-import');
    expect(code(() => collectImport([{ name: 'a.txt', text: 'x' }], books))).toBe('nothing-to-import');
  });
});

describe('notes', () => {
  test('are rebuilt field by field, with id lower-cased and no extra keys', () => {
    const got = collect({ notes: [note({ id: A.toUpperCase(), extra: 1, constructor: 'x' })] });
    expect(got.notes).toEqual([{ id: A, title: 'T', body: 'b', created: NOW - 2, updated: NOW - 1 }]);
    expect(Object.keys(got.notes[0]).sort()).toEqual(['body', 'created', 'id', 'title', 'updated']);
  });
  test('bad id, wrong types and length limits are skipped with their reason', () => {
    const got = collect({
      notes: [
        note({ id: 'nope' }),
        note({ id: B, title: 5 }),
        note({ id: C, body: 'x'.repeat(IMPORT_LIMITS.bodyChars + 1) }),
        note({ id: D, title: 'x'.repeat(IMPORT_LIMITS.titleChars + 1) }),
        'string',
        note({ id: '55555555-5555-4555-8555-555555555555' }),
      ],
    });
    expect(got.notes).toHaveLength(1);
    expect(got.skipped.map((s) => s.reason)).toEqual(['bad-id', 'bad-record', 'too-long', 'too-long', 'bad-record']);
    expect(got.skipped.every((s) => s.kind === 'note')).toBe(true);
  });
  test('a duplicate id keeps the first', () => {
    const got = collect({ notes: [note({ title: 'one' }), note({ title: 'two' })] });
    expect(got.notes.map((n) => n.title)).toEqual(['one']);
    expect(got.skipped).toEqual([{ kind: 'note', ref: A, reason: 'bad-record' }]);
  });
  test('timestamps are repaired, not skipped', () => {
    const got = collect({
      notes: [
        note({ id: A, created: 5, updated: 6 }),
        note({ id: B, created: 'x', updated: NOW - 100 }),
        note({ id: C, created: NOW - 50, updated: NOW + 10 * 86400000 }),
        note({ id: D, created: NaN, updated: null }),
      ],
    });
    expect(got.skipped).toEqual([]);
    expect(got.notes[0]).toMatchObject({ created: EARLIEST, updated: EARLIEST });
    expect(got.notes[1]).toMatchObject({ created: NOW - 100, updated: NOW - 100 });
    expect(got.notes[2]).toMatchObject({ created: NOW - 50, updated: NOW });
    expect(got.notes[3]).toMatchObject({ created: EARLIEST, updated: EARLIEST });
  });
  test('a record with no valid stamp at all gets the same fallback every time, so a re-import adds nothing', () => {
    const bad = { notes: [note({ created: 'x', updated: null })], boards: [board({ created: -1, updated: 'y' })] };
    const first = collectImport([{ name: BACKUP_FILE, text: backupText(bad) }], books, { now: NOW });
    const later = collectImport([{ name: BACKUP_FILE, text: backupText(bad) }], books, { now: NOW + 5 * 60000 });
    expect(later.notes).toEqual(first.notes);
    expect(later.boards).toEqual(first.boards);
    expect(first.boards[0]).toMatchObject({ created: EARLIEST, updated: EARLIEST });
    // And the device that took the first import sees the second as unchanged.
    const device = { notes: first.notes, boards: first.boards, highlights: [], colorLabels: {} };
    const plan = planImport(device, later, books);
    expect(plan.notes).toMatchObject({ add: [], copies: [], unchanged: 1 });
    expect(plan.boards).toMatchObject({ add: [], copies: [], unchanged: 1 });
  });
  test('text is sanitised: BOM, line ends, control characters, NFC titles', () => {
    const got = collect({
      notes: [note({ title: 'Cafe\u0301\u0007\n', body: '\uFEFFa\r\nb\rc\u0000d\te\u200bf' })],
    });
    expect(got.notes[0].title).toBe('Caf\u00e9 ');
    expect(got.notes[0].body).toBe('a\nb\ncd\te\u200bf');
    expect(cleanText('x\uD800y')).toBe('xy');
  });
  test('over the limit: the first N are kept and the rest counted once', () => {
    const ids = Array.from({ length: IMPORT_LIMITS.notes + 3 }, (_, i) =>
      note({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` })
    );
    const got = collect({ notes: ids });
    expect(got.notes).toHaveLength(IMPORT_LIMITS.notes);
    expect(got.skipped).toEqual([{ kind: 'note', ref: '+3', reason: 'over-limit' }]);
  });
});

describe('highlights', () => {
  test('are checked against the open Bible and the id is recomputed', () => {
    const got = collect({
      highlights: [
        hl({ id: 'evil:1:1' }),
        hl({ book_slug: 'nowhere' }),
        hl({ chapter: 22 }),
        hl({ chapter: 0 }),
        hl({ verse: 201 }),
        hl({ verse: 1.5 }),
        hl({ color: 'pink' }),
        hl({ translation: '' }),
        hl({ translation: 'KJV!' }),
        hl({ book_slug: 'genesis', chapter: 50, verse: 26, created: 1 }),
      ],
    });
    expect(got.highlights).toEqual([
      { id: 'john:3:16', translation: 'kjv', book_slug: 'john', chapter: 3, verse: 16, color: 'amber', created: NOW - 1 },
      expect.objectContaining({ id: 'genesis:50:26', created: NOW }),
    ]);
    expect(got.skipped.map((s) => s.reason)).toEqual([
      'unknown-book', 'out-of-range', 'out-of-range', 'out-of-range', 'bad-record', 'unknown-colour', 'bad-record', 'bad-record',
    ]);
  });
  test('the same passage twice keeps the first', () => {
    const got = collect({ highlights: [hl({ color: 'rose' }), hl({ color: 'sky', id: 'whatever' })] });
    expect(got.highlights.map((h) => h.color)).toEqual(['rose']);
  });
});

describe('colour labels', () => {
  test('only the five colours, trimmed strings of at most 100 characters', () => {
    const got = collect({
      colorLabels: { amber: '  Promises  ', rose: 'x'.repeat(101), sky: 5, pink: 'no', mint: '   ', violet: 'Cafe\u0301' },
      notes: [note()],
    });
    expect(got.colorLabels).toEqual({ amber: 'Promises', violet: 'Caf\u00e9' });
    expect(got.skipped).toEqual([
      { kind: 'label', ref: 'rose', reason: 'too-long' },
      { kind: 'label', ref: 'sky', reason: 'bad-record' },
      { kind: 'label', ref: 'pink', reason: 'unknown-colour' },
    ]);
  });
});

describe('boards', () => {
  const verse = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'verse', x: 1, y: 2, book_slug: 'john', chapter: 3, verse: 16, ...over });

  test('a good board keeps positions, sizes, colours and edges', () => {
    const b = board({
      nodes: [verse('a', { w: 300, h: 200, color: 'mint', endVerse: 18, translation: 'kjv' }), { id: 'b', kind: 'note', x: -5.5, y: 0, noteId: B.toUpperCase() }],
      edges: [{ id: 'e', from: 'a', to: 'b', label: 'L' }],
    });
    const got = collect({ boards: [b] }).boards[0];
    expect(got.nodes[0]).toEqual(verse('a', { w: 300, h: 200, color: 'mint', endVerse: 18, translation: 'kjv' }));
    expect(got.nodes[1]).toEqual({ id: 'b', kind: 'note', x: -5.5, y: 0, noteId: B });
    expect(got.edges).toEqual([{ id: 'e', from: 'a', to: 'b', label: 'L' }]);
  });
  test('a bad id or name skips the board', () => {
    const got = collect({ boards: [board({ id: 'x' }), board({ id: D, name: 3 }), board({ id: B, name: 'y'.repeat(IMPORT_LIMITS.titleChars + 1) }), board()] });
    expect(got.boards).toHaveLength(1);
    expect(got.skipped.map((s) => s.reason)).toEqual(['bad-id', 'bad-record', 'too-long']);
  });
  test('a failing node is dropped with its edges; edges to nowhere are pruned', () => {
    const b = board({
      nodes: [
        verse('ok'),
        verse('', {}),
        verse('dup'),
        verse('dup'),
        verse('far', { x: 1e7 }),
        verse('nan', { y: 'z' }),
        verse('badbook', { book_slug: 'zz' }),
        verse('badch', { chapter: 99 }),
        verse('badend', { endVerse: 2 }),
        verse('bigw', { w: 1e6 }),
        verse('negh', { h: -1 }),
        verse('colour', { color: 'pink' }),
        verse('trans', { translation: 'A B' }),
        { id: 'nid', kind: 'note', x: 0, y: 0, noteId: 'nope' },
        { id: 'kind', kind: 'image', x: 0, y: 0 },
        { id: 'txt', kind: 'text', x: 0, y: 0, text: 'x'.repeat(IMPORT_LIMITS.bodyChars + 1) },
        { id: 'ttl', kind: 'text', x: 0, y: 0, title: 'x'.repeat(IMPORT_LIMITS.titleChars + 1) },
        'junk',
      ],
      edges: [
        { id: 'e1', from: 'ok', to: 'dup' },
        { id: 'e2', from: 'ok', to: 'far' },
        { id: 'e3', from: 'ghost', to: 'ok' },
        { id: 'e4', from: 'ok', to: 'ok', label: 'z'.repeat(IMPORT_LIMITS.titleChars + 1) },
        { id: 'e1', from: 'dup', to: 'ok' },
        { from: 'ok', to: 'dup' },
        7,
      ],
    });
    const got = collect({ boards: [b] }).boards[0];
    // A bad size or colour only loses the field; the card stays.
    expect(got.nodes.map((n) => n.id)).toEqual(['ok', 'dup', 'bigw', 'negh', 'colour']);
    expect(got.nodes[2]).not.toHaveProperty('w');
    expect(got.nodes[3]).not.toHaveProperty('h');
    expect(got.nodes[4]).not.toHaveProperty('color');
    expect(got.edges).toHaveLength(3);
    expect(collect({ boards: [b] }).skipped).toEqual([{ kind: 'board', ref: C, reason: 'bad-record' }]);
    expect(got.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['ok>dup', 'dup>ok', 'ok>dup']);
    expect(new Set(got.edges.map((e) => e.id)).size).toBe(3);
  });
  test('over the node and edge limits', () => {
    const nodes = Array.from({ length: IMPORT_LIMITS.boardNodes + 2 }, (_, i) => ({ id: `n${i}`, kind: 'text', x: 0, y: 0 }));
    const got = collect({ boards: [board({ nodes })] });
    expect(got.boards[0].nodes).toHaveLength(IMPORT_LIMITS.boardNodes);
    expect(got.skipped).toEqual([{ kind: 'board', ref: `${C}/nodes +2`, reason: 'over-limit' }]);
  });
  test('over the board limit', () => {
    const many = Array.from({ length: IMPORT_LIMITS.boards + 1 }, (_, i) => board({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }));
    const got = collect({ boards: many });
    expect(got.boards).toHaveLength(IMPORT_LIMITS.boards);
    expect(got.skipped).toEqual([{ kind: 'board', ref: '+1', reason: 'over-limit' }]);
  });
});

describe('hostile JSON', () => {
  const probe = ({} as Record<string, unknown>);
  const clean = () => {
    expect(probe.polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
  };

  test('__proto__ at the top level, in notes, nodes, labels and highlights never reaches an object', () => {
    const text =
      '{"format":"scriptura-backup","version":1,"__proto__":{"polluted":true},' +
      `"notes":[{"id":"${A}","title":"t","body":"b","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":1}],` +
      `"boards":[{"id":"${C}","name":"n","__proto__":{"polluted":true},"nodes":[{"id":"a","kind":"text","x":0,"y":0,"__proto__":{"polluted":true},"constructor":"c"}],"edges":[{"from":"a","to":"a","__proto__":{"polluted":true}}]}],` +
      '"highlights":[{"book_slug":"john","chapter":3,"verse":16,"color":"amber","translation":"kjv","__proto__":{"polluted":true}}],' +
      '"colorLabels":{"__proto__":{"polluted":true},"constructor":"x","amber":"ok"}}';
    const got = collectImport([{ name: BACKUP_FILE, text }], books, { now: NOW });
    clean();
    expect(Object.keys(got.notes[0]).sort()).toEqual(['body', 'created', 'id', 'title', 'updated']);
    expect(Object.keys(got.boards[0]).sort()).toEqual(['created', 'edges', 'id', 'name', 'nodes', 'updated']);
    expect(Object.keys(got.boards[0].nodes[0]).sort()).toEqual(['id', 'kind', 'x', 'y']);
    expect(Object.keys(got.boards[0].edges[0]).sort()).toEqual(['from', 'id', 'to']);
    expect(Object.keys(got.highlights[0]).sort()).toEqual(['book_slug', 'chapter', 'color', 'created', 'id', 'translation', 'verse']);
    expect(got.colorLabels).toEqual({ amber: 'ok' });
    expect(got.skipped.map((s) => s.ref).sort()).toEqual(['__proto__', 'constructor']);
    clean();
    const plan = planImport({ notes: [], boards: [], highlights: [], colorLabels: {} }, got, books);
    expect(Object.keys(plan.notes.add[0])).not.toContain('__proto__');
    clean();
  });

  test('a top-level __proto__ file is not a backup, and nothing is polluted', () => {
    expect(code(() => collectImport([{ name: BACKUP_FILE, text: '{"__proto__":{"polluted":true}}' }], books))).toBe('not-a-backup');
    clean();
  });

  test('a notes list that is not a list is reported and read as empty', () => {
    const got = collect({ notes: 'x', highlights: [hl()] });
    expect(got.notes).toEqual([]);
    expect(got.skipped).toEqual([{ kind: 'file', ref: 'notes', reason: 'bad-record' }]);
  });
});

describe('Markdown', () => {
  const mk = (id: string, title: string, body: string, updated: number): Note => ({ id, title, body, created: updated, updated });

  test('inverts the export exactly, for titled and untitled notes', async () => {
    const out: Note[] = [
      mk(A, 'Plain', 'one\n\ntwo', NOW - 1000),
      mk(B, '', 'untitled body', NOW - 2000),
      mk(C, 'Caf\u00e9 \u7d04\u7ff0 \ud83d\ude00', 'a\n\n\n\nb  \nc \n\n', NOW - 3000),
      mk(D, '  spaced title  ', '', NOW - 4000),
      mk('55555555-5555-4555-8555-555555555555', 'Marker in body', 'x\n\n<!-- scriptura:note ' + A + ' updated:2026-01-01T00:00:00.000Z -->\n\n# Not a title\ny', NOW - 5000),
      mk('66666666-6666-4666-8666-666666666666', 'Heading body', '# another heading\ntext', NOW - 6000),
    ];
    const files = (await entries(exportNotes(out))).filter((e) => e.name !== BACKUP_FILE && e.name.startsWith('notes/'));
    // Read as an old export: without the backup.
    const incoming = collectImport(files, books, { now: NOW });
    expect(incoming.source).toBe('export-markdown');
    expect(incoming.skipped).toEqual([]);
    const byId = new Map(incoming.notes.map((n) => [n.id, n]));
    for (const n of out) expect(byId.get(n.id)).toEqual(n);
  });

  test('CRLF in a body comes back as LF, everything else equal', async () => {
    const n = mk(A, 'Win', 'a\r\nb\r\n\r\nc', NOW - 1);
    const files = (await entries(exportNotes([n]))).filter((e) => e.name.startsWith('notes/'));
    const got = collectImport(files, books, { now: NOW }).notes[0];
    expect(got).toEqual({ ...n, body: 'a\nb\n\nc' });
  });

  test('a CRLF file written by another tool reads the same as an LF one', () => {
    const lf = `# T\n\n<!-- scriptura:note ${A} updated:${new Date(NOW).toISOString()} -->\n\nb\n`;
    const a = collectImport([{ name: `notes/T.md`, text: lf }], books, { now: NOW });
    const b = collectImport([{ name: `notes/T.md`, text: '\uFEFF' + lf.replace(/\n/g, '\r\n') }], books, { now: NOW });
    expect(b.notes).toEqual(a.notes);
  });

  test('the untitled word is not a title: the file name decides', () => {
    const text = `# Sin t\u00edtulo\n\n<!-- scriptura:note ${A} updated:${new Date(NOW).toISOString()} -->\n\nbody\n`;
    expect(collectImport([{ name: `notes/${A}.md`, text }], books, { now: NOW, untitledWords: ['Sin t\u00edtulo'] }).notes[0].title).toBe('');
    // Not a known untitled word: the heading is the title, whatever the file is called.
    expect(collectImport([{ name: `notes/${A}.md`, text }], books, { now: NOW }).notes[0].title).toBe('Sin t\u00edtulo');
    expect(collectImport([{ name: `notes/Other.md`, text }], books, { now: NOW }).notes[0].title).toBe('Sin t\u00edtulo');
  });

  test('plain Markdown: each file is a new note with a fresh id', () => {
    let n = 0;
    const newId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const got = collectImport(
      [
        { name: 'Sermon notes.md', text: '# Heading title\n\nbody here\n' },
        { name: 'folder/No Heading.md', text: 'just text\nmore\n' },
        { name: 'x.md', text: '' },
      ],
      books,
      { now: NOW, newId }
    );
    expect(got.source).toBe('markdown');
    expect(got.notes).toEqual([
      { id: '00000000-0000-4000-8000-000000000001', title: 'Heading title', body: 'body here', created: NOW, updated: NOW },
      { id: '00000000-0000-4000-8000-000000000002', title: 'No Heading', body: 'just text\nmore', created: NOW, updated: NOW },
      { id: '00000000-0000-4000-8000-000000000003', title: 'x', body: '', created: NOW, updated: NOW },
    ]);
  });

  test('a marker with a bad id or date is just a plain file', () => {
    const text = `# T\n\n<!-- scriptura:note not-a-uuid-not-a-uuid-not-a-uuid-xxxx updated:nope -->\n\nb\n`;
    const got = collectImport([{ name: 'T.md', text }], books, { now: NOW });
    expect(got.source).toBe('markdown');
    expect(got.notes[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('an old export: board files are skipped and counted, other files are not markdown', () => {
    const stamp = new Date(NOW).toISOString();
    const got = collectImport(
      [
        { name: 'notes/T.md', text: `# T\n\n<!-- scriptura:note ${A} updated:${stamp} -->\n\nb\n` },
        { name: 'boards/Map.md', text: '# Map\n\n- John 3:16\n' },
        { name: 'photo.png', text: 'x' },
      ],
      books,
      { now: NOW }
    );
    expect(got.notes).toHaveLength(1);
    expect(got.skipped).toEqual([
      { kind: 'board', ref: 'boards/Map.md', reason: 'board-without-data' },
      { kind: 'file', ref: 'photo.png', reason: 'not-markdown' },
    ]);
  });

  test('a note too long or a title too long is skipped, not truncated', () => {
    const got = collectImport(
      [
        { name: 'a.md', text: '# ok\n\nfine' },
        { name: 'b.md', text: 'x'.repeat(IMPORT_LIMITS.bodyChars + 1) },
        { name: 'c.md', text: '# ' + 'y'.repeat(IMPORT_LIMITS.titleChars + 1) + '\n\nz' },
      ],
      books,
      { now: NOW }
    );
    // The body too long is skipped; a heading too long stays in the body and the file name titles it.
    expect(got.notes).toHaveLength(2);
    expect(got.notes[1].title).toBe('c');
    expect(got.notes[1].body.startsWith('# yyy')).toBe(true);
    expect(got.skipped.map((s) => s.reason)).toEqual(['too-long']);
  });

  test('a scriptura.json wins over the Markdown beside it', async () => {
    const files = await entries(exportNotes([mk(A, 'T', 'b', NOW - 1)]));
    expect(collectImport(files, books, { now: NOW }).source).toBe('backup');
  });
});

describe('wantedInZip', () => {
  const yes = [
    'scriptura.json',
    'export/scriptura.json',
    'notes/T.md',
    'notes/caf\u00e9 (2).md',
    'scriptura-notes-2026/notes/T.md',
    'boards/Map.md',
    'x/boards/Map.md',
    'notes/a..b.md',
  ];
  const no = [
    '',
    'notes/',
    'notes',
    'T.md',
    'readme.md',
    'notes/T.txt',
    'notes/.md',
    'notes/sub/T.md',
    'a/b/notes/T.md',
    'a/b/scriptura.json',
    '../notes/T.md',
    'notes/../T.md',
    'notes/..',
    './notes/T.md',
    'notes/./T.md',
    'a/../notes/T.md',
    '/notes/T.md',
    '/scriptura.json',
    'notes\\T.md',
    '..\\notes\\T.md',
    'C:/notes/T.md',
    'C:notes/T.md',
    'c:\\scriptura.json',
    'notes/T\u0000.md',
    'scriptura.json\u0000',
    'notes//T.md',
    '__MACOSX/notes/._T.md',
    '__MACOSX/scriptura.json',
    'notes/._T.md',
    'Scriptura.json',
    'Notes/T.md',
  ];
  test.each(yes)('accepts %j', (name) => expect(wantedInZip(name)).toBe(true));
  test.each(no)('refuses %j', (name) => expect(wantedInZip(name)).toBe(false));
});

describe('planImport', () => {
  const dev = (over: Partial<Parameters<typeof planImport>[0]> = {}) => ({ notes: [], boards: [], highlights: [], colorLabels: {}, ...over });
  const seq = () => {
    let n = 0;
    return () => `99999999-9999-4999-8999-${String(++n).padStart(12, '0')}`;
  };
  const inc = (over: Partial<Incoming>): Incoming => ({ notes: [], boards: [], highlights: [], colorLabels: {}, skipped: [], source: 'backup', ...over });
  const n = (id: string, title: string, body: string): Note => ({ id, title, body, created: NOW - 5, updated: NOW - 4 });
  const bd = (id: string, name: string, extra: Partial<Board> = {}): Board => ({ id, name, nodes: [], edges: [], created: NOW - 5, updated: NOW - 4, ...extra });

  test('new ids are added, same content is unchanged, differing content is a copy', () => {
    const plan = planImport(
      dev({ notes: [n(A, 'same', 'x'), n(B, 'mine', 'device')] }),
      inc({ notes: [n(A, 'same', 'x'), n(B, 'mine', 'theirs'), n(C, 'new', 'y')] }),
      books, { newId: seq() }
    );
    expect(plan.notes.unchanged).toBe(1);
    expect(plan.notes.add).toEqual([n(C, 'new', 'y')]);
    expect(plan.notes.copies).toEqual([{ ...n(B, 'mine', 'theirs'), id: '99999999-9999-4999-8999-000000000001' }]);
  });

  test('never overwrites: a copy never takes the id of anything on the device or in the file', () => {
    const taken = '99999999-9999-4999-8999-000000000001';
    const plan = planImport(dev({ notes: [n(A, 'a', '1'), n(taken, 'z', 'z')] }), inc({ notes: [n(A, 'a', '2')] }), books, { newId: seq() });
    expect(plan.notes.copies[0].id).toBe('99999999-9999-4999-8999-000000000002');
  });

  test('board note cards follow a copied note; fences follow a copied board', () => {
    const fence = (id: string) => '```scriptura-board\n' + id + '\n```';
    const incoming = inc({
      notes: [n(A, 'T', 'see\n\n' + fence(C) + '\n\nafter'), n(B, 'Other', 'untouched ' + fence(D))],
      boards: [
        bd(C, 'Board', { nodes: [{ id: 'k', kind: 'note', x: 0, y: 0, noteId: A }, { id: 'v', kind: 'text', x: 1, y: 1, text: 'hi' }] }),
        bd(D, 'Same', { }),
      ],
    });
    const plan = planImport(
      dev({ notes: [n(A, 'T', 'device version')], boards: [bd(C, 'Board', { nodes: [] }), bd(D, 'Same')] }),
      incoming,
      books, { newId: seq() }
    );
    // A is a copy (id 1), C is a copy (id 2), D unchanged, B is added.
    const noteCopy = plan.notes.copies[0];
    const boardCopy = plan.boards.copies[0];
    expect(noteCopy.id).toBe('99999999-9999-4999-8999-000000000001');
    expect(boardCopy.id).toBe('99999999-9999-4999-8999-000000000002');
    expect(noteCopy.body).toBe('see\n\n' + fence(boardCopy.id) + '\n\nafter');
    expect(boardCopy.nodes[0].noteId).toBe(noteCopy.id);
    expect(plan.boards.unchanged).toBe(1);
    // An added note keeps its text, and the fence for a board that was unchanged stays.
    expect(plan.notes.add[0].body).toBe('untouched ' + fence(D));
    // The incoming records are not mutated.
    expect(incoming.notes[0].body).toContain(C);
    expect(incoming.boards[0].nodes[0].noteId).toBe(A);
  });

  test('an added note\'s fence and an added board\'s card are remapped too', () => {
    const fence = (id: string) => '```scriptura-board\n' + id + '\n```';
    const plan = planImport(
      dev({ boards: [bd(C, 'device board')] }),
      inc({ notes: [n(B, 'New', fence(C))], boards: [bd(C, 'their board'), bd(D, 'extra', { nodes: [{ id: 'k', kind: 'note', x: 0, y: 0, noteId: B }] })] }),
      books, { newId: seq() }
    );
    expect(plan.notes.add[0].body).toBe(fence(plan.boards.copies[0].id));
    expect(plan.boards.add[0].nodes[0].noteId).toBe(B);
  });

  test('highlights: new are added, a verse already marked keeps the device colour', () => {
    const h = (book_slug: string, verse: number, color: Highlight['color']): Highlight => ({
      id: `${book_slug}:1:${verse}`, translation: 'kjv', book_slug, chapter: 1, verse, color, created: NOW,
    });
    const plan = planImport(
      dev({ highlights: [h('john', 1, 'amber')] }),
      inc({ highlights: [h('john', 1, 'rose'), h('john', 2, 'sky')] }),
      books
    );
    expect(plan.highlights).toEqual({ add: [h('john', 2, 'sky')], kept: 1 });
  });

  test('colour labels fill only colours the device has not named', () => {
    const plan = planImport(
      dev({ colorLabels: { amber: 'Mine', rose: '  ' } }),
      inc({ colorLabels: { amber: 'Theirs', rose: 'Filled', sky: 'New' } }),
      books
    );
    expect(plan.colorLabels).toEqual({ merged: { amber: 'Mine', rose: 'Filled', sky: 'New' }, added: 2, kept: 1 });
  });

  test('skipped is passed through', () => {
    const skipped = [{ kind: 'file' as const, ref: 'x', reason: 'not-markdown' as const }];
    expect(planImport(dev(), inc({ notes: [n(A, 't', 'b')], skipped }), books).skipped).toBe(skipped);
  });

  test('a full backup imported twice: all added the first time, all unchanged the second', async () => {
    const fence = '```scriptura-board\n' + C + '\n```';
    const source = {
      notes: [n(A, 'one', 'see ' + fence), n(B, '', 'two')],
      boards: [bd(C, 'Map', { nodes: [{ id: 'k', kind: 'note', x: 3, y: 4, noteId: A }] })],
      highlights: [{ id: 'john:3:16', translation: 'kjv', book_slug: 'john', chapter: 3, verse: 16, color: 'amber' as const, created: NOW - 1 }],
      colorLabels: { amber: 'Promises' },
    };
    const files = await entries(exportNotes(source.notes, source.boards, undefined, undefined, undefined, source.highlights, source.colorLabels));
    const incoming = collectImport(files, books, { now: NOW });
    const first = planImport(dev(), incoming, books);
    expect(first.notes.add).toEqual(source.notes);
    expect(first.boards.add).toEqual(source.boards);
    expect(first.highlights.add).toEqual(source.highlights);
    expect(first.colorLabels.merged).toEqual(source.colorLabels);
    expect(first.notes.copies.length + first.boards.copies.length).toBe(0);

    const second = planImport({ notes: first.notes.add, boards: first.boards.add, highlights: first.highlights.add, colorLabels: first.colorLabels.merged }, incoming, books);
    expect(second.notes).toEqual({ add: [], copies: [], unchanged: 2 });
    expect(second.boards).toEqual({ add: [], copies: [], unchanged: 1 });
    expect(second.highlights).toEqual({ add: [], kept: 1 });
    expect(second.colorLabels).toEqual({ merged: { amber: 'Promises' }, added: 0, kept: 1 });
  });

  test('toBackup output reads back through JSON as the same plan input', () => {
    const b = toBackup({ notes: [n(A, 't', 'b')], boards: [], highlights: [], colorLabels: {} }, new Date(NOW));
    const got = collectImport([{ name: BACKUP_FILE, text: JSON.stringify(b) }], books, { now: NOW });
    expect(got.notes).toEqual(b.notes);
  });
});

/* ── Review round: re-import, own backups, caps, fences, picks ───────────── */

describe('review round', () => {
  const fence = (id: string) => '```scriptura-board\n' + id + '\n```';
  const E = '55555555-5555-4555-8555-555555555555';
  type Device = Parameters<typeof planImport>[0];
  const seqId = () => {
    let n = 0;
    return () => `99999999-9999-4999-8999-${String(++n).padStart(12, '0')}`;
  };
  const merge = (d: Device, p: ReturnType<typeof planImport>): Device => ({
    notes: [...d.notes, ...p.notes.add, ...p.notes.copies],
    boards: [...d.boards, ...p.boards.add, ...p.boards.copies],
    highlights: [...d.highlights, ...p.highlights.add],
    colorLabels: p.colorLabels.merged,
  });
  const empty = (): Device => ({ notes: [], boards: [], highlights: [], colorLabels: {} });

  test('B1: a conflicting file imported three times adds its copies once (backup)', () => {
    const file = JSON.stringify({
      ...FORMAT,
      notes: [{ id: A, title: 'T', body: 'theirs\n\n' + fence(C), created: NOW - 9, updated: NOW - 8 }],
      boards: [{ id: C, name: 'B', nodes: [{ id: 'k', kind: 'note', x: 0, y: 0, noteId: A }], edges: [], created: NOW - 9, updated: NOW - 8 }],
    });
    const inc = collectImport([{ name: BACKUP_FILE, text: file }], books, { now: NOW });
    const newId = seqId();
    let device: Device = { ...empty(), notes: [{ id: A, title: 'T', body: 'mine', created: NOW - 9, updated: NOW - 8 }] };
    const counts: number[][] = [];
    for (let round = 1; round <= 3; round++) {
      const p = planImport(device, inc, books, { newId });
      counts.push([p.notes.add.length, p.notes.copies.length, p.notes.unchanged, p.boards.add.length, p.boards.copies.length, p.boards.unchanged]);
      device = merge(device, p);
    }
    expect(counts).toEqual([
      [0, 1, 0, 1, 0, 0],
      [0, 0, 1, 0, 0, 1],
      [0, 0, 1, 0, 0, 1],
    ]);
    expect(device.notes).toHaveLength(2);
    expect(device.boards).toHaveLength(1);
  });

  test('B1: a conflict where the board is copied too settles after one round', () => {
    const inc = collectImport(
      [{ name: BACKUP_FILE, text: backupText({
        notes: [{ id: A, title: 'T', body: 'theirs\n\n' + fence(C), created: NOW - 9, updated: NOW - 8 }],
        boards: [{ id: C, name: 'B', nodes: [{ id: 'k', kind: 'note', x: 0, y: 0, noteId: A }], edges: [], created: NOW - 9, updated: NOW - 8 }],
      }) }],
      books,
      { now: NOW }
    );
    const newId = seqId();
    let device: Device = {
      notes: [{ id: A, title: 'T', body: 'mine', created: NOW - 9, updated: NOW - 8 }],
      boards: [{ id: C, name: 'Other', nodes: [], edges: [], created: NOW - 9, updated: NOW - 8 }],
      highlights: [],
      colorLabels: {},
    };
    const first = planImport(device, inc, books, { newId });
    expect([first.notes.copies.length, first.boards.copies.length]).toEqual([1, 1]);
    // The copied note points at the copied board, and the copied board at the copied note.
    expect(first.notes.copies[0].body).toBe('theirs\n\n' + fence(first.boards.copies[0].id));
    expect(first.boards.copies[0].nodes[0].noteId).toBe(first.notes.copies[0].id);
    device = merge(device, first);
    for (let round = 2; round <= 3; round++) {
      const p = planImport(device, inc, books, { newId });
      expect([p.notes.add.length, p.notes.copies.length, p.boards.add.length, p.boards.copies.length]).toEqual([0, 0, 0, 0]);
      expect([p.notes.unchanged, p.boards.unchanged]).toEqual([1, 1]);
      device = merge(device, p);
    }
  });

  test('B1: an old export with board fences also settles (Markdown path)', () => {
    const stamp = new Date(NOW).toISOString();
    const md = [
      { name: 'notes/T.md', text: `# T\n\n<!-- scriptura:note ${A} updated:${stamp} -->\n\ntheirs\n\n${fence(C)}\n` },
    ];
    const inc = collectImport(md, books, { now: NOW });
    const newId = seqId();
    let device: Device = { ...empty(), notes: [{ id: A, title: 'T', body: 'mine', created: NOW - 9, updated: NOW - 8 }] };
    for (let round = 1; round <= 3; round++) {
      const p = planImport(device, inc, books, { newId });
      expect([p.notes.copies.length, p.notes.unchanged]).toEqual(round === 1 ? [1, 0] : [0, 1]);
      device = merge(device, p);
    }
    expect(device.notes).toHaveLength(2);
  });

  test('plain Markdown imported twice is unchanged the second time', () => {
    const files = [{ name: 'Sermon.md', text: '# Sermon\n\nwords here\n' }];
    let device = empty();
    for (let round = 1; round <= 3; round++) {
      const inc = collectImport(files, books, { now: NOW });
      const p = planImport(device, inc, books);
      expect([p.notes.add.length, p.notes.unchanged]).toEqual(round === 1 ? [1, 0] : [0, 1]);
      device = merge(device, p);
    }
    expect(device.notes).toHaveLength(1);
  });

  test('B2: a device\'s own messy notes and boards import as unchanged', async () => {
    const messy: Device = {
      notes: [{ id: A, title: 'Cafe\u0301\u0007', body: 'a\r\nb\u000cc\rd', created: NOW - 5, updated: NOW - 4 }],
      boards: [
        {
          id: C,
          name: 'Cafe\u0301 board',
          nodes: [
            { id: 'a', kind: 'text', x: 0, y: 0, text: 'line\r\nx\u000c', title: 'Cafe\u0301' },
            { id: 'b', kind: 'text', x: 5, y: 5, title: 'T'.repeat(IMPORT_LIMITS.titleChars + 5) },
            { id: 'c', kind: 'text', x: 5, y: 5, w: 1e9 },
          ],
          edges: [{ id: 'e', from: 'a', to: 'a', label: 'l\u0007' }],
          created: NOW - 9,
          updated: NOW - 8,
        },
      ],
      highlights: [],
      colorLabels: {},
    };
    const files = await entries(exportNotes(messy.notes, messy.boards));
    const inc = collectImport(files, books, { now: NOW });
    const p = planImport(messy, inc, books);
    expect(p.notes).toEqual({ add: [], copies: [], unchanged: 1 });
    expect(p.boards).toEqual({ add: [], copies: [], unchanged: 1 });
  });

  test('long titles up to the limit survive their own backup', () => {
    const long = 'L'.repeat(IMPORT_LIMITS.titleChars);
    expect(IMPORT_LIMITS.titleChars).toBe(1000);
    const got = collect({ notes: [note({ title: long })], boards: [board({ name: long })] });
    expect(got.skipped).toEqual([]);
  });

  test('the Skipped list is capped, and 2,000,000 junk highlights stay fast', () => {
    const t0 = Date.now();
    const junk = '{"format":"scriptura-backup","version":1,"highlights":[' + Array(2_000_000).fill('0').join(',') + `],"notes":[{"id":"${A}","title":"t","body":"b"}]}`;
    const got = collectImport([{ name: BACKUP_FILE, text: junk }], books, { now: NOW });
    expect(got.skipped).toHaveLength(51);
    expect(got.skipped[50]).toEqual({ kind: 'highlight', ref: '+1999950', reason: 'bad-record' });
    expect(Date.now() - t0).toBeLessThan(10000);
  });

  test('a foreign .json does not take over; one picked alone is tried as a backup', () => {
    const stamp = new Date(NOW).toISOString();
    const md = { name: `notes/T.md`, text: `# T\n\n<!-- scriptura:note ${A} updated:${stamp} -->\n\nb\n` };
    const foreign = { name: 'package.json', text: backupText({ notes: [note({ id: B })] }) };
    const got = collectImport([md, foreign], books, { now: NOW });
    expect(got.source).toBe('export-markdown');
    expect(got.notes.map((x) => x.id)).toEqual([A]);
    expect(got.skipped).toEqual([{ kind: 'file', ref: 'package.json', reason: 'not-markdown' }]);
    expect(collectImport([{ name: 'scriptura (1).json', text: foreign.text }], books, { now: NOW }).source).toBe('backup');
  });

  test('a backup picked with .md files lists the ones it shadows, but not the export\'s own copies', () => {
    const got = collectImport(
      [
        { name: BACKUP_FILE, text: backupText({ notes: [note()] }) },
        { name: 'folder/notes/T.md', text: '# T' },
        { name: 'boards/B.md', text: '# B' },
        { name: 'loose.md', text: '# L' },
        { name: 'other.json', text: '{}' },
      ],
      books,
      { now: NOW }
    );
    expect(got.skipped).toEqual([
      { kind: 'file', ref: 'loose.md', reason: 'with-export' },
      { kind: 'file', ref: 'other.json', reason: 'not-markdown' },
    ]);
  });

  test('a scriptura.json starting with a BOM is read', () => {
    const got = collectImport([{ name: BACKUP_FILE, text: '\uFEFF' + backupText({ notes: [note()] }) }], books, { now: NOW });
    expect(got.notes).toHaveLength(1);
  });

  test('a UUID with a prefix or suffix is a bad id; duplicate board ids keep the first', () => {
    const got = collect({
      notes: [note({ id: 'x' + A }), note({ id: A + 'x' }), note({ id: ' ' + A })],
      boards: [board({ name: 'one' }), board({ name: 'two' })],
    });
    expect(got.skipped.map((s) => s.reason)).toEqual(['bad-id', 'bad-id', 'bad-id', 'bad-record']);
    expect(got.boards.map((b) => b.name)).toEqual(['one']);
  });

  test('a card id that cleans to nothing drops the card and says so', () => {
    const got = collect({ boards: [board({ nodes: [{ id: '\u0001', kind: 'text', x: 0, y: 0 }, { id: 'ok', kind: 'text', x: 0, y: 0 }] })] });
    expect(got.boards[0].nodes.map((n) => n.id)).toEqual(['ok']);
    expect(got.skipped).toEqual([{ kind: 'board', ref: C, reason: 'bad-record' }]);
  });

  test('a board whose nodes are not a list is kept and reported', () => {
    const got = collect({ boards: [{ id: C, name: 'B', nodes: 'junk', edges: 5 }] });
    expect(got.boards).toHaveLength(1);
    expect(got.skipped).toEqual([{ kind: 'board', ref: C, reason: 'bad-record' }]);
  });

  test('skip refs lose bidi controls; highlight refs come from the anchor', () => {
    const got = collectImport(
      [{ name: 'a\u202Egnp.md\u200F', text: 'x' }, { name: 'p.png', text: '' }, { name: 'keep.md', text: 'ok' }],
      books,
      { now: NOW }
    );
    expect(got.skipped.map((s) => s.ref)).toEqual(['agnp.md', 'p.png']);
    const hs = collect({ notes: [note()], highlights: [hl({ id: 'spoof', book_slug: 'nowhere', chapter: 2, verse: 3 })] });
    expect(hs.skipped).toEqual([{ kind: 'highlight', ref: 'nowhere:2:3', reason: 'unknown-book' }]);
    const files = collectImport([{ name: 'x\u202Ey.png', text: '' }, { name: 'a.md', text: 'ok' }], books, { now: NOW });
    expect(files.skipped[0].ref).toBe('xy.png');
    expect(files.notes[0].title).toBe('a');
  });

  describe('board fences are remapped as the renderer reads them', () => {
    const run = (body: string) => {
      const device: Device = { ...empty(), boards: [{ id: C, name: 'X', nodes: [], edges: [], created: NOW, updated: NOW }] };
      const incoming: Incoming = {
        notes: [{ id: A, title: 't', body, created: NOW, updated: NOW }],
        boards: [{ id: C, name: 'Y', nodes: [], edges: [], created: NOW, updated: NOW }],
        highlights: [], colorLabels: {}, skipped: [], source: 'backup',
      };
      const p = planImport(device, incoming, books, { newId: seqId() });
      return { body: p.notes.add[0].body, copy: p.boards.copies[0].id };
    };
    test.each([
      ['plain', '```scriptura-board\nID\n```'],
      ['trailing space after the language', '```scriptura-board \nID\n```'],
      ['a space after the backticks', '``` scriptura-board\nID\n```'],
      ['indented', '  ```scriptura-board\n  ID  \n  ```'],
      ['upper-case id', '```scriptura-board\nID_UPPER\n```'],
    ])('%s', (_name, template) => {
      const { body, copy } = run('before\n' + template.replace('ID_UPPER', C.toUpperCase()).replace('ID', C) + '\nafter');
      expect(body).toContain(copy);
      expect(body.toLowerCase()).not.toContain(C);
      expect(body).not.toContain(C.toUpperCase());
    });
    test('an unclosed fence at the end of the body is a board, as the renderer reads it', () => {
      const { body, copy } = run('before\n```scriptura-board\n' + C);
      expect(body).toBe('before\n```scriptura-board\n' + copy);
    });
    test('fence-like text inside a line of prose is left alone', () => {
      const prose = 'inline ```scriptura-board\n' + C + '\n``` mid-line';
      expect(run(prose).body).toBe(prose);
    });
    test('a fence of another language and an id of a board not copied are left alone', () => {
      const body = '```js\n' + C + '\n```\n\n```scriptura-board\n' + E + '\n```';
      expect(run(body).body).toBe(body);
    });
    test('a body of 200,000 characters of unclosed openers is fast', () => {
      const body = '```scriptura-board\n'.repeat(10000);
      const t = Date.now();
      run(body);
      expect(Date.now() - t).toBeLessThan(2000);
    });
  });

  describe('second review: matching, per-note fresh ids, over-limit', () => {
    const nn = (id: string, title: string, body: string, created = NOW - 5): Note => ({ id, title, body, created, updated: NOW - 4 });
    const bdd = (id: string, name: string, extra: Partial<Board> = {}): Board => ({ id, name, nodes: [], edges: [], created: NOW - 5, updated: NOW - 4, ...extra });
    const incc = (o: Partial<Incoming>): Incoming => ({ notes: [], boards: [], highlights: [], colorLabels: {}, skipped: [], source: 'backup', ...o });
    const E2 = '66666666-6666-4666-8666-666666666666';

    test('a conflicting note is never bound to an unrelated device note of equal content', () => {
      const p = planImport(
        { ...empty(), notes: [nn(A, 'mine', 'device', 100 + NOW - 200), nn(E2, '', '', NOW - 999)] },
        incc({
          notes: [nn(A, '', '')],
          boards: [bdd(C, 'b', { nodes: [{ id: 'k', kind: 'note', x: 0, y: 0, noteId: A }] })],
        }),
        books,
        { newId: seqId() }
      );
      // A is a conflict and E2 is another note made at another time: A becomes a copy.
      expect(p.notes.copies).toHaveLength(1);
      expect(p.notes.unchanged).toBe(0);
      expect(p.boards.add[0].nodes[0].noteId).toBe(p.notes.copies[0].id);
      expect(p.boards.add[0].nodes[0].noteId).not.toBe(E2);
    });

    test('a conflicting board is not bound to an unrelated board of equal content either', () => {
      const p = planImport(
        { ...empty(), boards: [bdd(C, 'mine'), { ...bdd(D, 'theirs'), created: NOW - 999 }] },
        incc({ boards: [bdd(C, 'theirs')] }),
        books,
        { newId: seqId() }
      );
      expect(p.boards.copies).toHaveLength(1);
      expect(p.boards.unchanged).toBe(0);
    });

    test('a set with one exported note and one plain .md is idempotent on round 2', () => {
      const stamp = new Date(NOW).toISOString();
      const files = [
        { name: 'notes/T.md', text: `# T\n\n<!-- scriptura:note ${A} updated:${stamp} -->\n\nb\n` },
        { name: 'notes/plain.md', text: '# Plain\n\nhello\n' },
      ];
      let device = empty();
      for (let round = 1; round <= 3; round++) {
        const inc = collectImport(files, books, { now: NOW });
        expect(inc.source).toBe('export-markdown');
        expect(inc.freshIds?.size).toBe(1);
        const p = planImport(device, inc, books);
        expect([p.notes.add.length, p.notes.unchanged]).toEqual(round === 1 ? [2, 0] : [0, 2]);
        device = merge(device, p);
      }
      expect(device.notes).toHaveLength(2);
    });

    test('over-limit entries are never folded by the cap, and count records', () => {
      const uid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const many = Array.from({ length: IMPORT_LIMITS.boards + 60 }, (_, i) => ({
        id: uid(100 + i),
        name: 'b',
        nodes: i < 60 ? Array.from({ length: IMPORT_LIMITS.boardNodes + 1 }, (_, k) => ({ id: 'n' + k, kind: 'text', x: 0, y: 0 })) : [],
        edges: [],
      }));
      const got = collect({ boards: many });
      const over = got.skipped.filter((s) => s.reason === 'over-limit');
      expect(over).toHaveLength(61);
      expect(over.filter((s) => s.ref.endsWith('/nodes +1'))).toHaveLength(60);
      expect(over[over.length - 1]).toEqual({ kind: 'board', ref: '+60', reason: 'over-limit' });
    });

    test('the device-side scan stays cheap with many same-titled notes', () => {
      const dn = Array.from({ length: 3000 }, (_, i) => nn(`00000000-0000-4000-8000-${String(10000 + i).padStart(12, '0')}`, 'Untitled', 'x'.repeat(1994) + String(i).padStart(6, '0')));
      const inn = dn.map((d, i) => ({ ...d, body: 'x'.repeat(1994) + String(i + 3000).padStart(6, '0') }));
      const t = Date.now();
      const p = planImport({ ...empty(), notes: dn }, incc({ notes: inn }), books, { newId: seqId() });
      expect(p.notes.copies).toHaveLength(3000);
      expect(Date.now() - t).toBeLessThan(5000);
    });
  });
});
