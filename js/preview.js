// preview.js — decide how to preview a tape file and produce a render descriptor.
//
// Input is a parsed file record from cas.js (kind = basic | ascii | binary | raw).
// Output is { kind, title, ...payload }; app.js turns that into DOM. Kinds:
//   'basic'  detokenized MSX-BASIC listing (+ raw hex)
//   'text'   plain text / ASCII
//   'image'  a rendered MSX SCREEN image (ImageData), for screen-dump binaries
//   'binary' hex dump (+ decoded begin/end/exec header) and a Z80 disassembly

import { detokenize } from './msxbasic.js';
import { renderScreen } from './screens.js';

// Decode bytes as MSX/Latin-1-ish text, stopping at a Ctrl-Z (CP/M EOF) if present.
export function decodeText(bytes) {
  let end = bytes.indexOf(0x1a);
  if (end === -1) end = bytes.length;
  let s = '';
  for (let i = 0; i < end; i++) {
    const b = bytes[i];
    s += (b === 0x09 || b === 0x0a || b === 0x0d || (b >= 0x20)) ? String.fromCharCode(b) : '·';
  }
  return s;
}

// Heuristic: does this look like human-readable text?
function looksLikeText(bytes, sampleLen = 4096) {
  const n = Math.min(bytes.length, sampleLen);
  if (n === 0) return true;
  let printable = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === 0x09 || b === 0x0a || b === 0x0d || b === 0x1a || (b >= 0x20 && b <= 0x7e)) printable++;
    else if (b >= 0x80) printable += 0.5;
  }
  return printable / n > 0.85;
}

// Recognise a screen dump from a BSAVE binary's load addresses. Only the modes
// whose VRAM size is unambiguous are claimed — the 256-wide MSX2 modes share a
// size and can't be told apart by content alone.
function detectScreenMode(begin, end) {
  if (begin !== 0) return null;
  if (end === 0x37ff) return 2;                                     // SCREEN 1/2 full VRAM
  if (end === 0x69ff || end === 0x769f || end === 0x76a0) return 5; // SCREEN 5 (+ palette)
  if (end === 0xd3ff) return 8;                                     // SCREEN 8 full VRAM
  return null;
}

// A hex dump string, capped so we never freeze on a huge file.
export function hexDump(bytes, maxBytes = 64 * 1024) {
  const n = Math.min(bytes.length, maxBytes);
  const lines = [];
  for (let i = 0; i < n; i += 16) {
    const addr = i.toString(16).toUpperCase().padStart(6, '0');
    let hexPart = '', ascii = '';
    for (let j = 0; j < 16; j++) {
      if (i + j < n) {
        const b = bytes[i + j];
        hexPart += b.toString(16).toUpperCase().padStart(2, '0') + ' ';
        ascii += (b >= 0x20 && b <= 0x7e) ? String.fromCharCode(b) : '.';
      } else {
        hexPart += '   ';
      }
      if (j === 7) hexPart += ' ';
    }
    lines.push(`${addr}  ${hexPart} ${ascii}`);
  }
  let out = lines.join('\n');
  if (bytes.length > maxBytes) out += `\n… (${(bytes.length - maxBytes).toLocaleString()} more bytes not shown)`;
  return out;
}

// Tokenized BASIC on tape is stored without the 0xFF disk magic — the linked list
// of lines begins directly. Prepend it so the shared detokenizer can parse it.
function detokenizeTape(body) {
  const withMagic = new Uint8Array(body.length + 1);
  withMagic[0] = 0xff; withMagic.set(body, 1);
  return detokenize(withMagic);
}

export function preview(file, palette) {
  if (file.kind === 'basic') {
    const listing = detokenizeTape(file.data);
    if (listing) return { kind: 'basic', title: 'MSX-BASIC (detokenized)', text: listing, hex: () => hexDump(file.data) };
    // Fell through — show the raw body rather than nothing.
    return { kind: 'binary', title: 'BASIC (could not detokenize)', header: null, text: hexDump(file.data) };
  }

  if (file.kind === 'ascii') {
    return { kind: 'text', title: 'ASCII text', text: decodeText(file.data), hex: () => hexDump(file.data) };
  }

  if (file.kind === 'binary') {
    // A screen dump saved with BSAVE renders as an image.
    const mode = detectScreenMode(file.begin, file.end);
    if (mode) {
      const r = renderScreen(mode, file.code, palette);
      if (r && r.img) {
        return { kind: 'image', title: `${r.label} — auto-detected`, image: r.img, hex: () => hexDump(file.code) };
      }
    }
    return {
      kind: 'binary', title: 'Binary (BSAVE)',
      header: { begin: file.begin, end: file.end, exec: file.exec, dataLen: file.code.length },
      code: file.code, text: hexDump(file.code),
    };
  }

  // raw / custom-loader block
  if (looksLikeText(file.data)) {
    return { kind: 'text', title: 'Raw block (text)', text: decodeText(file.data), hex: () => hexDump(file.data) };
  }
  return { kind: 'binary', title: 'Raw block', header: null, code: file.data, text: hexDump(file.data) };
}
