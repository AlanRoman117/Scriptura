/**
 * A minimal ZIP reader — the counterpart of `zip.ts`, no dependency.
 *
 * Import opens files the user was handed by somebody else's device, so every
 * byte here is hostile until it has been checked. The reader therefore:
 *
 *  - reads only what it needs (the entries `wanted` accepts) and returns them as
 *    text; it never extracts to a path, so a name like `../evil.md` is only ever
 *    a string the caller may refuse, never somewhere something is written;
 *  - trusts no length from the file: every offset and size is checked against the
 *    buffer, and inflated bytes are *counted while inflating*, because the size a
 *    header declares is exactly what a zip bomb lies about;
 *  - never fails an archive over a name it cannot read: such an entry is skipped;
 *  - opens what real tools produce (store, as our own export; deflate, as macOS,
 *    Windows and `zip` re-compress it) and refuses everything else by name:
 *    ZIP64, split archives, encryption, other methods.
 *
 * Inflating uses the browser's `DecompressionStream('deflate-raw')`, so there is
 * no deflate implementation to audit. Where a browser lacks it, store-only
 * archives (every export of ours) still open and the rest says `no-inflate`.
 *
 * Checked against the system `zip` and our own writer in tests/unit/unzip.test.ts.
 */

import { ImportError } from './import-error';
import { crc32 } from './zip';

export interface ZipLimits {
  /** The whole archive file, checked before anything is parsed. */
  maxArchiveBytes: number;
  /** Central directory records. */
  maxEntries: number;
  /** One inflated entry. */
  maxEntryBytes: number;
  /** All inflated entries read from one archive, together. */
  maxTotalBytes: number;
}

export const ZIP_LIMITS: ZipLimits = {
  maxArchiveBytes: 50 * 1024 * 1024,
  maxEntries: 10_000,
  // As large as the archive: the app's own scriptura.json can pass 8 MiB (40,000
  // highlights pretty-printed), and the same file picked alone is allowed that much.
  maxEntryBytes: 50 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
};

export interface ZipText {
  name: string;
  text: string;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

const EOCD_MIN = 22;
/** The EOCD is the last thing in the file, followed only by a comment of at most 65,535 bytes. */
const EOCD_SCAN = EOCD_MIN + 0xffff;
const CENTRAL_MIN = 46;
const LOCAL_MIN = 30;
/** Compressed bytes fed to the inflater per step. */
const SLICE = 4096;

const FLAG_ENCRYPTED = 1 << 0;
/** Strong encryption; also encrypted, whatever bit 0 says. */
const FLAG_STRONG = 1 << 6;
const FLAG_UTF8 = 1 << 11;

/**
 * The high half of code page 437, which APPNOTE names as the default encoding
 * of a name when flag bit 11 is clear and which older Windows Explorer writes.
 * None of these is `/`, `\\`, `.` or NUL, so decoding cannot invent a path.
 */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

/** An attacker-chosen name, shortened and quoted so it is safe to put in a message. */
const shown = (name: string) => JSON.stringify(name.length > 100 ? `${name.slice(0, 100)}…` : name);

/** Names are compared the way a filesystem would: canonically equal, case-insensitive. */
const nameKey = (name: string) => name.normalize('NFC').toUpperCase().toLowerCase();

/** One central directory record. Structure is checked; what we refuse to read is checked only if wanted. */
interface Record {
  /** The decoded name, or null when it could not be decoded (the entry is then skipped). */
  name: string | null;
  flags: number;
  /** The name's raw bytes, to compare with the local header's. */
  nameBytes: Uint8Array;
  /** Where the central directory starts: no entry's data may reach into it. */
  cdOffset: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

/** A zip starts with a local header, or — when empty — straight with the end record. */
export function looksLikeZip(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (
    (bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06)
  );
}

/**
 * Read the entries `wanted` accepts, as strict UTF-8 text.
 *
 * `wanted` sees every name exactly as stored, except directory entries (a name
 * ending `/`), which are never offered. Throws `ImportError`; see its codes.
 */
export async function readZip(
  bytes: Uint8Array,
  wanted: (name: string) => boolean,
  limits: ZipLimits = ZIP_LIMITS
): Promise<ZipText[]> {
  // Size first, before a single byte is interpreted.
  if (bytes.length > limits.maxArchiveBytes) throw new ImportError('too-large', 'archive');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const records = readCentralDirectory(bytes, view, limits);

  const out: ZipText[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const rec of records) {
    // A name we cannot read is skipped, never an error: it cannot be wanted.
    if (rec.name === null) continue;
    // A directory is only a name; there is nothing to read and nothing to offer.
    if (rec.name.endsWith('/')) continue;
    if (!wanted(rec.name)) continue;

    // From here the entry is one we will read, so what we refuse to read counts.
    // An unwanted entry may be anything; it is never opened.
    if (rec.flags & (FLAG_ENCRYPTED | FLAG_STRONG)) {
      throw new ImportError('unsupported-zip', `encrypted: ${shown(rec.name)}`);
    }
    if (rec.method !== 0 && rec.method !== 8) {
      throw new ImportError('unsupported-zip', `method ${rec.method}: ${shown(rec.name)}`);
    }
    // Two backups in one archive cannot both be the real one, wherever each
    // sits (`a/scriptura.json` beside `b/scriptura.json` too), and picking by
    // order would be a guess; refuse. Other duplicate names (A.md and a.md from
    // Linux, Straße.md and Strasse.md) are all returned in archive order: the
    // caller tells notes apart by id and content.
    if (nameKey(rec.name).split('/').pop() === 'scriptura.json') {
      if (seen.size > 0) throw new ImportError('corrupt', `a second backup: ${shown(rec.name)}`);
      seen.add(rec.name);
    }

    // The declared size is only a promise, but an honest archive over the limit
    // can be refused without inflating anything.
    if (rec.size > limits.maxEntryBytes) throw new ImportError('too-large', shown(rec.name));
    if (rec.size > limits.maxTotalBytes - total) throw new ImportError('too-large', 'total');

    const raw = locateData(bytes, view, rec);
    const data =
      rec.method === 0
        ? readStored(raw, rec)
        : await inflate(raw, rec, limits.maxEntryBytes, limits.maxTotalBytes - total);
    total += data.length;
    if (total > limits.maxTotalBytes) throw new ImportError('too-large', 'total');

    if (crc32(data) !== rec.crc) throw new ImportError('corrupt', `checksum: ${shown(rec.name)}`);

    try {
      // `fatal` turns bad UTF-8 into an error instead of U+FFFD. A BOM is kept in
      // the text (`ignoreBOM`): dropping it is the caller's business.
      out.push({
        name: rec.name,
        text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data),
      });
    } catch {
      throw new ImportError('not-text', shown(rec.name));
    }
  }
  return out;
}

/** Find the end record and parse every central directory record, refusing what we do not read. */
function readCentralDirectory(bytes: Uint8Array, view: DataView, limits: ZipLimits): Record[] {
  const eocd = findEocd(bytes, view);
  if (eocd < 0) {
    // A zip that lost its tail (truncated download) still starts like one.
    throw new ImportError(looksLikeZip(bytes) ? 'corrupt' : 'not-zip', 'no end record');
  }

  const disk = view.getUint16(eocd + 4, true);
  const cdDisk = view.getUint16(eocd + 6, true);
  const countOnDisk = view.getUint16(eocd + 8, true);
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const commentLength = view.getUint16(eocd + 20, true);

  // ZIP64 puts the real values elsewhere and fills these with all-ones; a
  // locator right before the end record says the same. Nothing we export needs it.
  if (
    count === 0xffff ||
    countOnDisk === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    (eocd >= 20 && view.getUint32(eocd - 20, true) === SIG_ZIP64_LOCATOR)
  ) {
    throw new ImportError('unsupported-zip', 'zip64');
  }
  if (disk !== 0 || cdDisk !== 0 || countOnDisk !== count) {
    throw new ImportError('unsupported-zip', 'multi-disk');
  }
  // The comment must end with the file; anything else is not an archive we understand.
  if (eocd + EOCD_MIN + commentLength > bytes.length) throw new ImportError('corrupt', 'comment');

  if (count > limits.maxEntries) throw new ImportError('too-many-files', String(count));
  if (cdOffset + cdSize > eocd) throw new ImportError('corrupt', 'central directory');

  const records: Record[] = [];
  let p = cdOffset;
  const end = cdOffset + cdSize;
  for (let i = 0; i < count; i++) {
    if (p + CENTRAL_MIN > end || view.getUint32(p, true) !== SIG_CENTRAL) {
      throw new ImportError('corrupt', 'central record');
    }
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const compressedSize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const startDisk = view.getUint16(p + 34, true);
    const localOffset = view.getUint32(p + 42, true);

    if (
      compressedSize === 0xffffffff ||
      size === 0xffffffff ||
      localOffset === 0xffffffff ||
      startDisk === 0xffff
    ) {
      throw new ImportError('unsupported-zip', 'zip64');
    }
    if (startDisk !== 0) throw new ImportError('unsupported-zip', 'multi-disk');

    const next = p + CENTRAL_MIN + nameLength + extraLength + commentLen;
    if (next > end) throw new ImportError('corrupt', 'central record length');

    const nameBytes = bytes.subarray(p + CENTRAL_MIN, p + CENTRAL_MIN + nameLength);
    records.push({
      name: decodeName(nameBytes, flags),
      flags,
      nameBytes,
      cdOffset,
      method,
      crc,
      compressedSize,
      size,
      localOffset,
    });
    p = next;
  }
  return records;
}

/** The last end-of-central-directory signature within the window a legal comment allows. */
function findEocd(bytes: Uint8Array, view: DataView): number {
  const lowest = Math.max(0, bytes.length - EOCD_SCAN);
  for (let p = bytes.length - EOCD_MIN; p >= lowest; p--) {
    if (view.getUint32(p, true) === SIG_EOCD) return p;
  }
  return -1;
}

/**
 * Decode an entry name, or null when it cannot be read (the entry is skipped).
 *
 * Flag bit 11 says UTF-8, strictly. Without it the real world is mixed: macOS
 * and iOS write UTF-8 (decomposed) without the flag, older Windows writes CP437.
 * So: pure ASCII is itself; else bytes that decode as strict UTF-8 are taken as
 * such (CP437 text is almost never valid UTF-8 by accident); else CP437, the
 * format's own default. No normalisation here: the caller decides what names mean.
 */
function decodeName(nameBytes: Uint8Array, flags: number): string | null {
  const utf8 = () => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    } catch {
      return null;
    }
  };
  if (flags & FLAG_UTF8) return utf8();
  if (nameBytes.every((b) => b < 0x80)) {
    let ascii = '';
    for (const b of nameBytes) ascii += String.fromCharCode(b);
    return ascii;
  }
  return utf8() ?? Array.from(nameBytes, (b) => (b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80])).join('');
}

/** Check the local header against the central record and return the entry's stored bytes. */
function locateData(bytes: Uint8Array, view: DataView, rec: Record): Uint8Array {
  const p = rec.localOffset;
  if (p + LOCAL_MIN > bytes.length || view.getUint32(p, true) !== SIG_LOCAL) {
    throw new ImportError('corrupt', `local header: ${shown(rec.name!)}`);
  }
  const nameLength = view.getUint16(p + 26, true);
  const extraLength = view.getUint16(p + 28, true);
  const nameStart = p + LOCAL_MIN;
  const dataStart = nameStart + nameLength + extraLength;
  const dataEnd = dataStart + rec.compressedSize;
  // Data must end before the central directory begins; one that runs into it, or
  // past the file, is lying about its size.
  if (dataEnd > rec.cdOffset || dataEnd > bytes.length) {
    throw new ImportError('corrupt', `data past end: ${shown(rec.name!)}`);
  }

  // The two copies of the name must agree, or the central directory is describing
  // some other entry than the one we would read.
  const local = bytes.subarray(nameStart, nameStart + nameLength);
  if (local.length !== rec.nameBytes.length || local.some((b, i) => b !== rec.nameBytes[i])) {
    throw new ImportError('corrupt', `local name: ${shown(rec.name!)}`);
  }
  return bytes.subarray(dataStart, dataEnd);
}

function readStored(raw: Uint8Array, rec: Record): Uint8Array {
  if (rec.compressedSize !== rec.size) throw new ImportError('corrupt', `stored size: ${shown(rec.name!)}`);
  return raw;
}

/**
 * Inflate one entry, counting as it goes.
 *
 * The output is collected chunk by chunk and the count is checked after each
 * one, so a bomb is cut off after at most one chunk past the limit rather than
 * after it has filled memory. Writing and reading run side by side: a stream
 * that is only written to would stall once its buffer filled.
 */
async function inflate(
  raw: Uint8Array,
  rec: Record,
  maxEntryBytes: number,
  totalLeft: number
): Promise<Uint8Array> {
  let stream: DecompressionStream;
  try {
    if (typeof DecompressionStream === 'undefined') throw new Error('missing');
    stream = new DecompressionStream('deflate-raw');
  } catch {
    throw new ImportError('no-inflate');
  }

  // Never past the declared size, never past the limits: the tightest wins. The
  // output buffer is sized from it, so a lie in the header cannot buy memory.
  const cap = Math.min(rec.size, maxEntryBytes, totalLeft);
  const out = new Uint8Array(cap);
  let count = 0;

  // Feed the compressed bytes a slice at a time, and only when the pipe asks.
  // One big write is inflated whole by some browsers (Chromium measured: a 2 MB
  // archive became 2 GB in memory before the first count ran); a slice of
  // SLICE bytes inflates to at most ~1000x that, so the count below stays ahead
  // of memory. `highWaterMark: 0` makes pull() run only on demand.
  let at = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      pull(controller) {
        if (at >= raw.length) return controller.close();
        controller.enqueue(raw.subarray(at, at + SLICE) as Uint8Array<ArrayBuffer>);
        at += SLICE;
      },
    },
    { highWaterMark: 0 }
  );
  const reader = source.pipeThrough(stream as ReadableWritablePair<Uint8Array, Uint8Array<ArrayBuffer>>).getReader();

  try {
    for (;;) {
      let step: ReadableStreamReadResult<Uint8Array>;
      try {
        step = await reader.read();
      } catch {
        // Not a valid deflate stream, or cut short.
        throw new ImportError('corrupt', `inflate: ${shown(rec.name!)}`);
      }
      if (step.done) break;
      count += step.value.length;
      if (count > cap) {
        // Past what the header promised or the limits allow: stop now.
        throw new ImportError('too-large', shown(rec.name!));
      }
      if (count > totalLeft) throw new ImportError('too-large', 'total');
      out.set(step.value, count - step.value.length);
    }
  } finally {
    // Cancelling the readable aborts the pipe: the source stops being pulled and
    // the decompressor is torn down, whichever way we leave.
    reader.cancel().catch(() => {});
  }

  if (count !== rec.size) throw new ImportError('corrupt', `size: ${shown(rec.name!)}`);
  return out;
}
