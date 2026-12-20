import struct, zlib, sys, os, unicodedata
out = sys.argv[1]
os.makedirs(out, exist_ok=True)

def build(entries, comment=b'', dd=False, trailing=b''):
    # entries: (name_bytes, content_bytes, method, flags, local_off_override)
    body = bytearray(); cd = bytearray()
    for e in entries:
        name, content, method, flags = e[:4]
        data = content if method == 0 else (zlib.compressobj(9, zlib.DEFLATED, -15).compress(content) + zlib.compressobj(9, zlib.DEFLATED, -15).flush() if False else None)
        if method == 8:
            c = zlib.compressobj(9, zlib.DEFLATED, -15); data = c.compress(content) + c.flush()
        elif method != 0:
            data = content
        crc = zlib.crc32(content) & 0xffffffff
        off = len(body) if len(e) < 5 or e[4] is None else e[4]
        f = flags | (0x8 if dd else 0)
        lcrc, lcs, lus = (0, 0, 0) if dd else (crc, len(data), len(content))
        if len(e) < 5 or e[4] is None:
            body += struct.pack('<IHHHHHIIIHH', 0x04034b50, 20, f, method, 0, 0, lcrc, lcs, lus, len(name), 0) + name + data
            if dd: body += struct.pack('<IIII', 0x08074b50, crc, len(data), len(content))
        cd += struct.pack('<IHHHHHHIIIHHHHHII', 0x02014b50, 0x0314, 20, f, method, 0, 0, crc, len(data), len(content), len(name), 0, 0, 0, 0, 0, off) + name
    eocd = struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, len(entries), len(entries), len(cd), len(body), len(comment))
    return bytes(body + cd + eocd + comment + trailing)

def w(n, b): open(os.path.join(out, n), 'wb').write(b)
nfd = lambda s: unicodedata.normalize('NFD', s).encode()
note = '# Génesis\n\n<!-- scriptura:note 0f8fad5b-d9cb-469f-a165-70867728950e updated:2026-01-01T00:00:00.000Z -->\n\nhola ' * 20
# 1. macOS Finder Compress style: UTF-8 (NFD) names WITHOUT bit 11, data descriptors, deflate, __MACOSX AppleDouble
w('macos.zip', build([
    (b'export/', b'', 0, 0),
    (nfd('export/notes/Génesis.md'), note.encode(), 8, 0),
    (b'export/scriptura.json', b'{"format":"scriptura-backup"}' * 10, 8, 0),
    (b'__MACOSX/', b'', 0, 0),
    (b'__MACOSX/export/', b'', 0, 0),
    (nfd('__MACOSX/export/notes/._Génesis.md'), b'\x00\x05\x16\x07' + b'\x00' * 200, 8, 0),
], dd=True))
# 1b. macOS style but all-ASCII names (control)
w('macos-ascii.zip', build([
    (b'export/notes/Genesis.md', note.encode(), 8, 0),
    (b'__MACOSX/export/notes/._Genesis.md', b'\x00\x05\x16\x07' + b'\x00' * 200, 8, 0),
], dd=True))
# 2. Windows legacy: CP437/850 name without bit 11 (é = 0x82)
w('windows-cp437.zip', build([
    (b'notes/G\x82nesis.md', note.encode(), 8, 0),
    (b'notes/plain.md', b'# plain\n', 8, 0),
]))
# 3. unwanted entry with an unsupported method (14 = LZMA) beside wanted ones
w('unwanted-lzma.zip', build([(b'notes/a.md', b'# a\n', 8, 0x800), (b'extras/movie.bin', b'\x00' * 50, 14, 0x800)]))
# 4. unwanted encrypted entry
w('unwanted-encrypted.zip', build([(b'notes/a.md', b'# a\n', 8, 0x800), (b'secret.txt', b'xxxx', 0, 0x801)]))
# 5. fake EOCD inside the comment
real = build([(b'notes/a.md', b'# real\n', 0, 0x800)])
fake_eocd = struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, 0, 0, 0, 0, 0)
cm = b'note: ' + fake_eocd
w('fake-eocd-comment.zip', build([(b'notes/a.md', b'# real\n', 0, 0x800)], comment=cm))
# 6. duplicate names (two central records, two local entries, same name, different content)
w('duplicate.zip', build([(b'scriptura.json', b'{"a":1}', 0, 0x800), (b'scriptura.json', b'{"a":2}', 0, 0x800)]))
# 7. overlapping: N central records all pointing at the same local header
big = b'A' * (4 * 1024 * 1024)
ents = [(b'notes/x.md', big, 8, 0x800)] + [(b'notes/x.md', big, 8, 0x800, 0)] * 40
w('overlap.zip', build(ents))
# 8. invalid-UTF-8 name WITH bit 11 on an unwanted entry
w('bad-utf8-unwanted.zip', build([(b'notes/a.md', b'# a\n', 0, 0x800), (b'junk/\xc3\x28.bin', b'x', 0, 0x800)]))
# 9. trailing junk after the comment (some downloaders pad)
w('trailing.zip', build([(b'notes/a.md', b'# a\n', 0, 0x800)], trailing=b'\x00' * 100))
# 10. stored + data descriptor
w('stored-dd.zip', build([(b'notes/a.md', b'# a\n', 0, 0x800)], dd=True))
# 11. empty deflated file (Java style 03 00)
w('empty-deflate.zip', build([(b'notes/e.md', b'', 8, 0x800)]))
# 12. long name in error detail
w('longname.zip', build([((b'notes/' + b'a' * 60000 + b'.md'), b'\xff', 0, 0x800)]))
