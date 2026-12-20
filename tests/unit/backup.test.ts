import { BACKUP_FILE, BACKUP_FORMAT, BACKUP_VERSION, toBackup } from '../../apps/reader/src/lib/backup';
import { exportNotes, mirrorFiles } from '../../apps/reader/src/lib/export';
import { collectImport, planImport } from '../../apps/reader/src/lib/importing';
import type { Board } from '../../apps/reader/src/lib/canvas';
import type { ColorLabels, Highlight, Note } from '../../apps/reader/src/lib/notes';
import { entries } from './helpers/zip-entries';

const NOW = Date.UTC(2026, 11, 19, 12);
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const BOARD = '33333333-3333-4333-8333-333333333333';
const books = new Map([
  ['john', 21],
  ['genesis', 50],
]);

const notes: Note[] = [
  { id: A, title: 'John 3', body: 'See [[John 3:16]]\n\n```scriptura-board\n' + BOARD + '\n```\n', created: NOW - 5000, updated: NOW - 1000 },
  { id: B, title: '', body: 'untitled  \nwith trailing spaces', created: NOW - 9000, updated: NOW - 8000 },
];
const boards: Board[] = [
  {
    id: BOARD,
    name: 'Map',
    nodes: [
      { id: 'n1', kind: 'verse', x: 10.5, y: -20, book_slug: 'john', chapter: 3, verse: 16, endVerse: 17, translation: 'kjv', w: 300, h: 200, color: 'sky' },
      { id: 'n2', kind: 'note', x: 400, y: 40, noteId: A },
      { id: 'n3', kind: 'text', x: 0, y: 300, text: 'free text', title: 'Idea', color: 'rose' },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', label: 'explains' },
      { id: 'e2', from: 'n2', to: 'n3' },
    ],
    created: NOW - 7000,
    updated: NOW - 2000,
  },
];
const highlights: Highlight[] = [
  { id: 'john:3:16', translation: 'kjv', book_slug: 'john', chapter: 3, verse: 16, color: 'amber', created: NOW - 3000 },
  { id: 'genesis:1:1', translation: 'web', book_slug: 'genesis', chapter: 1, verse: 1, color: 'violet', created: NOW - 4000 },
];
const colorLabels: ColorLabels = { amber: 'Promises', violet: 'Beginnings' };

describe('toBackup', () => {
  test('is versioned and holds the data as stored, in fresh objects', () => {
    const b = toBackup({ notes, boards, highlights, colorLabels }, new Date(NOW));
    expect(b.format).toBe(BACKUP_FORMAT);
    expect(b.version).toBe(BACKUP_VERSION);
    expect(b.exported).toBe(new Date(NOW).toISOString());
    expect(b.notes).toEqual(notes);
    expect(b.notes[0]).not.toBe(notes[0]);
    expect(b.notes[0].body).toContain('```scriptura-board'); // not inlined
    expect(b.boards).toEqual(boards);
    expect(b.boards[0].nodes[0]).not.toBe(boards[0].nodes[0]);
    expect(b.highlights).toEqual(highlights);
    expect(b.colorLabels).toEqual(colorLabels);
  });

  test('carries no key that is not part of the format', () => {
    const dirty = [{ ...notes[0], secret: 'x' }] as unknown as Note[];
    expect(Object.keys(toBackup({ notes: dirty, boards: [], highlights: [], colorLabels: {} }).notes[0]).sort()).toEqual(
      ['body', 'created', 'id', 'title', 'updated']
    );
  });
});

describe('the export zip', () => {
  const zip = () => exportNotes(notes, boards, undefined, undefined, undefined, highlights, colorLabels);

  test('holds scriptura.json at the root and leaves the .md names as they were', async () => {
    const found = await entries(zip());
    const mdNames = found.map((e) => e.name).filter((n) => n !== BACKUP_FILE);
    const plain = await entries(exportNotes(notes, boards));
    expect(found.filter((e) => e.name === BACKUP_FILE)).toHaveLength(1);
    expect(mdNames).toEqual([...mirrorFiles(notes).values()].map((f) => `notes/${f.name}`).concat('boards/Map.md'));
    // Golden: the .md format itself, so a change to it fails here.
    const john = found.find((e) => e.name === `notes/John 3.md`)!;
    expect(john.text).toBe(
      `# John 3\n\n<!-- scriptura:note ${A} updated:${new Date(NOW - 1000).toISOString()} -->\n\n${notes[0].body}\n`
    );
    const untitled = found.find((e) => e.name === `notes/${B}.md`)!;
    expect(untitled.text).toBe(
      `# Untitled note\n\n<!-- scriptura:note ${B} updated:${new Date(NOW - 8000).toISOString()} -->\n\nuntitled  \nwith trailing spaces\n`
    );
    // The .md files are byte-identical with and without the backup's data.
    expect(found.filter((e) => e.name !== BACKUP_FILE)).toEqual(plain.filter((e) => e.name !== BACKUP_FILE));
  });

  test('exportNotes with only the old arguments still writes a backup of what it was given', async () => {
    const found = await entries(exportNotes(notes));
    const backup = JSON.parse(found.find((e) => e.name === BACKUP_FILE)!.text);
    expect(backup.notes).toHaveLength(2);
    expect(backup.highlights).toEqual([]);
    expect(backup.colorLabels).toEqual({});
  });

  test('the backup is written compact', async () => {
    const text = (await entries(zip())).find((e) => e.name === BACKUP_FILE)!.text;
    expect(text).not.toContain('\n');
  });

  test('round trip: backup to collectImport loses nothing', async () => {
    const found = await entries(zip());
    const incoming = collectImport(found, books, { now: NOW });
    expect(incoming.source).toBe('backup');
    expect(incoming.skipped).toEqual([]);
    expect(incoming.notes).toEqual(notes);
    expect(incoming.boards).toEqual(boards);
    expect(incoming.highlights).toEqual(highlights);
    expect(incoming.colorLabels).toEqual(colorLabels);
  });

  test('the same backup imported again is unchanged on the device it made', async () => {
    const incoming = collectImport(await entries(zip()), books, { now: NOW });
    const plan = planImport({ notes, boards, highlights, colorLabels }, incoming, books);
    expect(plan.notes).toEqual({ add: [], copies: [], unchanged: 2 });
    expect(plan.boards).toEqual({ add: [], copies: [], unchanged: 1 });
    expect(plan.highlights).toEqual({ add: [], kept: 2 });
    expect(plan.colorLabels).toEqual({ merged: colorLabels, added: 0, kept: 2 });
  });
});
