// z80.js — a compact, dependency-free Z80 disassembler.
//
// Covers the documented instruction set including the CB / ED / DD / FD / DDCB / FDCB
// prefixes. Emits one line per instruction: address, raw bytes, and mnemonic. The
// origin address matters for JR/DJNZ/JP/CALL targets, so callers pass the load
// address (e.g. a BSAVE header's start, or 0x0100 for an MSX-DOS .COM).

const R = ['B', 'C', 'D', 'E', 'H', 'L', '(HL)', 'A'];
const RP = ['BC', 'DE', 'HL', 'SP'];
const RP2 = ['BC', 'DE', 'HL', 'AF'];
const CC = ['NZ', 'Z', 'NC', 'C', 'PO', 'PE', 'P', 'M'];
const ALU = ['ADD A,', 'ADC A,', 'SUB ', 'SBC A,', 'AND ', 'XOR ', 'OR ', 'CP '];
const ROT = ['RLC', 'RRC', 'RL', 'RR', 'SLA', 'SRA', 'SLL', 'SRL'];

const hx = (n, w) => n.toString(16).toUpperCase().padStart(w, '0') + 'H';
const off = (d) => (d < 0 ? '-' : '+') + hx(Math.abs(d), 2);   // (IX+d) displacement
const s8 = (b) => (b < 0x80 ? b : b - 0x100);

// Fixed opcode tables for the 0x00–0x3F and 0xC0–0xFF rows (the middle rows are
// generated from R/ALU). Placeholders: %b byte, %w word, %j relative target.
const MAIN_LOW = {
  0x00: 'NOP', 0x07: 'RLCA', 0x08: "EX AF,AF'", 0x0F: 'RRCA',
  0x10: 'DJNZ %j', 0x17: 'RLA', 0x18: 'JR %j', 0x1F: 'RRA',
  0x20: 'JR NZ,%j', 0x27: 'DAA', 0x28: 'JR Z,%j', 0x2F: 'CPL',
  0x30: 'JR NC,%j', 0x37: 'SCF', 0x38: 'JR C,%j', 0x3F: 'CCF',
  0x02: 'LD (BC),A', 0x0A: 'LD A,(BC)', 0x12: 'LD (DE),A', 0x1A: 'LD A,(DE)',
  0x22: 'LD (%w),HL', 0x2A: 'LD HL,(%w)', 0x32: 'LD (%w),A', 0x3A: 'LD A,(%w)',
};
const MAIN_HIGH = {
  0xC0: 'RET NZ', 0xC1: 'POP BC', 0xC2: 'JP NZ,%w', 0xC3: 'JP %w', 0xC4: 'CALL NZ,%w',
  0xC5: 'PUSH BC', 0xC6: 'ADD A,%b', 0xC7: 'RST 00H', 0xC8: 'RET Z', 0xC9: 'RET',
  0xCA: 'JP Z,%w', 0xCC: 'CALL Z,%w', 0xCD: 'CALL %w', 0xCE: 'ADC A,%b', 0xCF: 'RST 08H',
  0xD0: 'RET NC', 0xD1: 'POP DE', 0xD2: 'JP NC,%w', 0xD3: 'OUT (%b),A', 0xD4: 'CALL NC,%w',
  0xD5: 'PUSH DE', 0xD6: 'SUB %b', 0xD7: 'RST 10H', 0xD8: 'RET C', 0xD9: 'EXX',
  0xDA: 'JP C,%w', 0xDB: 'IN A,(%b)', 0xDC: 'CALL C,%w', 0xDE: 'SBC A,%b', 0xDF: 'RST 18H',
  0xE0: 'RET PO', 0xE1: 'POP HL', 0xE2: 'JP PO,%w', 0xE3: 'EX (SP),HL', 0xE4: 'CALL PO,%w',
  0xE5: 'PUSH HL', 0xE6: 'AND %b', 0xE7: 'RST 20H', 0xE8: 'RET PE', 0xE9: 'JP (HL)',
  0xEA: 'JP PE,%w', 0xEB: 'EX DE,HL', 0xEC: 'CALL PE,%w', 0xEE: 'XOR %b', 0xEF: 'RST 28H',
  0xF0: 'RET P', 0xF1: 'POP AF', 0xF2: 'JP P,%w', 0xF3: 'DI', 0xF4: 'CALL P,%w',
  0xF5: 'PUSH AF', 0xF6: 'OR %b', 0xF7: 'RST 30H', 0xF8: 'RET M', 0xF9: 'LD SP,HL',
  0xFA: 'JP M,%w', 0xFB: 'EI', 0xFC: 'CALL M,%w', 0xFE: 'CP %b', 0xFF: 'RST 38H',
};

// ED-prefixed opcodes (sparse; anything absent disassembles as a DB pair).
const ED = {
  0x40: 'IN B,(C)', 0x41: 'OUT (C),B', 0x42: 'SBC HL,BC', 0x43: 'LD (%w),BC', 0x44: 'NEG',
  0x45: 'RETN', 0x46: 'IM 0', 0x47: 'LD I,A', 0x48: 'IN C,(C)', 0x49: 'OUT (C),C',
  0x4A: 'ADC HL,BC', 0x4B: 'LD BC,(%w)', 0x4D: 'RETI', 0x4F: 'LD R,A',
  0x50: 'IN D,(C)', 0x51: 'OUT (C),D', 0x52: 'SBC HL,DE', 0x53: 'LD (%w),DE', 0x56: 'IM 1',
  0x57: 'LD A,I', 0x58: 'IN E,(C)', 0x59: 'OUT (C),E', 0x5A: 'ADC HL,DE', 0x5B: 'LD DE,(%w)',
  0x5E: 'IM 2', 0x5F: 'LD A,R', 0x60: 'IN H,(C)', 0x61: 'OUT (C),H', 0x62: 'SBC HL,HL',
  0x63: 'LD (%w),HL', 0x67: 'RRD', 0x68: 'IN L,(C)', 0x69: 'OUT (C),L', 0x6A: 'ADC HL,HL',
  0x6B: 'LD HL,(%w)', 0x6F: 'RLD', 0x70: 'IN (C)', 0x71: 'OUT (C),0', 0x72: 'SBC HL,SP',
  0x73: 'LD (%w),SP', 0x78: 'IN A,(C)', 0x79: 'OUT (C),A', 0x7A: 'ADC HL,SP', 0x7B: 'LD SP,(%w)',
  0xA0: 'LDI', 0xA1: 'CPI', 0xA2: 'INI', 0xA3: 'OUTI', 0xA8: 'LDD', 0xA9: 'CPD', 0xAA: 'IND',
  0xAB: 'OUTD', 0xB0: 'LDIR', 0xB1: 'CPIR', 0xB2: 'INIR', 0xB3: 'OTIR', 0xB8: 'LDDR',
  0xB9: 'CPDR', 0xBA: 'INDR', 0xBB: 'OTDR',
};

// Which unprefixed opcodes address (HL) — under DD/FD these take an (IX+d) displacement.
const USES_HL_MEM = new Set([
  0x34, 0x35, 0x36, 0x46, 0x4E, 0x56, 0x5E, 0x66, 0x6E,
  0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x77, 0x7E,
  0x86, 0x8E, 0x96, 0x9E, 0xA6, 0xAE, 0xB6, 0xBE,
]);

// Decode a single unprefixed opcode's mnemonic template (before operand fill).
function mainTemplate(op) {
  if (op in MAIN_LOW) return MAIN_LOW[op];
  if (op in MAIN_HIGH) return MAIN_HIGH[op];
  const x = op >> 6, y = (op >> 3) & 7, z = op & 7;
  if (x === 0) {
    if (z === 1) return (op & 8) ? `ADD HL,${RP[y >> 1]}` : `LD ${RP[y >> 1]},%w`;
    if (z === 3) return (op & 8) ? `DEC ${RP[y >> 1]}` : `INC ${RP[y >> 1]}`;
    if (z === 4) return `INC ${R[y]}`;
    if (z === 5) return `DEC ${R[y]}`;
    if (z === 6) return `LD ${R[y]},%b`;
  }
  if (x === 1) return op === 0x76 ? 'HALT' : `LD ${R[y]},${R[z]}`;
  if (x === 2) return `${ALU[y]}${R[z]}`;
  return `DB ${hx(op, 2)}`;
}

// One instruction. Returns { text, len }. `pos` is the index into `bytes`; `addr`
// is the runtime address of that byte (for computing branch targets).
function decodeOne(bytes, pos, addr) {
  const b0 = bytes[pos];
  const u16 = (o) => (bytes[o] | (bytes[o + 1] << 8)) >>> 0;

  if (b0 === 0xCB) return decodeCB(bytes[pos + 1] ?? 0, 2);
  if (b0 === 0xED) {
    const t = ED[bytes[pos + 1] ?? 0];
    if (!t) return { text: `DB ${hx(0xED, 2)},${hx(bytes[pos + 1] ?? 0, 2)}`, len: 2 };
    return { text: fill(t, bytes, pos + 2, addr + 2), len: 2 + operandLen(t) };
  }
  if (b0 === 0xDD || b0 === 0xFD) return decodeIndex(bytes, pos, addr, b0 === 0xDD ? 'IX' : 'IY');

  const t = mainTemplate(b0);
  return { text: fill(t, bytes, pos + 1, addr + 1), len: 1 + operandLen(t) };
}

function decodeCB(sub, prefixLen) {
  const x = sub >> 6, y = (sub >> 3) & 7, z = sub & 7;
  let text;
  if (x === 0) text = `${ROT[y]} ${R[z]}`;
  else if (x === 1) text = `BIT ${y},${R[z]}`;
  else if (x === 2) text = `RES ${y},${R[z]}`;
  else text = `SET ${y},${R[z]}`;
  return { text, len: prefixLen };
}

function decodeIndex(bytes, pos, addr, reg) {
  const op = bytes[pos + 1] ?? 0;

  if (op === 0xCB) {                       // DDCB / FDCB: displacement THEN sub-opcode
    const d = s8(bytes[pos + 2] ?? 0);
    const sub = bytes[pos + 3] ?? 0;
    const x = sub >> 6, y = (sub >> 3) & 7;
    const target = `(${reg}${off(d)})`;
    let text;
    if (x === 0) text = `${ROT[y]} ${target}`;
    else if (x === 1) text = `BIT ${y},${target}`;
    else if (x === 2) text = `RES ${y},${target}`;
    else text = `SET ${y},${target}`;
    return { text, len: 4 };
  }

  let t = mainTemplate(op);
  let extra = 0;
  if (USES_HL_MEM.has(op)) {
    const d = s8(bytes[pos + 2] ?? 0);
    t = t.replace('(HL)', `(${reg}${off(d)})`);
    extra = 1;                             // the displacement byte
  } else {
    // Plain HL/H/L substitution (LD IX,nn; ADD IX,rr; PUSH/POP IX; JP (IX); …).
    t = t.replace(/\bHL\b/g, reg).replace(/\bH\b/g, reg + 'H').replace(/\bL\b/g, reg + 'L');
  }
  const opndLen = operandLen(t);
  return { text: fill(t, bytes, pos + 2 + extra, addr + 2 + extra), len: 2 + extra + opndLen };
}

function operandLen(t) {
  if (t.includes('%w')) return 2;
  if (t.includes('%b') || t.includes('%j')) return 1;
  return 0;
}

// Fill %b/%w/%j placeholders from bytes starting at `o` (whose runtime addr is `a`).
function fill(t, bytes, o, a) {
  if (t.includes('%w')) return t.replace('%w', hx((bytes[o] | (bytes[o + 1] << 8)) >>> 0, 4));
  if (t.includes('%b')) return t.replace('%b', hx(bytes[o] ?? 0, 2));
  if (t.includes('%j')) {
    const target = (a + 1 + s8(bytes[o] ?? 0)) & 0xFFFF;
    return t.replace('%j', hx(target, 4));
  }
  return t;
}

// Disassemble `bytes` loaded at `origin`. Caps output so a huge file can't hang.
export function disassemble(bytes, origin = 0, maxBytes = 16 * 1024) {
  const n = Math.min(bytes.length, maxBytes);
  const lines = [];
  let pos = 0;
  while (pos < n) {
    const addr = (origin + pos) & 0xFFFF;
    let { text, len } = decodeOne(bytes, pos, addr);
    if (!len || pos + len > bytes.length) len = 1;   // never stall or overrun
    let raw = '';
    for (let i = 0; i < len; i++) raw += hx(bytes[pos + i], 2).slice(0, 2) + ' ';
    lines.push(`${hx(addr, 4).slice(0, 4)}  ${raw.padEnd(12)} ${text}`);
    pos += len;
  }
  if (bytes.length > maxBytes) {
    lines.push(`…  (${(bytes.length - maxBytes).toLocaleString()} more bytes not shown)`);
  }
  return lines.join('\n');
}
