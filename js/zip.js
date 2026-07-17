// zip.js — a tiny, dependency-free ZIP writer (STORE method, no compression).
// Enough to bundle extracted files into a single download. Keeps the whole tool
// self-contained (no JSZip/pako), which matters for a static, offline page.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function strBytes(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xFF;
  return out;
}

// entries: [{ name: string (may contain '/'), data: Uint8Array }]. Returns a Blob.
export function makeZip(entries) {
  const chunks = [];       // local file records
  const central = [];      // central directory records
  let offset = 0;

  const push = (arr) => { chunks.push(arr); offset += arr.length; };

  const records = entries.map((e) => {
    const nameBytes = strBytes(e.name);
    const crc = crc32(e.data);
    const size = e.data.length;
    const localOffset = offset;

    // Local file header (dostime/date fixed at 0 — no Date in this env anyway).
    const lh = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true);   // signature
    dv.setUint16(4, 20, true);           // version needed
    dv.setUint16(6, 0x0800, true);       // flags: UTF-8 names
    dv.setUint16(8, 0, true);            // method: store
    dv.setUint16(10, 0, true);           // time
    dv.setUint16(12, 0x21, true);        // date (1980-01-01)
    dv.setUint32(14, crc, true);
    dv.setUint32(18, size, true);        // compressed size
    dv.setUint32(22, size, true);        // uncompressed size
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);           // extra length
    lh.set(nameBytes, 30);

    push(lh);
    push(e.data);
    return { nameBytes, crc, size, localOffset };
  });

  const cdStart = offset;
  for (const r of records) {
    const ch = new Uint8Array(46 + r.nameBytes.length);
    const dv = new DataView(ch.buffer);
    dv.setUint32(0, 0x02014b50, true);   // central dir signature
    dv.setUint16(4, 20, true);           // version made by
    dv.setUint16(6, 20, true);           // version needed
    dv.setUint16(8, 0x0800, true);       // flags: UTF-8
    dv.setUint16(10, 0, true);           // method
    dv.setUint16(12, 0, true);           // time
    dv.setUint16(14, 0x21, true);        // date
    dv.setUint32(16, r.crc, true);
    dv.setUint32(20, r.size, true);
    dv.setUint32(24, r.size, true);
    dv.setUint16(28, r.nameBytes.length, true);
    dv.setUint16(30, 0, true);           // extra
    dv.setUint16(32, 0, true);           // comment
    dv.setUint16(34, 0, true);           // disk #
    dv.setUint16(36, 0, true);           // internal attrs
    dv.setUint32(38, 0, true);           // external attrs
    dv.setUint32(42, r.localOffset, true);
    ch.set(r.nameBytes, 46);
    central.push(ch);
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);

  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);    // EOCD signature
  edv.setUint16(8, records.length, true);
  edv.setUint16(10, records.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, cdStart, true);

  return new Blob([...chunks, ...central, eocd], { type: 'application/zip' });
}
