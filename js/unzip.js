// unzip.js — a tiny, dependency-free ZIP *reader*. Disk images are often shipped
// inside a .zip; this lists the entries and extracts them on demand. DEFLATE is
// handled by the browser's native DecompressionStream (no external libraries).

const SIG_EOCD  = 0x06054b50;
const SIG_CEN   = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

const utf8 = new TextDecoder('utf-8');

export function isZip(bytes) {
  // Local-file-header or empty-archive (EOCD) signature at the start.
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05) && (bytes[3] === 0x04 || bytes[3] === 0x06);
}

// Parse the central directory into a list of entries. Each entry carries an async
// extract() that returns its uncompressed bytes.
export function readZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Find the End Of Central Directory record, scanning back past any comment.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid ZIP file (no end-of-central-directory record).');

  const count = dv.getUint16(eocd + 10, true);
  let cdOffset = dv.getUint32(eocd + 16, true);
  if (cdOffset === 0xFFFFFFFF) throw new Error('ZIP64 archives are not supported.');

  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
    if (dv.getUint32(p, true) !== SIG_CEN) break;
    const method     = dv.getUint16(p + 10, true);
    const compSize   = dv.getUint32(p + 20, true);
    const uncompSize = dv.getUint32(p + 24, true);
    const nameLen    = dv.getUint16(p + 28, true);
    const extraLen   = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff   = dv.getUint32(p + 42, true);
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    const isDir = name.endsWith('/');
    entries.push({
      name, size: uncompSize, compressedSize: compSize, method, isDir,
      extract: () => extractEntry(bytes, dv, localOff, method, compSize),
    });
  }
  return entries;
}

async function extractEntry(bytes, dv, localOff, method, compSize) {
  if (dv.getUint32(localOff, true) !== SIG_LOCAL) throw new Error('Corrupt ZIP: bad local header.');
  // The local header's own name/extra lengths (they can differ from the central dir).
  const nameLen  = dv.getUint16(localOff + 26, true);
  const extraLen = dv.getUint16(localOff + 28, true);
  const start = localOff + 30 + nameLen + extraLen;
  const comp = bytes.subarray(start, start + compSize);

  if (method === 0) return comp.slice();          // stored
  if (method === 8) return inflateRaw(comp);       // deflate
  throw new Error(`Unsupported ZIP compression method ${method}.`);
}

async function inflateRaw(comp) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress ZIP files (no DecompressionStream). Please extract the disk image first.');
  }
  const stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}
