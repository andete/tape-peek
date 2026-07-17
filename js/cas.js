// cas.js — read an MSX cassette image (.cas) and split it into its files.
//
// A .cas file is the byte-level representation of an MSX tape. It is a flat
// sequence of blocks, each introduced by the 8-byte cassette-header identifier
//
//     1F A6 DE BA CC 13 7D 74
//
// (a long/short leader tone on the real tape, collapsed to this magic word in the
// .cas). Everything between one magic and the next is one block. openMSX aligns
// each magic to an 8-byte boundary and zero-pads to reach it; that padding is
// harmless here because every block type is length-delimited by its own contents.
//
// The MSX BASIC ROM lays a *file* down as a header block followed by its data:
//
//   header block : ID×10  +  6-char filename           ID = D3 / D0 / EA
//   data block(s): the payload
//
// ID byte           file type                 data layout
//   0xD3   tokenized BASIC (CSAVE)     one block: the tokenized program body
//   0xD0   binary (BSAVE)              one block: begin,end,exec (2B LE ×3) + code
//   0xEA   ASCII (SAVE ...,A)          256-byte blocks, ending at a Ctrl-Z (0x1A)
//
// Blocks that don't fit this scheme (custom turbo loaders, stray data) are kept
// as raw blocks so nothing on the tape is silently dropped.

const MAGIC = [0x1f, 0xa6, 0xde, 0xba, 0xcc, 0x13, 0x7d, 0x74];

const ID_BASIC = 0xd3;
const ID_BINARY = 0xd0;
const ID_ASCII = 0xea;

const u16 = (b, o) => b[o] | (b[o + 1] << 8);

// Trim an MSX 6-char filename (space-padded) to something printable.
function cleanName(bytes) {
  let s = '';
  for (const b of bytes) s += (b >= 0x20 && b < 0x7f) ? String.fromCharCode(b) : (b === 0 ? '' : '·');
  return s.replace(/\s+$/, '').trim();
}

export class CasImage {
  constructor(bytes, filename = 'tape.cas') {
    this.bytes = bytes;
    this.filename = filename;
    this.warnings = [];
    this.files = [];              // parsed file records, in tape order

    this.blocks = this._splitBlocks();
    if (this.blocks.length === 0) {
      throw new Error('No cassette header found — this is not a recognisable .cas image.');
    }
    this._parseFiles();
  }

  // ---- 1. cut the stream into blocks at each magic word ----------------------
  _splitBlocks() {
    const b = this.bytes, n = b.length;
    const starts = [];
    for (let i = 0; i + 8 <= n; i++) {
      if (b[i] === MAGIC[0] && b[i + 1] === MAGIC[1] && b[i + 2] === MAGIC[2] &&
          b[i + 3] === MAGIC[3] && b[i + 4] === MAGIC[4] && b[i + 5] === MAGIC[5] &&
          b[i + 6] === MAGIC[6] && b[i + 7] === MAGIC[7]) {
        starts.push(i);
        i += 7;                   // the magic can't overlap itself
      }
    }
    if (starts.length === 0) return [];
    if (starts[0] > 0) {
      this.warnings.push(`${starts[0]} byte(s) before the first cassette header were skipped.`);
    }
    const blocks = [];
    for (let k = 0; k < starts.length; k++) {
      const dataStart = starts[k] + 8;
      const dataEnd = (k + 1 < starts.length) ? starts[k + 1] : b.length;
      blocks.push({ offset: dataStart, data: b.subarray(dataStart, dataEnd) });
    }
    return blocks;
  }

  // A header block is 16+ bytes that open with ten identical ID bytes.
  _headerId(block) {
    const d = block.data;
    if (d.length < 16) return null;
    const id = d[0];
    if (id !== ID_BASIC && id !== ID_BINARY && id !== ID_ASCII) return null;
    for (let i = 1; i < 10; i++) if (d[i] !== id) return null;
    return id;
  }

  // ---- 2. group blocks into files --------------------------------------------
  _parseFiles() {
    const blocks = this.blocks;
    const rawPositions = [];             // headerless block positions, aggregated below
    let i = 0;
    while (i < blocks.length) {
      const firstBlock = i + 1;           // 1-based physical tape-block position
      const id = this._headerId(blocks[i]);
      if (id === null) {
        // A block with no header. Standalone data — most likely a custom loader.
        this.files.push({
          index: this.files.length, firstBlock, kind: 'raw', name: `block ${firstBlock}`,
          data: blocks[i].data.slice(), blockCount: 1,
        });
        rawPositions.push(firstBlock);
        i++;
        continue;
      }

      const name = cleanName(blocks[i].data.subarray(10, 16));

      if (id === ID_ASCII) {
        // ASCII files run across as many 256-byte data blocks as it takes; the
        // stream ends at the first Ctrl-Z. Gather following non-header blocks.
        const parts = [];
        let j = i + 1, eof = false;
        while (j < blocks.length && this._headerId(blocks[j]) === null) {
          parts.push(blocks[j].data);
          if (blocks[j].data.indexOf(0x1a) !== -1) { j++; eof = true; break; }
          j++;
        }
        let data = concat(parts);
        const z = data.indexOf(0x1a);
        if (z !== -1) data = data.subarray(0, z);
        if (parts.length === 0) this.warnings.push(`ASCII file "${name || '(unnamed)'}" has no data blocks.`);
        else if (!eof) this.warnings.push(`ASCII file "${name || '(unnamed)'}" is missing its end-of-file marker (truncated?).`);
        this.files.push({
          index: this.files.length, firstBlock, kind: 'ascii', name: name || '(unnamed)',
          data: data.slice(), blockCount: parts.length + 1,
        });
        i = j;
        continue;
      }

      // BASIC / binary: exactly one data block follows the header.
      const dataBlock = (i + 1 < blocks.length && this._headerId(blocks[i + 1]) === null)
        ? blocks[i + 1].data : null;
      if (!dataBlock) {
        this.warnings.push(`${id === ID_BASIC ? 'BASIC' : 'Binary'} file "${name || '(unnamed)'}" has a header but no data block.`);
        this.files.push({
          index: this.files.length, firstBlock, kind: id === ID_BASIC ? 'basic' : 'binary',
          name: name || '(unnamed)', data: new Uint8Array(0), blockCount: 1,
        });
        i++;
        continue;
      }

      if (id === ID_BASIC) {
        this.files.push({
          index: this.files.length, firstBlock, kind: 'basic', name: name || '(unnamed)',
          data: dataBlock.slice(), blockCount: 2,
        });
      } else {
        // Binary: begin, end, exec (2 bytes LE each), then the code image.
        const begin = u16(dataBlock, 0), end = u16(dataBlock, 2), exec = u16(dataBlock, 4);
        const codeLen = Math.min(Math.max(end - begin + 1, 0), Math.max(dataBlock.length - 6, 0));
        this.files.push({
          index: this.files.length, firstBlock, kind: 'binary', name: name || '(unnamed)',
          begin, end, exec, code: dataBlock.subarray(6, 6 + codeLen).slice(),
          data: dataBlock.slice(), blockCount: 2,
        });
      }
      i += 2;
    }

    // Custom-loader tapes can leave dozens of headerless blocks; collapse them into
    // one ranged note instead of flooding the panel with a line each.
    if (rawPositions.length === 1) {
      this.warnings.push(`Block ${rawPositions[0]} has no standard file header; shown as raw data.`);
    } else if (rawPositions.length > 1) {
      this.warnings.push(`Blocks ${compressRanges(rawPositions)} have no standard file header; shown as raw data.`);
    }
  }

  // ---- public helpers --------------------------------------------------------
  stats() {
    const kinds = { basic: 0, ascii: 0, binary: 0, raw: 0 };
    let payload = 0;
    for (const f of this.files) { kinds[f.kind] = (kinds[f.kind] || 0) + 1; payload += f.data.length; }
    return {
      fileCount: this.files.length,
      blockCount: this.blocks.length,
      totalBytes: this.bytes.length,
      payloadBytes: payload,
      kinds,
    };
  }

  // The bytes to hand back on download — reconstructed into the conventional
  // on-disk form so the file is directly usable elsewhere:
  //   basic  → 0xFF + tokenized body   (a loadable .BAS)
  //   binary → 0xFE + begin/end/exec + code   (a BSAVE .BIN)
  //   ascii  → the text bytes
  //   raw    → the block verbatim
  downloadBytes(file) {
    if (file.kind === 'basic') {
      const out = new Uint8Array(file.data.length + 1);
      out[0] = 0xff; out.set(file.data, 1);
      return out;
    }
    if (file.kind === 'binary') {
      const out = new Uint8Array(7 + file.code.length);
      out[0] = 0xfe;
      out[1] = file.begin & 0xff; out[2] = file.begin >> 8;
      out[3] = file.end & 0xff; out[4] = file.end >> 8;
      out[5] = file.exec & 0xff; out[6] = file.exec >> 8;
      out.set(file.code, 7);
      return out;
    }
    return file.data;
  }

  // A sensible download filename: MSX name (or a fallback) + a type extension.
  downloadName(file) {
    const ext = { basic: 'bas', ascii: 'asc', binary: 'bin', raw: 'bin' }[file.kind] || 'bin';
    const base = (file.name && file.name !== '(unnamed)')
      ? file.name.replace(/[^A-Za-z0-9_.-]/g, '_')
      : `file${file.index + 1}`;
    return /\.[A-Za-z0-9]+$/.test(base) ? base : `${base}.${ext}`;
  }
}

function concat(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const a of arrays) { out.set(a, o); o += a.length; }
  return out;
}

// Collapse a sorted list of positions into "1–9, 12, 15–17".
function compressRanges(nums) {
  const parts = [];
  let start = nums[0], prev = nums[0];
  for (let k = 1; k < nums.length; k++) {
    if (nums[k] === prev + 1) { prev = nums[k]; continue; }
    parts.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = prev = nums[k];
  }
  parts.push(start === prev ? `${start}` : `${start}–${prev}`);
  return parts.join(', ');
}
