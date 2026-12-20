import { ImportError } from '../../apps/reader/src/lib/import-error';
import { OneExportError, PICK_LIMITS, booksOf, readPicked, untitledWords } from '../../apps/reader/src/lib/importer';
import { createZip } from '../../apps/reader/src/lib/zip';

/**
 * Where the picked files go, before anything is planned or stored: the size
 * limits (checked before a byte is read), a zip by its bytes and not its name,
 * strict UTF-8 for the rest, and what is merely listed as skipped. The write
 * itself (`applyImport`, `writeTogether`) needs a real IndexedDB, so it is
 * tested through the page in tests/reader/import.spec.ts.
 */

const file = (name: string, bytes: Uint8Array | string): File =>
  new File([typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes], name);
/** A file that claims a size and fails if anything tries to read it. */
const claims = (name: string, size: number): File =>
  ({
    name,
    size,
    slice: () => {
      throw new Error('read a file that was over a limit');
    },
    arrayBuffer: () => {
      throw new Error('read a file that was over a limit');
    },
  }) as unknown as File;

const code = async (run: () => Promise<unknown>): Promise<string | undefined> => {
  try {
    await run();
  } catch (e) {
    return e instanceof ImportError ? e.code : `other: ${String(e)}`;
  }
  return undefined;
};

describe('limits, before reading', () => {
  test('more than 5,100 files is refused without reading one', async () => {
    const many = Array.from({ length: PICK_LIMITS.files + 1 }, (_, i) => claims(`n${i}.md`, 1));
    expect(await code(() => readPicked(many))).toBe('too-many-files');
  });
  test('one file over 50 MiB is refused as too-large', async () => {
    expect(await code(() => readPicked([claims('big.zip', PICK_LIMITS.fileBytes + 1)]))).toBe('too-large');
  });
  test('all together over 100 MiB is refused as too-large', async () => {
    const three = [1, 2, 3].map((i) => claims(`part${i}.md`, 40 * 1024 * 1024));
    expect(await code(() => readPicked(three))).toBe('too-large');
  });
  test('exactly the limits are allowed', async () => {
    const some = Array.from({ length: PICK_LIMITS.files }, (_, i) => file(`n${i}.png`, 'x'));
    const got = await readPicked(some);
    expect(got.files).toHaveLength(PICK_LIMITS.files);
  });
});

describe('routing', () => {
  test('a zip is opened by its bytes, whatever it is called, and only wanted entries are read', async () => {
    const zip = new Uint8Array(
      await createZip([
        { name: 'notes/a.md', content: '# A\n\nbody\n' },
        { name: 'other/b.md', content: 'not wanted' },
      ]).arrayBuffer()
    );
    const got = await readPicked([file('export.dat', zip)]);
    expect(got.files).toEqual([{ name: 'notes/a.md', text: '# A\n\nbody\n' }]);
    expect(got.skipped).toEqual([]);
  });
  test('a file named .zip that is not one is refused as not-zip', async () => {
    expect(await code(() => readPicked([file('fake.zip', 'just words')]))).toBe('not-zip');
  });
  test('a file that is neither a zip nor .json/.md is passed on without being read, to be listed as skipped', async () => {
    const got = await readPicked([file('picture.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))]);
    expect(got.files).toEqual([{ name: 'picture.png', text: '' }]);
  });
  test('.md and .json are strict UTF-8, and a BOM is dropped', async () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('# Hi')]);
    const got = await readPicked([file('a.md', bom), file('b.json', '{"a":"é"}')]);
    expect(got.files).toEqual([
      { name: 'a.md', text: '# Hi' },
      { name: 'b.json', text: '{"a":"é"}' },
    ]);
  });
  test('a file that is not UTF-8 is skipped and listed, and the others still come', async () => {
    const latin1 = new Uint8Array([0x23, 0x20, 0xe9, 0xe9]); // "# éé" in Latin-1: invalid UTF-8
    const got = await readPicked([file('old.md', latin1), file('ok.md', '# ok')]);
    expect(got.files).toEqual([{ name: 'ok.md', text: '# ok' }]);
    expect(got.skipped).toEqual([{ kind: 'file', ref: 'old.md', reason: 'not-text' }]);
  });
  test('the skipped list is capped, with the rest counted', async () => {
    const bad = Array.from({ length: 60 }, (_, i) => file(`bad${i}.md`, new Uint8Array([0xff, 0xfe, 0xfd])));
    const got = await readPicked(bad);
    expect(got.skipped).toHaveLength(51);
    expect(got.skipped[50]).toEqual({ kind: 'file', ref: '+10', reason: 'not-text' });
  });
  test('a hostile name is shown without control or bidi characters', async () => {
    const got = await readPicked([file('a\u202Eb\u0007.md', new Uint8Array([0xff]))]);
    expect(got.skipped[0].ref).toBe('ab.md');
  });
  test('an unreadable zip fails the whole pick with its code', async () => {
    const broken = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]);
    const c = await code(() => readPicked([file('x.zip', broken)]));
    expect(['corrupt', 'not-zip']).toContain(c);
  });
});

describe('one export at a time', () => {
  const zip = async () =>
    new Uint8Array(await createZip([{ name: 'notes/a.md', content: '# A\n\nbody\n' }]).arrayBuffer());
  test('two zips are refused, whatever they are called', async () => {
    expect(await code(async () => readPicked([file('a.zip', await zip()), file('b.zip', await zip())]))).toBe(
      'other: OneExportError: one-export'
    );
    await expect(readPicked([file('a.dat', await zip()), file('b.zip', await zip())])).rejects.toBeInstanceOf(OneExportError);
  });
  test('a zip and a scriptura.json, or two of them, are refused', async () => {
    await expect(readPicked([file('a.zip', await zip()), file('scriptura.json', '{}')])).rejects.toBeInstanceOf(OneExportError);
    await expect(readPicked([file('scriptura.json', '{}'), file('scriptura.json', '{}')])).rejects.toBeInstanceOf(OneExportError);
  });
  test('one export with loose Markdown, or many Markdown files, is allowed', async () => {
    const got = await readPicked([file('a.zip', await zip()), file('x.md', '# x')]);
    expect(got.files.map((f) => f.name)).toEqual(['notes/a.md', 'x.md']);
    await expect(readPicked([file('1.md', '# 1'), file('2.md', '# 2'), file('other.json', '{}')])).resolves.toBeDefined();
  });
});

describe('what the importer needs from the app', () => {
  test('untitled words cover every language, both keys', () => {
    const words = untitledWords();
    for (const w of ['Untitled', 'Untitled note', 'Sin título', 'Nota sin título', 'Sans titre', 'Note sans titre', '無題', '無題のノート', 'Sem título', 'Nota sem título', '无标题', '无标题笔记', '無標題', '無標題筆記']) {
      expect(words).toContain(w);
    }
  });
  test('booksOf maps slug to chapter count', () => {
    const map = booksOf({ books: [{ slug: 'john', chapters: new Array(21) }, { slug: 'jude', chapters: [1] }] });
    expect(map.get('john')).toBe(21);
    expect(map.get('jude')).toBe(1);
  });
});
