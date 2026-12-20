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
  test('deflate bomb whose header declares a small size: too-large, stopped mid-stream', async () => {
    const zeros = new Uint8Array(20 * 1024 * 1024); // 20 MB of zeros, a few KB deflated
    const spec = deflated('bomb.md', zeros, { over: { size: 100 } });
    expect(spec.data.length).toBeLessThan(100 * 1024);
    await expectCode(readZip(build([spec]), all, SMALL), 'too-large');
  });

  test('deflate bomb whose header declares a size over the entry limit: too-large', async () => {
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

  test('non-ASCII name without flag bit 11: unsupported-zip', async () => {
    const zip = build([{ name: new Uint8Array([0x82, 0x2e, 0x6d, 0x64]), data: enc.encode('x'), flags: 0 }]);
    await expectCode(readZip(zip, all), 'unsupported-zip');
  });

  test('an ASCII name without flag bit 11 is fine', async () => {
    expect(await readZip(build([stored('a.md', 'x', { flags: 0 })]), all)).toEqual([
      { name: 'a.md', text: 'x' },
    ]);
  });

  test('invalid UTF-8 in a name that claims flag bit 11: corrupt', async () => {
    const zip = build([{ name: new Uint8Array([0xc3, 0x28]), data: enc.encode('x'), flags: 0x0800 }]);
    await expectCode(readZip(zip, all), 'corrupt');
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
      maxEntryBytes: 8 * 1024 * 1024,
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
