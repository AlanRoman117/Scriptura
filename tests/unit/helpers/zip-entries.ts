/** Reads a store-only zip back out of its bytes, for tests of what the export wrote. */
const u16 = (bytes: Uint8Array, at: number) => bytes[at] | (bytes[at + 1] << 8);
const u32 = (bytes: Uint8Array, at: number) => (u16(bytes, at) | (u16(bytes, at + 2) << 16)) >>> 0;

/**
 * Every entry in a store-only zip, from its central directory: the path, and
 * the bytes the local header points at. A zip with two entries at one path is
 * listed twice, which is the point of reading it rather than the writer.
 */
export async function entries(zip: Blob): Promise<{ name: string; text: string }[]> {
  const bytes = new Uint8Array(await zip.arrayBuffer());
  const decoder = new TextDecoder();
  const end = bytes.length - 22;
  expect(u32(bytes, end)).toBe(0x06054b50);
  const count = u16(bytes, end + 10);
  let at = u32(bytes, end + 16);
  const found: { name: string; text: string }[] = [];
  for (let i = 0; i < count; i++) {
    expect(u32(bytes, at)).toBe(0x02014b50);
    const size = u32(bytes, at + 24);
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    const local = u32(bytes, at + 42);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    expect(u32(bytes, local)).toBe(0x04034b50);
    const data = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    found.push({ name, text: decoder.decode(bytes.subarray(data, data + size)) });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return found;
}

