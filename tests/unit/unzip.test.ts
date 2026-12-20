import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { ImportError, type ImportErrorCode } from '../../apps/reader/src/lib/import-error';
import { looksLikeZip, readZip, ZIP_LIMITS, type ZipLimits } from '../../apps/reader/src/lib/unzip';
import { createZip, crc32 } from '../../apps/reader/src/lib/zip';

/**
 * The zip reader, checked three ways: against our own writer, against archives
 * made by the system `zip` (what a re-zip on macOS or Windows looks like), and
 * against hand-built hostile archives, each asserting the exact error code.
 */

const hasZip = (() => {
  try {
    execFileSync('zip', ['-v'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();
// Reported as skipped, never passed silently, when there is no `zip` binary.
const withZip = hasZip ? test : test.skip;

const enc = new TextEncoder();
const all = () => true;
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

async function expectCode(promise: Promise<unknown>, code: ImportErrorCode) {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(ImportError);
  expect((err as ImportError).code).toBe(code);
}

/** Small limits so the hostile cases run in milliseconds. */
const SMALL: ZipLimits = {
  maxArchiveBytes: 1024 * 1024,
  maxEntries: 5,
  maxEntryBytes: 64 * 1024,
  maxTotalBytes: 100 * 1024,
};

// ---------------------------------------------------------------------------
// Hand-built archives. One entry spec in, bytes out; every field can be lied
// about through `over`, so each hostile case states only what it falsifies.
// ---------------------------------------------------------------------------

interface Spec {
  name: string | Uint8Array;
  /** The bytes as stored (already deflated for method 8). */
  data: Uint8Array;
  /** What the content really is, for the CRC and the declared size. */
  content?: Uint8Array;
  method?: number;
  flags?: number;
  over?: {
    crc?: number;
    size?: number;
    compressedSize?: number;
    localName?: string;
    localOffset?: number;
    diskStart?: number;
  };
}

interface Opts {
  /** Overrides for the end record. */
  eocd?: Partial<{
    disk: number;
    cdDisk: number;
    countOnDisk: number;
    count: number;
    cdSize: number;
    cdOffset: number;
    comment: number;
  }>;
  /** Insert a ZIP64 end-record locator (20 bytes) before the end record. */
  zip64Locator?: boolean;
}

function build(specs: Spec[], opts: Opts = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  let length = 0;
  const push = (b: Uint8Array) => (parts.push(b), (length += b.length));
  const num = (bytes: number, v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, true);
    return b.subarray(0, bytes); // little-endian: the low bytes come first
  };
  const u16 = (v: number) => num(2, v);
  const u32 = (v: number) => num(4, v);

  const central: { spec: Spec; name: Uint8Array; offset: number; content: Uint8Array }[] = [];
  for (const spec of specs) {
    const name = typeof spec.name === 'string' ? enc.encode(spec.name) : spec.name;
    const localName = spec.over?.localName !== undefined ? enc.encode(spec.over.localName) : name;
    const content = spec.content ?? spec.data;
    const offset = length;
    const method = spec.method ?? 0;
    push(u32(0x04034b50));
    push(u16(20));
    push(u16(spec.flags ?? 0x0800));
    push(u16(method));
    push(u16(0)); // time
    push(u16(0)); // date
    push(u32(spec.over?.crc ?? crc32(content)));
    push(u32(spec.over?.compressedSize ?? spec.data.length));
    push(u32(spec.over?.size ?? content.length));
    push(u16(localName.length));
    push(u16(0));
    push(localName);
    push(spec.data);
    central.push({ spec, name, offset, content });
  }

  const cdStart = length;
  for (const { spec, name, offset, content } of central) {
    push(u32(0x02014b50));
    push(u16(20));
    push(u16(20));
    push(u16(spec.flags ?? 0x0800));
    push(u16(spec.method ?? 0));
    push(u16(0));
    push(u16(0));
    push(u32(spec.over?.crc ?? crc32(content)));
    push(u32(spec.over?.compressedSize ?? spec.data.length));
    push(u32(spec.over?.size ?? content.length));
    push(u16(name.length));
    push(u16(0)); // extra
    push(u16(0)); // comment
    push(u16(spec.over?.diskStart ?? 0));
    push(u16(0)); // internal attrs
    push(u32(0)); // external attrs
    push(u32(spec.over?.localOffset ?? offset));
    push(name);
  }
  const cdSize = length - cdStart;

  if (opts.zip64Locator) {
    push(u32(0x07064b50));
    push(new Uint8Array(16));
  }
  const e = opts.eocd ?? {};
  push(u32(0x06054b50));
  push(u16(e.disk ?? 0));
  push(u16(e.cdDisk ?? 0));
  push(u16(e.countOnDisk ?? specs.length));
  push(u16(e.count ?? specs.length));
  push(u32(e.cdSize ?? cdSize));
  push(u32(e.cdOffset ?? cdStart));
  push(u16(e.comment ?? 0));

  const out = new Uint8Array(length);
  let p = 0;
  for (const part of parts) (out.set(part, p), (p += part.length));
  return out;
}

const stored = (name: string, text: string, extra: Partial<Spec> = {}): Spec => ({
  name,
  data: enc.encode(text),
  ...extra,
});
const deflated = (name: string, content: Uint8Array | string, extra: Partial<Spec> = {}): Spec => {
  const c = typeof content === 'string' ? enc.encode(content) : content;
  return { name, data: new Uint8Array(deflateRawSync(c)), content: c, method: 8, ...extra };
};

// ---------------------------------------------------------------------------

describe('looksLikeZip', () => {
  test('recognises a local header and the empty-archive end record', async () => {
    expect(looksLikeZip(await bytesOf(createZip([{ name: 'a.md', content: 'x' }])))).toBe(true);
    expect(looksLikeZip(await bytesOf(createZip([])))).toBe(true);
  });
  test('rejects anything else, including short input', () => {
    expect(looksLikeZip(new Uint8Array())).toBe(false);
    expect(looksLikeZip(new Uint8Array([0x50, 0x4b]))).toBe(false);
    expect(looksLikeZip(enc.encode('{"format":"scriptura-backup"}'))).toBe(false);
    expect(looksLikeZip(enc.encode('# a note\n'))).toBe(false);
  });
});

describe('readZip: our own writer', () => {
  test('round-trips entries, including non-ASCII names and text', async () => {
    const entries = [
      { name: 'notes/génesis.md', content: '# Génesis\n\nそれ神はその獨子を賜ふ — amó.\n' },
      { name: 'notes/日本語.md', content: '# 日本語\n' },
      { name: 'scriptura.json', content: '{"a":1}' },
    ];
    const got = await readZip(await bytesOf(createZip(entries)), all);
    expect(got).toEqual(entries.map((e) => ({ name: e.name, text: e.content })));
  });

  test('an empty archive reads as no entries', async () => {
    expect(await readZip(await bytesOf(createZip([])), all)).toEqual([]);
  });

  test('keeps a BOM in the text: dropping it is the caller’s business', async () => {
    const got = await readZip(await bytesOf(createZip([{ name: 'a.md', content: '\uFEFFhi' }])), all);
    expect(got[0].text).toBe('\uFEFFhi');
  });
});

describe('readZip: archives made by the system zip', () => {
  let work: string;
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'scriptura-unzip-'));
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  const files: Record<string, string> = {
    'scriptura.json': JSON.stringify({ format: 'scriptura-backup', n: 'é'.repeat(50) }),
    'notes/one.md': '# One\n\n' + 'Lorem ipsum dolor sit amet. '.repeat(400) + '\n',
    'notes/two.md': '# Dos — ñandú\n\nそれ\n',
    'notes/empty.md': '',
    'boards/b.md': '# Board\n',
  };

  /** Zip `files` under `folder` ('' for the root) with the given flags. */
  function make(folder: string, flags: string[]): Uint8Array {
    const src = join(work, 'src');
    const root = folder ? join(src, folder) : src;
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(root, name, '..'), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    const out = join(work, 'out.zip');
    // Zip the top-level names of src, so a folder prefix is kept and `-r` adds directory entries.
    const top = folder ? [folder.split('/')[0]] : ['scriptura.json', 'notes', 'boards'];
    execFileSync('zip', ['-q', '-r', ...flags, out, ...top], { cwd: src });
    return new Uint8Array(readFileSync(out));
  }

  for (const [label, flags] of [
    ['stored (-0)', ['-0']],
    ['deflated (default)', []],
  ] as const) {
    withZip(`${label}: every file, at the root`, async () => {
      const got = await readZip(make('', [...flags]), all);
      const byName = Object.fromEntries(got.map((e) => [e.name, e.text]));
      expect(byName).toEqual(files);
    });

    withZip(`${label}: under a folder prefix, with directory entries never offered`, async () => {
      const offered: string[] = [];
      const got = await readZip(make('export', [...flags]), (name) => (offered.push(name), true));
      expect(offered.some((n) => n.endsWith('/'))).toBe(false);
      expect(got.map((e) => e.name).sort()).toEqual(Object.keys(files).map((n) => `export/${n}`).sort());
      expect(got.find((e) => e.name === 'export/notes/two.md')?.text).toBe(files['notes/two.md']);
    });
  }
});

describe('readZip: wanted', () => {
  test('only requested entries are decoded, so an undecodable unwanted one is harmless', async () => {
    // The unwanted entry is not UTF-8 and its CRC is wrong: neither may matter.
    const zip = build([
      stored('notes/a.md', 'hello'),
      { name: 'junk.bin', data: new Uint8Array([0xff, 0xfe, 0xfd]), over: { crc: 1 } },
    ]);
    const got = await readZip(zip, (n) => n.startsWith('notes/'));
    expect(got).toEqual([{ name: 'notes/a.md', text: 'hello' }]);
  });

  test('an unwanted deflated entry is never inflated (works without inflate)', async () => {
    const zip = build([stored('a.md', 'x'), deflated('b.md', 'y')]);
    const saved = globalThis.DecompressionStream;
    // @ts-expect-error simulating a browser without it
    delete globalThis.DecompressionStream;
    try {
      expect(await readZip(zip, (n) => n === 'a.md')).toEqual([{ name: 'a.md', text: 'x' }]);
    } finally {
      globalThis.DecompressionStream = saved;
    }
  });

  test('directory entries are never offered', async () => {
    const zip = build([stored('notes/', ''), stored('notes/a.md', 'a')]);
    const offered: string[] = [];
    await readZip(zip, (n) => (offered.push(n), true));
    expect(offered).toEqual(['notes/a.md']);
  });

  test('hostile names are offered as-is; the reader never resolves paths', async () => {
    const names = ['../evil.md', '/abs.md', 'a\\b.md', 'C:\\x.md', 'notes/../../x.md'];
    const zip = build(names.map((n) => stored(n, 'x')));
    const offered: string[] = [];
    const got = await readZip(zip, (n) => (offered.push(n), n === '../evil.md'));
    expect(offered).toEqual(names);
    expect(got.map((e) => e.name)).toEqual(['../evil.md']);
  });
});

describe('readZip: hostile input', () => {
  test('deflate bomb whose header declares a small size: too-large', async () => {
    const zeros = new Uint8Array(20 * 1024 * 1024); // 20 MB of zeros, a few KB deflated
    const spec = deflated('bomb.md', zeros, { over: { size: 100 } });
    expect(spec.data.length).toBeLessThan(100 * 1024);
    await expectCode(readZip(build([spec]), all, SMALL), 'too-large');
  });

  test('an honest header declaring a size over the entry limit is refused as too-large', async () => {
    const zeros = new Uint8Array(1024 * 1024);
    await expectCode(readZip(build([deflated('big.md', zeros)]), all, SMALL), 'too-large');
  });

  test('a lying header that claims less than the stream holds, within limits: too-large', async () => {
    const spec = deflated('a.md', 'x'.repeat(5000), { over: { size: 10 } });
    await expectCode(readZip(build([spec]), all, SMALL), 'too-large');
  });

  test('a stream shorter than declared: corrupt', async () => {
    const spec = deflated('a.md', 'x'.repeat(100), { over: { size: 5000 } });
    await expectCode(readZip(build([spec]), all, SMALL), 'corrupt');
  });

  test('garbage that is not a deflate stream: corrupt', async () => {
    const spec: Spec = {
      name: 'a.md',
      method: 8,
      data: new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
      content: enc.encode('xxxx'),
    };
    await expectCode(readZip(build([spec]), all, SMALL), 'corrupt');
  });

  test('total inflated size over maxTotalBytes: too-large', async () => {
    // Each entry is under the entry limit (60 KB < 64 KB); two pass the 100 KB total.
    const chunk = enc.encode('a'.repeat(60 * 1024));
    const zip = build([deflated('1.md', chunk), deflated('2.md', chunk)]);
    await expectCode(readZip(zip, all, SMALL), 'too-large');
  });

  test('total over maxTotalBytes with stored entries: too-large', async () => {
    const text = 'a'.repeat(60 * 1024);
    await expectCode(readZip(build([stored('1.md', text), stored('2.md', text)]), all, SMALL), 'too-large');
  });

  test('a bomb is refused by the total limit when the entry limit is larger than it', async () => {
    const limits = { ...SMALL, maxEntryBytes: 1 << 30, maxTotalBytes: 50 * 1024 };
    // Honest header: refused before inflating, on the total.
    await expectCode(readZip(build([deflated('a.md', new Uint8Array(10 * 1024 * 1024))]), all, limits), 'too-large');
    // Lying header (declares 40 KB, within the total): stopped at what it declared.
    const lie = deflated('b.md', new Uint8Array(10 * 1024 * 1024), { over: { size: 40 * 1024 } });
    await expectCode(readZip(build([lie]), all, limits), 'too-large');
    // Second entry: the total left, not the total, is what counts.
    const one = (n: string) => deflated(n, new Uint8Array(30 * 1024).fill(97));
    await expectCode(readZip(build([one('1.md'), one('2.md')]), all, limits), 'too-large');
  });

  test('an entry over maxEntryBytes (stored, honest header): too-large', async () => {
    await expectCode(readZip(build([stored('a.md', 'a'.repeat(70 * 1024))]), all, SMALL), 'too-large');
  });

  test('more central records than maxEntries: too-many-files', async () => {
    const specs = Array.from({ length: 6 }, (_, i) => stored(`${i}.md`, 'x'));
    await expectCode(readZip(build(specs), all, SMALL), 'too-many-files');
  });

  test('encrypted flag (bit 0): unsupported-zip', async () => {
    await expectCode(readZip(build([stored('a.md', 'x', { flags: 0x0801 })]), all), 'unsupported-zip');
  });

  test('strong-encryption flag (bit 6): unsupported-zip', async () => {
    await expectCode(readZip(build([stored('a.md', 'x', { flags: 0x0840 })]), all), 'unsupported-zip');
  });

  test('ZIP64 markers in the end record: unsupported-zip', async () => {
    const zip = build([stored('a.md', 'x')], { eocd: { count: 0xffff, countOnDisk: 0xffff } });
    await expectCode(readZip(zip, all), 'unsupported-zip');
    await expectCode(
      readZip(build([stored('a.md', 'x')], { eocd: { cdOffset: 0xffffffff } }), all),
      'unsupported-zip'
    );
  });

  test('a ZIP64 locator before the end record: unsupported-zip', async () => {
    await expectCode(readZip(build([stored('a.md', 'x')], { zip64Locator: true }), all), 'unsupported-zip');
  });

  test('ZIP64 markers in a central record: unsupported-zip', async () => {
    const zip = build([stored('a.md', 'x', { over: { size: 0xffffffff } })]);
    await expectCode(readZip(zip, all), 'unsupported-zip');
  });

  test('multi-disk archive: unsupported-zip', async () => {
    await expectCode(readZip(build([stored('a.md', 'x')], { eocd: { disk: 1 } }), all), 'unsupported-zip');
    await expectCode(
      readZip(build([stored('a.md', 'x')], { eocd: { countOnDisk: 0 } }), all),
      'unsupported-zip'
    );
    await expectCode(
      readZip(build([stored('a.md', 'x', { over: { diskStart: 1 } })]), all),
      'unsupported-zip'
    );
  });

  test('an unknown method (12, bzip2): unsupported-zip', async () => {
    await expectCode(readZip(build([stored('a.md', 'x', { method: 12 })]), all), 'unsupported-zip');
  });

  test('bad CRC, stored and deflated: corrupt', async () => {
    await expectCode(readZip(build([stored('a.md', 'x', { over: { crc: 123 } })]), all), 'corrupt');
    await expectCode(readZip(build([deflated('a.md', 'xyz', { over: { crc: 123 } })]), all), 'corrupt');
  });

  test('stored entry whose two declared sizes differ: corrupt', async () => {
    await expectCode(readZip(build([stored('a.md', 'xyz', { over: { size: 2 } })]), all), 'corrupt');
  });

  test('truncated file (end record lost): corrupt', async () => {
    const zip = await bytesOf(createZip([{ name: 'a.md', content: 'hello world' }]));
    await expectCode(readZip(zip.subarray(0, zip.length - 30), all), 'corrupt');
    await expectCode(readZip(zip.subarray(0, 20), all), 'corrupt');
  });

  test('central directory offset pointing outside the buffer: corrupt', async () => {
    const zip = build([stored('a.md', 'x')], { eocd: { cdOffset: 100000 } });
    await expectCode(readZip(zip, all), 'corrupt');
  });

  test('central directory size running into the end record: corrupt', async () => {
    const zip = build([stored('a.md', 'x')], { eocd: { cdSize: 5000 } });
    await expectCode(readZip(zip, all), 'corrupt');
  });

  test('more records declared than the directory holds: corrupt', async () => {
    const zip = build([stored('a.md', 'x')], { eocd: { count: 3, countOnDisk: 3 } });
    await expectCode(readZip(zip, all), 'corrupt');
  });

  test('a record whose local header offset is outside the buffer: corrupt', async () => {
    await expectCode(
      readZip(build([stored('a.md', 'x', { over: { localOffset: 99999 } })]), all),
      'corrupt'
    );
  });

  test('a record pointing at something that is not a local header: corrupt', async () => {
    // Offset 5 is inside the first header, where there is no signature.
    await expectCode(readZip(build([stored('a.md', 'x', { over: { localOffset: 5 } })]), all), 'corrupt');
  });

  test('compressed size running past the end of the file: corrupt', async () => {
    await expectCode(
      readZip(build([stored('a.md', 'x', { over: { compressedSize: 90000, size: 90000 } })]), all),
      'corrupt'
    );
  });

  test('local header name different from the central record’s: corrupt', async () => {
    await expectCode(
      readZip(build([stored('notes/a.md', 'x', { over: { localName: 'notes/b.md' } })]), all),
      'corrupt'
    );
  });

  test('an ASCII name without flag bit 11 is fine', async () => {
    expect(await readZip(build([stored('a.md', 'x', { flags: 0 })]), all)).toEqual([
      { name: 'a.md', text: 'x' },
    ]);
  });

  test('invalid UTF-8 in a name that claims flag bit 11: the entry is skipped, never offered', async () => {
    const zip = build([
      { name: new Uint8Array([0xc3, 0x28]), data: enc.encode('x'), flags: 0x0800 },
      stored('ok.md', 'fine'),
    ]);
    const offered: string[] = [];
    const got = await readZip(zip, (n) => (offered.push(n), true));
    expect(offered).toEqual(['ok.md']);
    expect(got).toEqual([{ name: 'ok.md', text: 'fine' }]);
  });

  test('invalid UTF-8 content, stored and deflated: not-text', async () => {
    const bad = new Uint8Array([0x61, 0xc3, 0x28, 0xff]);
    await expectCode(readZip(build([{ name: 'a.md', data: bad }]), all), 'not-text');
    await expectCode(readZip(build([deflated('a.md', bad)]), all), 'not-text');
  });

  test('not a zip at all: not-zip', async () => {
    await expectCode(readZip(enc.encode('# just a note\n'), all), 'not-zip');
    await expectCode(readZip(new Uint8Array(), all), 'not-zip');
    await expectCode(readZip(new Uint8Array(100000).fill(7), all), 'not-zip');
  });

  test('an archive over maxArchiveBytes: too-large, before anything is parsed', async () => {
    // Not even a zip: the size check has to come first.
    await expectCode(readZip(new Uint8Array(SMALL.maxArchiveBytes + 1), all, SMALL), 'too-large');
  });

  test('the default limits are the ones in the plan', () => {
    expect(ZIP_LIMITS).toEqual({
      maxArchiveBytes: 50 * 1024 * 1024,
      maxEntries: 10_000,
      maxEntryBytes: 50 * 1024 * 1024,
      maxTotalBytes: 100 * 1024 * 1024,
    });
  });

  test('an end record found by scanning back past a comment', async () => {
    // A legal comment after the end record: the scan has to find it.
    const base = build([stored('a.md', 'x')], { eocd: { comment: 5 } });
    const withComment = new Uint8Array(base.length + 5);
    withComment.set(base);
    withComment.set(enc.encode('hello'), base.length);
    expect(await readZip(withComment, all)).toEqual([{ name: 'a.md', text: 'x' }]);
  });

  test('a comment length running past the end of the file: corrupt', async () => {
    await expectCode(readZip(build([stored('a.md', 'x')], { eocd: { comment: 50 } }), all), 'corrupt');
  });
});

describe('readZip: no DecompressionStream', () => {
  const saved = globalThis.DecompressionStream;
  afterEach(() => {
    globalThis.DecompressionStream = saved;
  });

  test('a deflated entry fails with no-inflate; a stored one still reads', async () => {
    // @ts-expect-error simulating a browser without it
    delete globalThis.DecompressionStream;
    await expectCode(readZip(build([deflated('a.md', 'hello')]), all), 'no-inflate');
    expect(await readZip(build([stored('a.md', 'hello')]), all)).toEqual([
      { name: 'a.md', text: 'hello' },
    ]);
  });

  test('a DecompressionStream that throws on deflate-raw also gives no-inflate', async () => {
    globalThis.DecompressionStream = class {
      constructor() {
        throw new TypeError('unsupported format');
      }
    } as unknown as typeof DecompressionStream;
    await expectCode(readZip(build([deflated('a.md', 'hello')]), all), 'no-inflate');
  });
});

// ---------------------------------------------------------------------------
// Names without flag bit 11, as real tools write them.
// ---------------------------------------------------------------------------

const FIXTURES = join(process.cwd(), 'tests', 'fixtures', 'unzip');
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));
const nfd = (s: string) => s.normalize('NFD');
const nfdNote = nfd('Génesis');

describe('readZip: names', () => {
  test('UTF-8 (NFD) without flag 11, as macOS and iOS write it: read, not normalised', async () => {
    const name = enc.encode(`notes/${nfdNote}.md`);
    const got = await readZip(build([{ name, data: enc.encode('x'), flags: 0 }]), all);
    expect(got).toEqual([{ name: `notes/${nfdNote}.md`, text: 'x' }]);
    expect(got[0].name).not.toBe(`notes/${'Génesis'.normalize('NFC')}.md`);
  });

  test('CP437 without flag 11, as older Windows writes it', async () => {
    // 0x82 = é, 0xA4 = ñ in CP437; the bytes are not valid UTF-8.
    const name = new Uint8Array([...enc.encode('notes/G'), 0x82, ...enc.encode('nesis-'), 0xa4, ...enc.encode('.md')]);
    const got = await readZip(build([{ name, data: enc.encode('x'), flags: 0 }]), all);
    expect(got[0].name).toBe('notes/Génesis-ñ.md');
  });

  test('no CP437 byte decodes to a separator, dot or NUL', async () => {
    const high = new Uint8Array(128).map((_, i) => 0x80 + i);
    // Bytes 0x80..0xFF are not valid UTF-8 as a run, so this takes the CP437 path.
    const got = await readZip(build([{ name: high, data: enc.encode('x'), flags: 0 }]), all);
    expect(got[0].name).toHaveLength(128);
    expect(got[0].name).not.toMatch(/[\\/.\0]/);
  });

  test('rv-crafted macos.zip: data descriptors, NFD names, __MACOSX/._ entries', async () => {
    const got = await readZip(fixture('macos.zip'), (n) =>
      /^export\/(scriptura\.json|notes\/[^/]+\.md)$/.test(n)
    );
    expect(got.map((e) => e.name).sort()).toEqual(
      ['export/scriptura.json', `export/notes/${nfdNote}.md`].sort()
    );
    expect(got.find((e) => e.name === 'export/scriptura.json')?.text).toContain('scriptura-backup');
    expect(got.find((e) => e.name.endsWith('.md'))?.text).toContain('hola');
  });

  test('rv-crafted macos.zip: the __MACOSX entries are offered, so the caller can ignore them', async () => {
    const offered: string[] = [];
    await readZip(fixture('macos.zip'), (n) => (offered.push(n), false));
    expect(offered.some((n) => n.startsWith('__MACOSX/export/notes/._'))).toBe(true);
    expect(offered.some((n) => n.endsWith('/'))).toBe(false);
  });

  test('rv-crafted macos-ascii.zip and windows-cp437.zip', async () => {
    const mac = await readZip(fixture('macos-ascii.zip'), (n) => n.startsWith('export/'));
    expect(mac.map((e) => e.name)).toEqual(['export/notes/Genesis.md']);
    const win = await readZip(fixture('windows-cp437.zip'), all);
    expect(win.map((e) => e.name).sort()).toEqual(['notes/Génesis.md', 'notes/plain.md']);
  });

  withZip('non-ASCII names from the system zip (Info-ZIP sets flag 11)', async () => {
    const work = mkdtempSync(join(tmpdir(), 'scriptura-unzip-'));
    try {
      mkdirSync(join(work, 'src', 'notes'), { recursive: true });
      writeFileSync(join(work, 'src', 'notes', 'Génesis 日本語.md'), '# é\n');
      execFileSync('zip', ['-q', '-r', join(work, 'o.zip'), 'notes'], { cwd: join(work, 'src') });
      const got = await readZip(new Uint8Array(readFileSync(join(work, 'o.zip'))), all);
      expect(got).toEqual([{ name: 'notes/Génesis 日本語.md', text: '# é\n' }]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  withZip('a data-descriptor archive streamed through a pipe (zip -r - | ...)', async () => {
    const work = mkdtempSync(join(tmpdir(), 'scriptura-unzip-'));
    try {
      mkdirSync(join(work, 'src', 'notes'), { recursive: true });
      writeFileSync(join(work, 'src', 'notes', 'a.md'), '# a\n'.repeat(500));
      const zip = execFileSync('zip', ['-q', '-r', '-D', '-', 'notes'], { cwd: join(work, 'src'), maxBuffer: 1 << 24 });
      // Streaming output sets flag bit 3: the local header carries zero sizes.
      expect(new DataView(zip.buffer, zip.byteOffset).getUint16(6, true) & 8).toBe(8);
      const got = await readZip(new Uint8Array(zip), all);
      expect(got).toEqual([{ name: 'notes/a.md', text: '# a\n'.repeat(500) }]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test('rv-crafted stored-dd.zip (stored with a data descriptor) and trailing.zip (padding after the end)', async () => {
    expect(await readZip(fixture('stored-dd.zip'), all)).toEqual([{ name: 'notes/a.md', text: '# a\n' }]);
    // A zip with junk after the end record: the scan back still finds the record.
    expect(await readZip(fixture('trailing.zip'), all)).toEqual([{ name: 'notes/a.md', text: '# a\n' }]);
  });

  test('an empty deflated entry reads as an empty string', async () => {
    expect(await readZip(fixture('empty-deflate.zip'), all)).toEqual([{ name: 'notes/e.md', text: '' }]);
    // And the one our own helper builds (a bare final stored block).
    expect(await readZip(build([deflated('e.md', '')]), all)).toEqual([{ name: 'e.md', text: '' }]);
  });

  test('a name in an error detail is quoted and cut to 100 characters', async () => {
    const long = `notes/${'a'.repeat(5000)}\n\u0000.md`;
    const err = await readZip(build([{ name: long, data: new Uint8Array([0xff]) }]), all).catch((e: unknown) => e);
    expect((err as ImportError).code).toBe('not-text');
    expect((err as ImportError).message.length).toBeLessThan(160);
    expect((err as ImportError).message).not.toMatch(/[\u0000-\u001f]/);
  });

  test('a long name with control characters, escaped (control chars shown as escapes)', async () => {
    const err = await readZip(build([{ name: 'a\nb\u0007.md', data: new Uint8Array([0xff]) }]), all).catch((e: unknown) => e);
    expect((err as ImportError).message).toContain('a\\nb\\u0007.md');
  });
});

describe('readZip: entries we do not read', () => {
  test('unwanted entries with an unsupported method, or encrypted, or an unreadable name, do not fail the archive', async () => {
    const wantedA = (n: string) => n === 'notes/a.md';
    for (const f of ['unwanted-lzma.zip', 'unwanted-encrypted.zip', 'bad-utf8-unwanted.zip']) {
      expect(await readZip(fixture(f), wantedA)).toEqual([{ name: 'notes/a.md', text: '# a\n' }]);
    }
  });

  test('...but a wanted entry with an unsupported method or encryption still refuses', async () => {
    await expectCode(readZip(fixture('unwanted-lzma.zip'), all), 'unsupported-zip');
    await expectCode(readZip(fixture('unwanted-encrypted.zip'), all), 'unsupported-zip');
  });

  test('structural problems still fail the archive even for unwanted entries', async () => {
    const zip = build([stored('a.md', 'x'), stored('b.md', 'y', { over: { diskStart: 1 } })]);
    await expectCode(readZip(zip, (n) => n === 'a.md'), 'unsupported-zip');
  });
});

describe('readZip: duplicates and overlap', () => {
  test('two wanted entries with the same name: corrupt', async () => {
    await expectCode(readZip(fixture('duplicate.zip'), (n) => n === 'scriptura.json'), 'corrupt');
  });

  test('duplicate scriptura.json, equal after NFC or case folding: corrupt', async () => {
    await expectCode(
      readZip(build([stored('export/scriptura.json', '{}'), stored('Export/Scriptura.JSON', '{}')]), all),
      'corrupt'
    );
  });

  test('two backups in different folders: corrupt, since neither can be picked over the other', async () => {
    await expectCode(
      readZip(build([stored('a/scriptura.json', '{}'), stored('b/scriptura.json', '{}')]), all),
      'corrupt'
    );
  });

  test('one backup beside notes of the same name in other folders reads', async () => {
    const got = await readZip(build([stored('a/scriptura.json', '{}'), stored('b/notes/x.md', 'x')]), all);
    expect(got.map((e) => e.name)).toEqual(['a/scriptura.json', 'b/notes/x.md']);
  });

  test('other duplicate names are all returned, in archive order', async () => {
    const zip = build([
      stored('notes/A.md', '1'),
      stored('notes/a.md', '2'),
      stored('notes/Stra\u00dfe.md', '3'),
      stored('notes/A.md', '4'),
    ]);
    const got = await readZip(zip, all);
    expect(got.map((e) => e.text)).toEqual(['1', '2', '3', '4']);
  });

  test('duplicates of an entry that is not wanted are harmless', async () => {
    const got = await readZip(fixture('duplicate.zip'), () => false);
    expect(got).toEqual([]);
  });

  test('data reaching into the central directory: corrupt', async () => {
    // One byte more than the entry holds still fits in the file, but crosses into the
    // directory. The CRC is that of the 4 bytes it would read (the entry plus the first
    // byte of the directory, its 'P'), so only the directory bound can refuse it.
    const zip = build([stored('a.md', 'xyz', { over: { compressedSize: 4, size: 4, crc: crc32(enc.encode('xyzP')) } })]);
    await expectCode(readZip(zip, all), 'corrupt');
  });
});

describe('readZip: a fake end record in the archive comment', () => {
  // Documented behaviour: the scan runs from the end and takes the LAST signature,
  // so one planted in the comment wins. The reader then sees an empty archive (the
  // fake says zero entries) and reads nothing: it can hide entries, never invent
  // them, and the caller reports "nothing to import". Info-ZIP's unzip scans the
  // same way, so both tools agree on what such a file contains.
  test('the last signature wins: reads as an empty archive', async () => {
    expect(await readZip(fixture('fake-eocd-comment.zip'), all)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The inflater: backpressure and cancellation (Node honours backpressure, Chromium
// does not, so what we can check here is how the input is fed and that it stops).
// ---------------------------------------------------------------------------

describe('readZip: feeding the inflater', () => {
  const Real = globalThis.DecompressionStream;
  let writes: number[];
  let cancelled: boolean;
  beforeEach(() => {
    writes = [];
    cancelled = false;
    // A spy: the real stream, with every written chunk's length recorded and the
    // teardown noticed.
    globalThis.DecompressionStream = class {
      readable: ReadableStream<Uint8Array>;
      writable: WritableStream<Uint8Array>;
      constructor(format: CompressionFormat) {
        const real = new Real(format);
        const w = real.writable.getWriter();
        const r = real.readable.getReader();
        // Reads pass through; a cancel of the output is what tells us the reader gave up.
        this.readable = new ReadableStream<Uint8Array>({
          async pull(controller) {
            const step = await r.read();
            if (step.done) controller.close();
            else controller.enqueue(step.value);
          },
          cancel(reason) {
            cancelled = true;
            return r.cancel(reason);
          },
        });
        this.writable = new WritableStream<Uint8Array>({
          write(chunk) {
            writes.push(chunk.length);
            return w.write(chunk as Uint8Array<ArrayBuffer>);
          },
          close: () => w.close(),
          abort: (reason) => w.abort(reason),
        });
      }
    } as unknown as typeof DecompressionStream;
  });
  afterEach(() => {
    globalThis.DecompressionStream = Real;
  });

  test('compressed input arrives in slices of at most 4 KB, not in one write', async () => {
    // Incompressible-ish data so the compressed entry spans many slices.
    let seed = 12345;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 16) % 36;
    const text = Array.from({ length: 40_000 }, () => rnd().toString(36)).join('');
    const spec = deflated('a.md', text);
    expect(spec.data.length).toBeGreaterThan(8192);
    const got = await readZip(build([spec]), all, { ...SMALL, maxEntryBytes: 1 << 20, maxTotalBytes: 1 << 20 });
    expect(got[0].text).toBe(text);
    expect(writes.length).toBeGreaterThan(1);
    expect(Math.max(...writes)).toBeLessThanOrEqual(4096);
    expect(writes.reduce((a, b) => a + b, 0)).toBe(spec.data.length);
  });

  test('a bomb is cancelled: the output stream is cancelled', async () => {
    const spec = deflated('bomb.md', new Uint8Array(20 * 1024 * 1024), { over: { size: 100 } });
    await expectCode(readZip(build([spec]), all, SMALL), 'too-large');
    expect(cancelled).toBe(true);
  });

  test('inflation stops at the cap: only the first slices of a huge bomb are ever written', async () => {
    // 256 MB of zeros is ~250 KB deflated (about 60 slices); the cap is 64 KB, which
    // the first slice already passes, so most of the input must stay unread.
    const spec = deflated('bomb.md', new Uint8Array(256 * 1024 * 1024), { over: { size: 60 * 1024 } });
    expect(spec.data.length).toBeGreaterThan(40 * 4096);
    await expectCode(readZip(build([spec]), all, SMALL), 'too-large');
    expect(cancelled).toBe(true);
    // Node buffers a little ahead of the reader; what matters is that most of the input is never fed.
    expect(writes.length).toBeLessThan(spec.data.length / 4096 / 2);
  });
});
