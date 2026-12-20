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
  maxEntryBytes: 8 * 1024 * 1024,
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

const FLAG_ENCRYPTED = 1 << 0;
/** Strong encryption; also encrypted, whatever bit 0 says. */
const FLAG_STRONG = 1 << 6;
const FLAG_UTF8 = 1 << 11;

/** One central directory record, already checked for the things we refuse. */
interface Record {
  name: string;
  /** The name's raw bytes, to compare with the local header's. */
  nameBytes: Uint8Array;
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
  let total = 0;
  for (const rec of records) {
    // A directory is only a name; there is nothing to read and nothing to offer.
    if (rec.name.endsWith('/')) continue;
    if (!wanted(rec.name)) continue;

    // The declared size is only a promise, but an honest archive over the limit
    // can be refused without inflating anything.
    if (rec.size > limits.maxEntryBytes) throw new ImportError('too-large', rec.name);

    const raw = locateData(bytes, view, rec);
    const data =
      rec.method === 0
        ? readStored(raw, rec)
        : await inflate(raw, rec, limits.maxEntryBytes, limits.maxTotalBytes - total);
    total += data.length;
    if (total > limits.maxTotalBytes) throw new ImportError('too-large', 'total');

    if (crc32(data) !== rec.crc) throw new ImportError('corrupt', `checksum: ${rec.name}`);

    try {
      // `fatal` turns bad UTF-8 into an error instead of U+FFFD. A BOM is kept in
      // the text (`ignoreBOM`): dropping it is the caller's business.
      out.push({
        name: rec.name,
        text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data),
      });
    } catch {
      throw new ImportError('not-text', rec.name);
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

    if (flags & (FLAG_ENCRYPTED | FLAG_STRONG)) throw new ImportError('unsupported-zip', 'encrypted');
    if (method !== 0 && method !== 8) throw new ImportError('unsupported-zip', `method ${method}`);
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
      nameBytes,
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
 * UTF-8 when the archive says so (flag bit 11), otherwise ASCII only. The legacy
 * code page (CP437 or whatever the sender's system used) cannot be told apart
 * from garbage, so a guess would turn one name into another; refusing is honest.
 */
function decodeName(nameBytes: Uint8Array, flags: number): string {
  if (flags & FLAG_UTF8) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    } catch {
      throw new ImportError('corrupt', 'name is not UTF-8');
    }
  }
  let name = '';
  for (const b of nameBytes) {
    if (b > 0x7f) throw new ImportError('unsupported-zip', 'name encoding');
    name += String.fromCharCode(b);
  }
  return name;
}

/** Check the local header against the central record and return the entry's stored bytes. */
function locateData(bytes: Uint8Array, view: DataView, rec: Record): Uint8Array {
  const p = rec.localOffset;
  if (p + LOCAL_MIN > bytes.length || view.getUint32(p, true) !== SIG_LOCAL) {
    throw new ImportError('corrupt', `local header: ${rec.name}`);
  }
  const nameLength = view.getUint16(p + 26, true);
  const extraLength = view.getUint16(p + 28, true);
  const nameStart = p + LOCAL_MIN;
  const dataStart = nameStart + nameLength + extraLength;
  const dataEnd = dataStart + rec.compressedSize;
  if (dataEnd > bytes.length) throw new ImportError('corrupt', `data past end: ${rec.name}`);

  // The two copies of the name must agree, or the central directory is describing
  // some other entry than the one we would read.
  const local = bytes.subarray(nameStart, nameStart + nameLength);
  if (local.length !== rec.nameBytes.length || local.some((b, i) => b !== rec.nameBytes[i])) {
    throw new ImportError('corrupt', `local name: ${rec.name}`);
  }
  return bytes.subarray(dataStart, dataEnd);
}

function readStored(raw: Uint8Array, rec: Record): Uint8Array {
  if (rec.compressedSize !== rec.size) throw new ImportError('corrupt', `stored size: ${rec.name}`);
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
  const cap = Math.min(rec.size, maxEntryBytes);
  const out = new Uint8Array(cap);
  let count = 0;

  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  // A failure on the writing side surfaces from `read()` as well; this only keeps
  // the same rejection from also being reported as unhandled.
  const feed = writer.write(raw as Uint8Array<ArrayBuffer>).then(() => writer.close());
  feed.catch(() => {});

  try {
    for (;;) {
      let step: ReadableStreamReadResult<Uint8Array>;
      try {
        step = await reader.read();
      } catch {
        // Not a valid deflate stream, or cut short.
        throw new ImportError('corrupt', `inflate: ${rec.name}`);
      }
      if (step.done) break;
      count += step.value.length;
      if (count > cap) {
        // Past what the header promised or the limits allow: stop reading now.
        throw new ImportError('too-large', rec.name);
      }
      if (count > totalLeft) throw new ImportError('too-large', 'total');
      out.set(step.value, count - step.value.length);
    }
  } finally {
    // Release the stream whichever way we leave, without waiting on it.
    reader.cancel().catch(() => {});
    writer.abort().catch(() => {});
  }

  if (count !== rec.size) throw new ImportError('corrupt', `size: ${rec.name}`);
  return out;
}
