// msxbasic.js — detokenize a SAVEd MSX-BASIC program back to readable text.
//
// Tokenized MSX-BASIC files start with the magic byte 0xFF, then a linked list of
// lines: [2-byte link ptr LE][2-byte line# LE][tokens...][0x00], ending on a
// 0x0000 link pointer. Token values below are the canonical MSX-BASIC set
// (as documented on the MSX Assembly Page token table).

// Single-byte statement/operator tokens, 0x81–0xFF.
const TOKENS = {
  0x81:'END',0x82:'FOR',0x83:'NEXT',0x84:'DATA',0x85:'INPUT',0x86:'DIM',0x87:'READ',
  0x88:'LET',0x89:'GOTO',0x8A:'RUN',0x8B:'IF',0x8C:'RESTORE',0x8D:'GOSUB',0x8E:'RETURN',
  0x8F:'REM',0x90:'STOP',0x91:'PRINT',0x92:'CLEAR',0x93:'LIST',0x94:'NEW',0x95:'ON',
  0x96:'WAIT',0x97:'DEF',0x98:'POKE',0x99:'CONT',0x9A:'CSAVE',0x9B:'CLOAD',0x9C:'OUT',
  0x9D:'LPRINT',0x9E:'LLIST',0x9F:'CLS',0xA0:'WIDTH',0xA1:'ELSE',0xA2:'TRON',0xA3:'TROFF',
  0xA4:'SWAP',0xA5:'ERASE',0xA6:'ERROR',0xA7:'RESUME',0xA8:'DELETE',0xA9:'AUTO',
  0xAA:'RENUM',0xAB:'DEFSTR',0xAC:'DEFINT',0xAD:'DEFSNG',0xAE:'DEFDBL',0xAF:'LINE',
  0xB0:'OPEN',0xB1:'FIELD',0xB2:'GET',0xB3:'PUT',0xB4:'CLOSE',0xB5:'LOAD',0xB6:'MERGE',
  0xB7:'FILES',0xB8:'LSET',0xB9:'RSET',0xBA:'SAVE',0xBB:'LFILES',0xBC:'CIRCLE',
  0xBD:'COLOR',0xBE:'DRAW',0xBF:'PAINT',0xC0:'BEEP',0xC1:'PLAY',0xC2:'PSET',0xC3:'PRESET',
  0xC4:'SOUND',0xC5:'SCREEN',0xC6:'VPOKE',0xC7:'SPRITE',0xC8:'VDP',0xC9:'BASE',0xCA:'CALL',
  0xCB:'TIME',0xCC:'KEY',0xCD:'MAX',0xCE:'MOTOR',0xCF:'BLOAD',0xD0:'BSAVE',0xD1:'DSKO$',
  0xD2:'SET',0xD3:'NAME',0xD4:'KILL',0xD5:'IPL',0xD6:'COPY',0xD7:'CMD',0xD8:'LOCATE',
  0xD9:'TO',0xDA:'THEN',0xDB:'TAB(',0xDC:'STEP',0xDD:'USR',0xDE:'FN',0xDF:'SPC(',
  0xE0:'NOT',0xE1:'ERL',0xE2:'ERR',0xE3:'STRING$',0xE4:'USING',0xE5:'INSTR',0xE6:"'",
  0xE7:'VARPTR',0xE8:'CSRLIN',0xE9:'ATTR$',0xEA:'DSKI$',0xEB:'OFF',0xEC:'INKEY$',
  0xED:'POINT',0xEE:'>',0xEF:'=',0xF0:'<',0xF1:'+',0xF2:'-',0xF3:'*',0xF4:'/',0xF5:'^',
  0xF6:'AND',0xF7:'OR',0xF8:'XOR',0xF9:'EQV',0xFA:'IMP',0xFB:'MOD',0xFC:'\\',
};

// Two-byte function tokens: 0xFF followed by one of these.
const FN_TOKENS = {
  0x81:'LEFT$',0x82:'RIGHT$',0x83:'MID$',0x84:'SGN',0x85:'INT',0x86:'ABS',0x87:'SQR',
  0x88:'RND',0x89:'SIN',0x8A:'LOG',0x8B:'EXP',0x8C:'COS',0x8D:'TAN',0x8E:'ATN',0x8F:'FRE',
  0x90:'INP',0x91:'POS',0x92:'LEN',0x93:'STR$',0x94:'VAL',0x95:'ASC',0x96:'CHR$',
  0x97:'PEEK',0x98:'VPEEK',0x99:'SPACE$',0x9A:'OCT$',0x9B:'HEX$',0x9C:'LPOS',0x9D:'BIN$',
  0x9E:'CINT',0x9F:'CSNG',0xA0:'CDBL',0xA1:'FIX',0xA2:'STICK',0xA3:'STRIG',0xA4:'PDL',
  0xA5:'PAD',0xA6:'DSKF',0xA7:'FPOS',0xA8:'CVI',0xA9:'CVS',0xAA:'CVD',0xAB:'EOF',
  0xAC:'LOC',0xAD:'LOF',0xAE:'MKI$',0xAF:'MKS$',0xB0:'MKD$',
};

// True if the bytes look like a SAVEd tokenized BASIC program.
export function isTokenizedBasic(bytes) {
  return bytes.length >= 5 && bytes[0] === 0xFF;
}

// Decode an MSX BCD float. `n` = number of mantissa bytes (3 single, 7 double).
function decodeBcdFloat(bytes, off, n) {
  const exp = bytes[off];
  if (exp === 0) return '0';
  const neg = (exp & 0x80) !== 0;
  const e = (exp & 0x7f) - 0x40;      // decimal exponent: value = 0.mantissa × 10^e
  let digits = '';
  for (let i = 1; i <= n; i++) {
    const b = bytes[off + i];
    digits += (b >> 4).toString() + (b & 0x0f).toString();
  }
  digits = digits.replace(/0+$/, '') || '0';
  // value = ±0.<digits> × 10^e  →  reconstruct a decimal string.
  const num = Number(`0.${digits}`) * Math.pow(10, e);
  let s = (Math.abs(num) < 1e-4 || Math.abs(num) >= 1e15)
    ? num.toExponential()
    : String(num);
  return (neg ? '-' : '') + s;
}

// Render one line, walking token by token from `start`. Multi-byte tokens are
// consumed by their known length, so an embedded 0x00 value byte is never mistaken
// for the line terminator. A small state machine keeps literal regions — quoted
// strings, REM/' comments, DATA items — verbatim, so high bytes there (MSX graphic
// characters) aren't mis-decoded as tokens. Returns { text, next }.
function renderLine(bytes, start, stats) {
  let out = '';
  let i = start;
  let mode = 0;                 // 0 code · 1 string · 2 rest-of-line (REM/') · 3 DATA
  const u16 = (o) => bytes[o] | (bytes[o + 1] << 8);
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === 0x00) { i++; break; }         // genuine line terminator

    if (mode === 2) { out += String.fromCharCode(b); i++; continue; }  // REM/' → literal EOL
    if (mode === 1) { out += String.fromCharCode(b); if (b === 0x22) mode = 0; i++; continue; }
    if (mode === 3) {                       // DATA items are literal until ':'
      if (b === 0x3A) { out += ':'; mode = 0; i++; continue; }
      out += String.fromCharCode(b); i++; continue;
    }

    // --- code mode ---
    if (b === 0x22) { out += '"'; mode = 1; i++; continue; }              // open string
    // ELSE / apostrophe collapse: stored with a leading colon.
    if (b === 0x3A && bytes[i + 1] === 0xA1) { out += 'ELSE'; i += 2; continue; }
    if (b === 0x3A && bytes[i + 1] === 0x8F && bytes[i + 2] === 0xE6) { out += "'"; mode = 2; i += 3; continue; }

    if (b === 0xFF) {                       // function token
      const fn = FN_TOKENS[bytes[i + 1]];
      if (fn) out += fn; else { out += `<FF ${hex(bytes[i + 1] ?? 0)}>`; if (stats) stats.unknown++; }
      i += 2; continue;
    }
    if (b === 0x8F) { out += 'REM'; mode = 2; i++; continue; }            // REM → literal EOL
    if (b === 0x84) { out += 'DATA'; mode = 3; i++; continue; }           // DATA → literal items
    if (b >= 0x81) {
      const kw = TOKENS[b];
      if (kw !== undefined) out += kw; else { out += `<${hex(b)}>`; if (stats) stats.unknown++; }
      i++; continue;
    }

    // Numeric-constant tokens.
    switch (b) {
      case 0x0B: out += '&O' + u16(i + 1).toString(8); i += 3; continue;
      case 0x0C: out += '&H' + u16(i + 1).toString(16).toUpperCase(); i += 3; continue;
      case 0x0D: out += u16(i + 1).toString(); i += 3; continue;   // line addr (post-RUN)
      case 0x0E: out += u16(i + 1).toString(); i += 3; continue;   // line number
      case 0x0F: out += (bytes[i + 1] ?? 0).toString(); i += 2; continue; // int 10..255
      case 0x1C: out += u16(i + 1).toString(); i += 3; continue;   // int 256..32767
      case 0x1D: out += decodeBcdFloat(bytes, i + 1, 3); i += 5; continue; // single
      case 0x1F: out += decodeBcdFloat(bytes, i + 1, 7); i += 9; continue; // double
    }
    if (b >= 0x11 && b <= 0x1A) { out += (b - 0x11).toString(); i++; continue; } // int 0..9

    // Printable / literal byte (also covers text inside strings, DATA, REM).
    out += String.fromCharCode(b);
    i++;
  }
  return { text: out, next: i };
}

function hex(b) { return (b ?? 0).toString(16).toUpperCase().padStart(2, '0'); }

// Detokenize a whole program. Returns the listing string, or null if the byte
// stream doesn't parse as a valid tokenized program (caller should fall back).
export function detokenize(bytes) {
  if (!isTokenizedBasic(bytes)) return null;
  const lines = [];
  let p = 1;                     // skip the 0xFF magic
  const u16 = (o) => bytes[o] | (bytes[o + 1] << 8);
  let guard = 0, prevLine = -1, terminated = false, violations = 0;
  const stats = { unknown: 0 };
  while (p + 2 <= bytes.length && guard < 100000) {
    guard++;
    const link = u16(p);
    if (link === 0) { terminated = true; break; }   // end of program (0x0000 link)
    if (p + 4 > bytes.length) break;                 // too short for a line header
    const lineNo = u16(p + 2);
    if (lineNo <= prevLine) violations++;            // BASIC line numbers ascend
    prevLine = lineNo;
    // The stored link pointer is a RAM address, not a file offset, so we don't
    // trust it for navigation: render token-by-token and let the walker find the
    // real 0x00 terminator (embedded value bytes can't be confused for it).
    const { text, next } = renderLine(bytes, p + 4, stats);
    lines.push(`${lineNo} ${text}`);
    if (next <= p) break;        // no forward progress — corrupt
    p = next;
  }
  if (lines.length === 0) return null;
  // Real tokenized BASIC uses only defined tokens; a binary that merely starts with
  // 0xFF decodes into a flood of unknown-token markers (e.g. <FF FF>). That count is
  // the strongest signal — reject when it's high.
  if (stats.unknown > 12) return null;
  // Distinguish real BASIC (line numbers overwhelmingly ascending, program ends on a
  // 0x0000 link) from arbitrary data. Terminated streams tolerate a few oddities; an
  // unterminated one (truncated / recovered file) must show several ascending lines.
  if (terminated) {
    if (violations > Math.max(2, Math.floor(lines.length * 0.05))) return null;
  } else if (lines.length < 5 || violations > 0) {
    return null;
  }
  return lines.join('\n');
}
