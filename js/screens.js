// screens.js — render MSX screen-mode images (.SCx BSAVE dumps) to RGBA pixels.
//
// Covers MSX1 tiled modes (SCREEN 1/2) and MSX2/2+ bitmap modes (SCREEN 4/5/6/7/8).
// Each renderer returns { width, height, data: Uint8ClampedArray(RGBA) } or null.
// YJK modes (SCREEN 10/11/12 — .SCA/.SCB/.SCC) are not decoded (shown as hex).

// TMS9918 palette (MSX1 / SCREEN 1-3). RGB.
const MSX1 = [
  [0,0,0],[0,0,0],[33,200,66],[94,220,120],[84,85,237],[125,118,252],[212,82,77],[66,235,245],
  [252,85,84],[255,121,120],[212,193,84],[230,206,128],[33,176,59],[201,91,186],[204,204,204],[255,255,255],
];

// MSX2 power-on default palette, given as 3-bit RGB then expanded to 8-bit.
const MSX2_3BIT = [
  [0,0,0],[0,0,0],[1,6,1],[3,7,3],[1,1,7],[2,3,7],[5,1,1],[2,6,7],
  [7,1,1],[7,3,3],[6,6,1],[6,6,4],[1,4,1],[6,2,5],[5,5,5],[7,7,7],
];
const c3to8 = (v) => Math.round((v & 7) * 255 / 7);
const MSX2_DEFAULT = MSX2_3BIT.map(([r, g, b]) => [c3to8(r), c3to8(g), c3to8(b)]);

// Build a 16-colour palette from 32 bytes at `off`. VDP palette format per colour:
// byte0 = 0RRR0BBB, byte1 = 00000GGG (only the low 3 bits of each channel matter).
function paletteFrom(bytes, off) {
  const pal = [];
  for (let i = 0; i < 16; i++) {
    const b0 = bytes[off + i * 2], b1 = bytes[off + i * 2 + 1];
    pal.push([c3to8((b0 >> 4) & 7), c3to8(b1 & 7), c3to8(b0 & 7)]);
  }
  return pal;
}

// Parse a palette file (.PLx: 7-byte BSAVE header + 16×2 bytes VDP palette regs).
export function parsePalette(bytes) {
  const o = (bytes[0] === 0xFE) ? 7 : 0;
  if (bytes.length - o < 32) return null;
  return paletteFrom(bytes, o);
}

// The VRAM address where each screen mode's 16-colour palette is conventionally
// saved. A screen dump that extends past this offset carries its own palette.
const PALETTE_VRAM_OFF = { 4: 0x7680, 5: 0x7680, 6: 0x7680, 7: 0xFA80 };

// Extract the palette embedded in a screen dump, or null if the dump is too short
// to include it, or the palette region is degenerate (a uniform fill — i.e. leftover
// VRAM padding rather than a real palette, as in some Graph Saurus raw dumps).
function embeddedPalette(vram, mode) {
  const off = PALETTE_VRAM_OFF[mode];
  if (off == null || vram.length < off + 32) return null;
  return paletteFrom(vram, off);
}

// Screen mode from a file extension (e.g. "SC5"). Returns a mode id or null.
// .SCA/.SCB/.SCC are the MSX2+ YJK modes 10/11/12; .GE5 is Graphos' SCREEN 5.
export function screenMode(ext) {
  const m = {
    SC1: 1, SC2: 2, SC4: 4, SC5: 5, SC6: 6, SC7: 7, SC8: 8,
    SCA: 10, SC10: 10, SCB: 11, SC11: 11, SCC: 12, SC12: 12,
    GE5: 5, GL5: 5,             // Graphos
    SR5: 5, SR7: 7,             // Graph Saurus raw SCREEN 5/7 (.SR6 isn't SCREEN 6 —
                                // it carries SCREEN 5 data, so it's left to auto-detect)
  };
  return m[ext] ?? null;
}

const stripHeader = (b) => (b[0] === 0xFE ? b.subarray(7) : b);

function newImage(w, h) {
  return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
}
function put(img, x, y, rgb) {
  const o = (y * img.width + x) * 4;
  img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = 255;
}

// ---- MSX1 tiled: SCREEN 1 ----------------------------------------------------
function renderSC1(v, pal) {
  if (v.length < 0x1800 + 0x300) return null;
  const NAME = 0x1800, COLOR = 0x2000;
  const img = newImage(256, 192);
  for (let ty = 0; ty < 24; ty++) for (let tx = 0; tx < 32; tx++) {
    const ch = v[NAME + ty * 32 + tx] ?? 0;
    const col = v[COLOR + (ch >> 3)] ?? 0xF1;
    const fg = (col >> 4) & 0x0f || 15, bg = col & 0x0f || 1;
    for (let r = 0; r < 8; r++) {
      const bits = v[ch * 8 + r] ?? 0;
      for (let b = 0; b < 8; b++) put(img, tx * 8 + b, ty * 8 + r, pal[(bits >> (7 - b)) & 1 ? fg : bg]);
    }
  }
  return img;
}

// ---- MSX1/2 tiled bitmap: SCREEN 2 / 4 (three independent thirds) ------------
function renderSC2(v, pal) {
  if (v.length < 0x1800 + 0x300) return null;
  const NAME = 0x1800, COLOR = 0x2000;
  const hasColor = v.length >= 0x2000 + 0x1800;
  const img = newImage(256, 192);
  for (let ty = 0; ty < 24; ty++) {
    const bank = (ty >> 3) * 0x800;
    for (let tx = 0; tx < 32; tx++) {
      const ch = v[NAME + ty * 32 + tx] ?? 0;
      const pBase = bank + ch * 8, cBase = COLOR + bank + ch * 8;
      for (let r = 0; r < 8; r++) {
        const bits = v[pBase + r] ?? 0;
        let fg = 15, bg = 1;
        if (hasColor) { const c = v[cBase + r] ?? 0xF1; fg = (c >> 4) & 0x0f || 15; bg = c & 0x0f || 1; }
        for (let b = 0; b < 8; b++) put(img, tx * 8 + b, ty * 8 + r, pal[(bits >> (7 - b)) & 1 ? fg : bg]);
      }
    }
  }
  return img;
}

// ---- MSX2 linear bitmaps -----------------------------------------------------
// 4 bits per pixel (SCREEN 5 = 256 wide, SCREEN 7 = 512 wide).
function renderLinear4bpp(v, width, pal) {
  const bytesPerLine = width / 2;
  const h = Math.min(212, Math.floor(v.length / bytesPerLine));
  if (h < 1) return null;
  const img = newImage(width, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < width; x += 2) {
    const byte = v[y * bytesPerLine + (x >> 1)] ?? 0;
    put(img, x, y, pal[(byte >> 4) & 0x0f]);
    put(img, x + 1, y, pal[byte & 0x0f]);
  }
  return img;
}

// 2 bits per pixel (SCREEN 6 = 512 wide, 4 colours).
function renderLinear2bpp(v, pal) {
  const width = 512, bytesPerLine = 128;
  const h = Math.min(212, Math.floor(v.length / bytesPerLine));
  if (h < 1) return null;
  const img = newImage(width, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < width; x += 4) {
    const byte = v[y * bytesPerLine + (x >> 2)] ?? 0;
    for (let p = 0; p < 4; p++) put(img, x + p, y, pal[(byte >> (6 - p * 2)) & 3]);
  }
  return img;
}

// YJK modes: SCREEN 12 (pure YJK) and SCREEN 10/11 (YJK + palette "YAE"). 256 wide,
// 4 pixels packed into 4 consecutive bytes sharing chroma (J,K); each byte carries one
// pixel's luminance Y. In 10/11, bit 3 flags a palette pixel instead.
const clamp5 = (v) => (v < 0 ? 0 : v > 31 ? 31 : v);
function renderYJK(v, mode, pal) {
  const width = 256, bpl = 256;
  const h = Math.min(212, Math.floor(v.length / bpl));
  if (h < 1) return null;
  const yae = (mode === 10 || mode === 11);
  const img = newImage(width, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < width; x += 4) {
      const o = y * bpl + x;
      const b = [v[o] ?? 0, v[o + 1] ?? 0, v[o + 2] ?? 0, v[o + 3] ?? 0];
      let K = (b[0] & 7) | ((b[1] & 7) << 3); if (K >= 32) K -= 64;
      let J = (b[2] & 7) | ((b[3] & 7) << 3); if (J >= 32) J -= 64;
      for (let i = 0; i < 4; i++) {
        if (yae && (b[i] & 0x08)) { put(img, x + i, y, pal[(b[i] >> 4) & 15]); continue; }
        const Y = b[i] >> 3;
        const r = clamp5(Y + J), g = clamp5(Y + K), bl = clamp5((5 * Y - 2 * J - K) >> 2);
        put(img, x + i, y, [Math.round(r * 255 / 31), Math.round(g * 255 / 31), Math.round(bl * 255 / 31)]);
      }
    }
  }
  return img;
}

// 8 bits per pixel, fixed GRB 3-3-2 palette (SCREEN 8 = 256 wide).
function renderSC8(v) {
  const width = 256, bytesPerLine = 256;
  const h = Math.min(212, Math.floor(v.length / bytesPerLine));
  if (h < 1) return null;
  const img = newImage(width, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < width; x++) {
    const b = v[y * bytesPerLine + x] ?? 0;
    const g = (b >> 5) & 7, r = (b >> 2) & 7, bl = b & 3;
    put(img, x, y, [c3to8(r), c3to8(g), Math.round(bl * 255 / 3)]);
  }
  return img;
}

// Render any supported mode. Palette precedence for the customisable MSX2 modes:
// the palette embedded in the dump itself (most authoritative), then one from a
// sibling .PLx file (`palette` arg), then the MSX2 default.
export function renderScreen(mode, bytes, palette) {
  const v = stripHeader(bytes);
  const pal = () => embeddedPalette(v, mode) || palette || MSX2_DEFAULT;
  switch (mode) {
    case 1: return { img: renderSC1(v, MSX1), label: 'MSX SCREEN 1 image' };
    case 2: return { img: renderSC2(v, MSX1), label: 'MSX SCREEN 2 image' };
    case 4: return { img: renderSC2(v, pal()), label: 'MSX2 SCREEN 4 image' };
    case 5: return { img: renderLinear4bpp(v, 256, pal()), label: 'MSX2 SCREEN 5 image' };
    case 6: return { img: renderLinear2bpp(v, pal()), label: 'MSX2 SCREEN 6 image' };
    case 7: return { img: renderLinear4bpp(v, 512, pal()), label: 'MSX2 SCREEN 7 image' };
    case 8: return { img: renderSC8(v), label: 'MSX2 SCREEN 8 image' };
    case 10: return { img: renderYJK(v, 10, pal()), label: 'MSX2+ SCREEN 10 image (YJK)' };
    case 11: return { img: renderYJK(v, 11, pal()), label: 'MSX2+ SCREEN 11 image (YJK)' };
    case 12: return { img: renderYJK(v, 12, pal()), label: 'MSX2+ SCREEN 12 image (YJK)' };
    default: return null;
  }
}
