// make-sample-tape.mjs — build the bundled sample MSX cassette image.
//
//   node tools/make-sample-tape.mjs
//
// Produces ../samples/sample.cas with one file per preview type: a tokenized
// MSX-BASIC program (CSAVE), an ASCII text file (SAVE ,A), a Z80 BSAVE binary,
// a SCREEN 2 screen-dump binary (auto-detected as an image), and a trailing
// custom/raw block to exercise the non-standard-block handling.

import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));

const MAGIC = [0x1f, 0xa6, 0xde, 0xba, 0xcc, 0x13, 0x7d, 0x74];
const ID_BASIC = 0xd3, ID_BINARY = 0xd0, ID_ASCII = 0xea;

// ---- .cas writer -------------------------------------------------------------
const out = [];
function align8() { while (out.length % 8 !== 0) out.push(0x00); }   // openMSX 8-byte alignment
function block(bytes) { align8(); out.push(...MAGIC, ...bytes); }
function name6(s) { const b = []; for (let i = 0; i < 6; i++) b.push((s.charCodeAt(i) || 0x20) & 0xff); return b; }
function header(id, filename) { block([...Array(10).fill(id), ...name6(filename)]); }

function writeBasic(filename, body) { header(ID_BASIC, filename); block([...body]); }

function writeBinary(filename, begin, end, exec, data) {
  header(ID_BINARY, filename);
  block([begin & 0xff, begin >> 8, end & 0xff, end >> 8, exec & 0xff, exec >> 8, ...data]);
}

function writeAscii(filename, text) {
  header(ID_ASCII, filename);
  const bytes = [...Array.from(text, (c) => c.charCodeAt(0) & 0xff), 0x1a];
  while (bytes.length % 256 !== 0) bytes.push(0x1a);         // pad final block with EOF
  for (let i = 0; i < bytes.length; i += 256) block(bytes.slice(i, i + 256));
}

// A raw block with no standard file header (as a custom turbo loader would leave).
function writeRaw(data) { block([...data]); }

// ---- content: tokenized MSX-BASIC (tape body has no 0xFF prefix) --------------
const HELLO_BAS = tokenizeBasic(
`10 REM *** TAPE PEEK SAMPLE ***
20 SCREEN 0
30 PRINT "HELLO FROM CASSETTE!"
40 FOR I=1 TO 5
50 PRINT "LINE ";I
60 NEXT I
70 GOTO 70`).subarray(1);            // drop the disk-only 0xFF magic

// ---- content: ASCII text -----------------------------------------------------
const README =
  'TAPE PEEK - sample cassette\r\n\r\n' +
  'This .cas image demonstrates every preview type:\r\n' +
  '  HELLO  tokenized MSX-BASIC (CSAVE) - Decoded/Hex toggle\r\n' +
  '  README this ASCII text file (SAVE ,A)\r\n' +
  '  DEMO   a Z80 BSAVE binary - switch to the Z80 view\r\n' +
  '  LOGO   a SCREEN 2 dump, auto-detected and rendered\r\n\r\n' +
  'The last block has no file header - a custom loader would\r\n' +
  'leave it that way, so it is shown raw. Nothing is uploaded.\r\n';

// ---- content: Z80 binary (BSAVE, prints "HELLO!" via CHPUT) -------------------
const DEMO_CODE = [
  0x21, 0x0c, 0xc0,       // LD HL,C00C   ; -> message
  0x7e,                   // LD A,(HL)
  0xb7,                   // OR A
  0xc8,                   // RET Z
  0xcd, 0xa2, 0x00,       // CALL 00A2    ; BIOS CHPUT
  0x23,                   // INC HL
  0x18, 0xf7,             // JR C003
  0x48, 0x45, 0x4c, 0x4c, 0x4f, 0x21, 0x00, // "HELLO!",0
];
const DEMO_START = 0xc000, DEMO_END = DEMO_START + DEMO_CODE.length - 1;

// ---- content: SCREEN 2 dump (begin 0, end 0x37FF → auto-detected image) -------
const LOGO_VRAM = buildSc2();

// ---- write the tape ----------------------------------------------------------
writeBasic('HELLO', HELLO_BAS);
writeAscii('README', README);
writeBinary('DEMO', DEMO_START, DEMO_END, DEMO_START, DEMO_CODE);
writeBinary('LOGO', 0x0000, 0x37ff, 0x0000, [...LOGO_VRAM]);
writeRaw(Array.from('*** custom loader block (no header) ***', (c) => c.charCodeAt(0)));
align8();

mkdirSync(join(HERE, '..', 'samples'), { recursive: true });
const outPath = join(HERE, '..', 'samples', 'sample.cas');
const buf = Uint8Array.from(out);
writeFileSync(outPath, buf);
console.log(`wrote ${outPath} (${buf.length} bytes)`);
console.log('files: HELLO (BASIC), README (ASCII), DEMO (BIN), LOGO (SCREEN 2), + one raw block');

// ---- BASIC tokenizer (mirrors js/msxbasic.js; only what the sample needs) -----
function tokenizeBasic(src) {
  const kwToTok = buildKeywordMap();
  const outb = [0xff];
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line) continue;
    const m = line.match(/^(\d+)\s?(.*)$/);
    if (!m) continue;
    const lineNo = parseInt(m[1], 10);
    const body = tokenizeLine(m[2], kwToTok);
    outb.push(0x00, 0x80, lineNo & 0xff, (lineNo >> 8) & 0xff, ...body, 0x00);
  }
  outb.push(0x00, 0x00);
  return new Uint8Array(outb);
}
function buildKeywordMap() {
  const single = {
    END: 0x81, FOR: 0x82, NEXT: 0x83, DATA: 0x84, INPUT: 0x85, DIM: 0x86, READ: 0x87, LET: 0x88,
    GOTO: 0x89, RUN: 0x8a, IF: 0x8b, RESTORE: 0x8c, GOSUB: 0x8d, RETURN: 0x8e, REM: 0x8f, STOP: 0x90,
    PRINT: 0x91, CLS: 0x9f, SCREEN: 0xc5, COLOR: 0xbd, BEEP: 0xc0, LINE: 0xaf, THEN: 0xda, TO: 0xd9,
    STEP: 0xdc, '=': 0xef, '+': 0xf1, '-': 0xf2, '*': 0xf3, '/': 0xf4, '>': 0xee, '<': 0xf0,
  };
  return Object.entries(single).map(([k, t]) => ({ k, bytes: [t] })).sort((a, b) => b.k.length - a.k.length);
}
function tokenizeLine(s, kwToTok) {
  const outl = [];
  let i = 0, gotoMode = false;
  while (i < s.length) {
    const c = s[i];
    if (c === '"') {
      outl.push(0x22); i++;
      while (i < s.length && s[i] !== '"') outl.push(s.charCodeAt(i++));
      if (i < s.length) { outl.push(0x22); i++; }
      continue;
    }
    if (/\d/.test(c)) {
      let j = i; while (j < s.length && /\d/.test(s[j])) j++;
      const n = parseInt(s.slice(i, j), 10); i = j;
      if (gotoMode) { outl.push(0x0e, n & 0xff, (n >> 8) & 0xff); gotoMode = false; }
      else if (n <= 9) outl.push(0x11 + n);
      else if (n <= 255) outl.push(0x0f, n);
      else outl.push(0x1c, n & 0xff, (n >> 8) & 0xff);
      continue;
    }
    const rest = s.slice(i).toUpperCase();
    const kw = kwToTok.find((e) => rest.startsWith(e.k));
    if (kw) {
      outl.push(...kw.bytes); i += kw.k.length;
      if (kw.k === 'GOTO' || kw.k === 'GOSUB' || kw.k === 'THEN') gotoMode = true;
      if (kw.k === 'REM') { while (i < s.length) outl.push(s.charCodeAt(i++)); }
      continue;
    }
    outl.push(s.charCodeAt(i++));
  }
  return outl;
}

// ---- SCREEN 2 builder (256x192, packed into pattern/name/colour tables) -------
function buildSc2() {
  const W = 256, H = 192;
  const SKY = 5, GROUND = 3, TEXT = 15, SUN = 10;
  const px = new Uint8Array(W * H).fill(SKY);
  for (let y = 152; y < H; y++) for (let x = 0; x < W; x++) px[y * W + x] = GROUND;
  for (let y = 16; y < 48; y++) for (let x = 200; x < 232; x++)
    if ((x - 216) ** 2 + (y - 32) ** 2 < 16 * 16) px[y * W + x] = SUN;
  drawText(px, W, 'TAPE PEEK', 92, 92, TEXT);

  const vram = new Uint8Array(0x3800);
  const NAME = 0x1800, COLOR = 0x2000;
  for (let ty = 0; ty < 24; ty++) {
    const bank = (ty >> 3) * 0x800;
    for (let tx = 0; tx < 32; tx++) {
      const nameByte = (ty & 7) * 32 + tx;
      vram[NAME + ty * 32 + tx] = nameByte;
      const cell = bank + nameByte * 8;
      for (let r = 0; r < 8; r++) {
        const y = ty * 8 + r;
        let bg = px[y * W + tx * 8], fg = bg, bits = 0;
        for (let b = 0; b < 8; b++) { const cc = px[y * W + tx * 8 + b]; if (cc !== bg) fg = cc; }
        for (let b = 0; b < 8; b++) if (px[y * W + tx * 8 + b] === fg && fg !== bg) bits |= 0x80 >> b;
        vram[cell + r] = bits;
        vram[COLOR + cell + r] = (fg << 4) | bg;
      }
    }
  }
  return vram;
}

function drawText(px, W, text, x0, y0, color) {
  const F = {
    T: [0xfe,0x30,0x30,0x30,0x30,0x30,0x30,0], A: [0x38,0x6c,0xc6,0xc6,0xfe,0xc6,0xc6,0],
    P: [0xfc,0xc6,0xc6,0xfc,0xc0,0xc0,0xc0,0], E: [0xfe,0xc0,0xc0,0xfc,0xc0,0xc0,0xfe,0],
    K: [0xc6,0xcc,0xd8,0xf0,0xd8,0xcc,0xc6,0], ' ': [0,0,0,0,0,0,0,0],
  };
  let x = x0;
  for (const ch of text) {
    const g = F[ch] || F[' '];
    for (let r = 0; r < 8; r++) for (let b = 0; b < 8; b++)
      if (g[r] & (0x80 >> b)) px[(y0 + r) * W + x + b] = color;
    x += 8;
  }
}
