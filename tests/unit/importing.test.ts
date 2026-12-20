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
    expect(got.notes[0]).toMatchObject({ created: NOW, updated: NOW });
    expect(got.notes[1]).toMatchObject({ created: NOW - 100, updated: NOW - 100 });
    expect(got.notes[2]).toMatchObject({ created: NOW - 50, updated: NOW });
    expect(got.notes[3]).toMatchObject({ created: NOW, updated: NOW });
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
    const got = collect({ boards: [board({ id: 'x' }), board({ id: D, name: 3 }), board({ id: B, name: 'y'.repeat(301) }), board()] });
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
        { id: 'ttl', kind: 'text', x: 0, y: 0, title: 'x'.repeat(301) },
        'junk',
      ],
      edges: [
        { id: 'e1', from: 'ok', to: 'dup' },
        { id: 'e2', from: 'ok', to: 'far' },
        { id: 'e3', from: 'ghost', to: 'ok' },
        { id: 'e4', from: 'ok', to: 'ok', label: 'z'.repeat(301) },
        { id: 'e1', from: 'dup', to: 'ok' },
        { from: 'ok', to: 'dup' },
        7,
      ],
    });
    const got = collect({ boards: [b] }).boards[0];
    expect(got.nodes.map((n) => n.id)).toEqual(['ok', 'dup']);
    expect(got.edges).toHaveLength(3);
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
    const plan = planImport({ notes: [], boards: [], highlights: [], colorLabels: {} }, got);
    expect(Object.keys(plan.notes.add[0])).not.toContain('__proto__');
    clean();
  });

  test('a top-level __proto__ file is not a backup, and nothing is polluted', () => {
    expect(code(() => collectImport([{ name: BACKUP_FILE, text: '{"__proto__":{"polluted":true}}' }], books))).toBe('not-a-backup');
    clean();
  });

  test('inherited names are never read: only own fields count', () => {
    expect(code(() => collectImport([{ name: BACKUP_FILE, text: '{"format":"scriptura-backup","version":1,"notes":"x"}' }], books))).toBe('nothing-to-import');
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
    expect(collectImport([{ name: `notes/${A}.md`, text }], books, { now: NOW }).notes[0].title).toBe('');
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
        { name: 'c.md', text: '# ' + 'y'.repeat(301) + '\n\nz' },
      ],
      books,
      { now: NOW }
    );
    expect(got.notes).toHaveLength(1);
    expect(got.skipped.map((s) => s.reason)).toEqual(['too-long', 'too-long']);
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
      { newId: seq() }
    );
    expect(plan.notes.unchanged).toBe(1);
    expect(plan.notes.add).toEqual([n(C, 'new', 'y')]);
    expect(plan.notes.copies).toEqual([{ ...n(B, 'mine', 'theirs'), id: '99999999-9999-4999-8999-000000000001' }]);
  });

  test('never overwrites: a copy never takes the id of anything on the device or in the file', () => {
    const taken = '99999999-9999-4999-8999-000000000001';
    const plan = planImport(dev({ notes: [n(A, 'a', '1'), n(taken, 'z', 'z')] }), inc({ notes: [n(A, 'a', '2')] }), { newId: seq() });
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
      { newId: seq() }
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
      { newId: seq() }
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
      inc({ highlights: [h('john', 1, 'rose'), h('john', 2, 'sky')] })
    );
    expect(plan.highlights).toEqual({ add: [h('john', 2, 'sky')], kept: 1 });
  });

  test('colour labels fill only colours the device has not named', () => {
    const plan = planImport(
      dev({ colorLabels: { amber: 'Mine', rose: '  ' } }),
      inc({ colorLabels: { amber: 'Theirs', rose: 'Filled', sky: 'New' } })
    );
    expect(plan.colorLabels).toEqual({ add: { rose: 'Filled', sky: 'New' }, kept: 1 });
  });

  test('skipped is passed through', () => {
    const skipped = [{ kind: 'file' as const, ref: 'x', reason: 'not-markdown' as const }];
    expect(planImport(dev(), inc({ notes: [n(A, 't', 'b')], skipped })).skipped).toBe(skipped);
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
    const first = planImport(dev(), incoming);
    expect(first.notes.add).toEqual(source.notes);
    expect(first.boards.add).toEqual(source.boards);
    expect(first.highlights.add).toEqual(source.highlights);
    expect(first.colorLabels.add).toEqual(source.colorLabels);
    expect(first.notes.copies.length + first.boards.copies.length).toBe(0);

    const second = planImport({ notes: first.notes.add, boards: first.boards.add, highlights: first.highlights.add, colorLabels: first.colorLabels.add }, incoming);
    expect(second.notes).toEqual({ add: [], copies: [], unchanged: 2 });
    expect(second.boards).toEqual({ add: [], copies: [], unchanged: 1 });
    expect(second.highlights).toEqual({ add: [], kept: 1 });
    expect(second.colorLabels).toEqual({ add: {}, kept: 1 });
  });

  test('toBackup output reads back through JSON as the same plan input', () => {
    const b = toBackup({ notes: [n(A, 't', 'b')], boards: [], highlights: [], colorLabels: {} }, new Date(NOW));
    const got = collectImport([{ name: BACKUP_FILE, text: JSON.stringify(b) }], books, { now: NOW });
    expect(got.notes).toEqual(b.notes);
  });
});
