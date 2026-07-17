// wav.js — decode an MSX cassette FSK recording (.wav) back into a .cas byte
// stream, so the rest of the app can treat it exactly like a .cas image.
//
// MSX tape is Kansas-City-style FSK (MSX2 Technical Handbook, cassette I/O):
//   * a '0' bit  = one cycle of the low  tone   (1200 Hz @ 1200 baud)
//   * a '1' bit  = two cycles of the high tone   (2400 Hz @ 1200 baud)
//   * byte frame = 1 start bit (0), 8 data bits LSB-first, >=1 stop bits (1)
//   * a block    = a leader (continuous high tone) then the framed bytes
//
// The high tone is exactly twice the low, so a '1' and a '0' take the same time
// and the decoder is baud-agnostic: it measures edge-to-edge *half-periods* and
// auto-thresholds the two clusters (short = high tone, long = low tone) from the
// signal itself. A 2400-baud recording (2400/4800 Hz) decodes the same way.
//
// On real tape the block boundary is the leader tone — there is no `1F A6 …` sync
// word (that belongs to the .cas *container*, not the audio). So this decoder
// finds leaders, cuts the stream into blocks there, and re-emits each block behind
// the .cas magic, yielding a synthetic .cas that cas.js parses unchanged.
//
// The FSK scheme is the documented MSX cassette format (Kansas-City-style FSK, MSX2
// Technical Handbook); the hysteresis edge detector, threshold clustering, and
// per-block leader calibration here are tuned for noisy analog captures, where a
// plain zero-crossing chatters.

const MAGIC = [0x1f, 0xa6, 0xde, 0xba, 0xcc, 0x13, 0x7d, 0x74];

// A run of this many consecutive near-uniform half-periods is a leader (a pure
// carrier tone, so all its halves are the same length). Framed data can't sustain
// such a run: the most uniform halves a byte produces is ~36 (a 0xFF's eight '1'
// bits + stop, all short) or ~18 (a 0x00's zeros, all long), each bounded by the
// opposite-length start/stop bit. 80 clears both while any real leader (thousands
// of halves) trips it at once — and, crucially, this test needs no prior threshold,
// so each leader can *calibrate* the threshold for the block that follows it.
const LEADER_RUN = 80;

// A leader half must stay within ±this of the running reference to extend the run.
// The two tones are an octave apart (long ≈ 2× short), so this MUST be < 0.5 or a
// run anchored on a long half would also admit shorts and swallow mixed data as a
// false leader. 0.35 separates them cleanly while tolerating tape wow/flutter.
const LEADER_TOL = 0.35;

// Lowest plausible leader-tone frequency. The MSX high tone is ≥2400 Hz (1200 baud);
// even a badly speed-degraded capture stays well above this. A "leader" slower than
// this is mains hum or DC drift on the lead-in, not a tone — rejecting it stops such
// junk from calibrating (and fragmenting) a block. Bounds the short half from above.
const MIN_TONE_HZ = 500;

// Discrimination threshold as a multiple of the leader's (short/high-tone) half.
// A long half is ~2× a short one, so 1.5× is the midpoint between the two clusters
// — the most jitter-tolerant split (the value the reference host decoder uses). The
// MSX BIOS uses 1.75× to reject a leader→data transition artifact, but on noisy
// analog captures the wider long-side margin of the midpoint reads back better.
const THRESH_MULT = 1.5;

// ---- WAV container -----------------------------------------------------------
// Returns { samples: Float64Array (channel 0, DC-removed), rate }.
function readWav(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 ||
      String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'RIFF' ||
      String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) !== 'WAVE') {
    throw new Error('Not a WAV file (missing RIFF/WAVE header).');
  }
  let fmt = null, dataOff = 0, dataLen = 0, off = 12;
  while (off + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
    const sz = dv.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = {
        format: dv.getUint16(body, true),
        channels: dv.getUint16(body + 2, true),
        rate: dv.getUint32(body + 4, true),
        bits: dv.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      dataOff = body;
      dataLen = Math.min(sz, bytes.length - body);
    }
    off = body + sz + (sz & 1);
  }
  if (!fmt) throw new Error('WAV has no "fmt " chunk.');
  if (!dataLen) throw new Error('WAV has no "data" chunk.');
  if (fmt.format !== 1) throw new Error(`Unsupported WAV encoding (format ${fmt.format}); only PCM is supported.`);
  if (fmt.bits !== 8 && fmt.bits !== 16) throw new Error(`Unsupported sample width (${fmt.bits}-bit); only 8- and 16-bit PCM are supported.`);

  const ch = fmt.channels || 1;
  const bytesPerSample = fmt.bits / 8;
  const frame = bytesPerSample * ch;
  const n = Math.floor(dataLen / frame);
  const s = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) {
    const o = dataOff + i * frame;           // channel 0
    const v = fmt.bits === 16 ? dv.getInt16(o, true) : bytes[o] - 128;
    s[i] = v;
    mean += v;
  }
  mean /= (n || 1);
  for (let i = 0; i < n; i++) s[i] -= mean;   // remove DC so crossings sit at 0
  return { samples: s, rate: fmt.rate };
}

// ---- edges → half-periods ----------------------------------------------------
// Schmitt-trigger crossings: register an edge only after the signal decisively
// swings past ±H, so comparator chatter at the zero-crossing doesn't spawn spurious
// tiny half-periods. H is a small fraction of the peak magnitude — high enough to
// clear the chatter, low enough to still catch the fast half-cycles at 2400 baud.
function halfPeriods(samples) {
  const n = samples.length;
  if (n < 2) return [];
  let peak = 0;
  for (let i = 0; i < n; i++) { const a = Math.abs(samples[i]); if (a > peak) peak = a; }
  if (peak === 0) return [];
  const H = peak * 0.12;

  const hp = [];
  let last = -1;          // sample index of last registered edge
  let state = 0;          // -1 below −H, +1 above +H, 0 unknown
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    if (state <= 0 && v > H) {
      if (last >= 0) hp.push(i - last);
      last = i; state = 1;
    } else if (state >= 0 && v < -H) {
      if (last >= 0) hp.push(i - last);
      last = i; state = -1;
    }
  }
  return hp;
}

// Split the two half-period clusters (short = high tone, long = low tone). The
// tones are an octave apart, so the long cluster sits near 2× the short. A
// weighted 2-means over a bounded histogram finds both centres robustly — it
// doesn't care that the short cluster is often split across two adjacent bins (a
// single-mode estimate mistakes the long bin for the short one), and silence gaps
// (huge half-periods) are excluded by the histogram cap. The threshold at the
// midpoint equals 1.5× the short centre, matching the reference decoder.
// Returns { thr, shortCentre, longCentre }.
function autoThreshold(hp) {
  const CAP = 128;
  const hist = new Float64Array(CAP + 1);
  let counted = 0;
  for (const h of hp) if (h >= 1 && h <= CAP) { hist[h]++; counted++; }
  if (counted === 0) { const m = hp[0] || 8; return { thr: m * 1.5, shortCentre: m, longCentre: m * 2 }; }

  // Initialise the two centroids at the 25th / 75th weighted percentiles.
  const pct = (p) => {
    let target = counted * p, acc = 0;
    for (let v = 1; v <= CAP; v++) { acc += hist[v]; if (acc >= target) return v; }
    return CAP;
  };
  let lo = pct(0.25), hi = pct(0.75);
  if (hi <= lo) hi = lo + 1;

  for (let iter = 0; iter < 20; iter++) {
    const mid = (lo + hi) / 2;
    let loW = 0, loN = 0, hiW = 0, hiN = 0;
    for (let v = 1; v <= CAP; v++) {
      const c = hist[v];
      if (c === 0) continue;
      if (v <= mid) { loW += v * c; loN += c; } else { hiW += v * c; hiN += c; }
    }
    const nlo = loN ? loW / loN : lo, nhi = hiN ? hiW / hiN : hi;
    if (nlo === lo && nhi === hi) break;
    lo = nlo; hi = nhi;
  }
  const shortCentre = Math.min(lo, hi), longCentre = Math.max(lo, hi);
  return { thr: (shortCentre + longCentre) / 2, shortCentre, longCentre };
}

// ---- leaders → per-block calibration -----------------------------------------
// Find every leader: a maximal run of ≥ LEADER_RUN near-uniform half-periods. No
// global threshold is used — the run is grown by relative similarity, so a leader
// at *any* baud is found the same way. This is what lets each block be decoded at
// its own rate: a tape may open with a standard-baud (BIOS-loadable) block and then
// switch to a faster custom loader, and each leader recalibrates for what follows.
// Returns [{ start, end, shortRef }] — the leader's span and its short-half length.
function findLeaders(hp, maxShortRef) {
  const n = hp.length;
  const leaders = [];
  let i = 0;
  while (i < n) {
    let ref = hp[i], j = i, cnt = 0;
    // Grow while each half is within ±LEADER_TOL of the running reference (a pure
    // tone stays tight; the first opposite-length data bit breaks out immediately).
    while (j < n && Math.abs(hp[j] - ref) <= Math.max(1.5, ref * LEADER_TOL)) {
      ref += (hp[j] - ref) * 0.1;          // slow drift-follow
      j++; cnt++;
    }
    if (cnt >= LEADER_RUN) {
      // Refine the short reference as the median over the run (robust to drift).
      const run = Array.prototype.slice.call(hp, i, j).sort((a, b) => a - b);
      const shortRef = run[run.length >> 1];
      // A uniform run this long but too slow to be an MSX tone is hum/DC drift, not
      // a leader — skip it rather than let it calibrate (and shred) the next block.
      if (shortRef <= maxShortRef) leaders.push({ start: i, end: j, shortRef });
      i = j;
    } else i = j > i ? j : i + 1;
  }
  return leaders;
}

// ---- half-periods → bits (against a per-block threshold) ---------------------
// A half ≤ thr is short (high tone), > thr is long (low tone). 'LL' => bit 0 (one
// low cycle = two long halves); 'SSSS' => bit 1 (two high cycles = four short
// halves). Stray unmatched halves (leader tails, transition artifacts) are skipped.
function decodeBits(hp, a, b, thr) {
  const bits = [];
  let i = a;
  while (i < b) {
    if (hp[i] > thr) {                                   // long
      if (i + 1 < b && hp[i + 1] > thr) { bits.push(0); i += 2; }
      else i += 1;
    } else {                                             // short
      if (i + 3 < b && hp[i + 1] <= thr && hp[i + 2] <= thr && hp[i + 3] <= thr) { bits.push(1); i += 4; }
      else i += 1;
    }
  }
  return bits;
}

// Frame a block's bits into bytes: skip leader/stop 1-bits, resync on each start
// bit (0), read 8 data bits LSB-first.
function frameBytes(bits, stopBits = 1) {
  const out = [];
  let i = 0;
  const n = bits.length;
  while (i < n) {
    if (bits[i] !== 0) { i += 1; continue; }
    if (i + 9 > n) break;
    let val = 0;
    for (let k = 0; k < 8; k++) val |= bits[i + 1 + k] << k;
    out.push(val);
    i += 9 + stopBits;
  }
  return out;
}

// ---- top level ---------------------------------------------------------------
// Decode a .wav to a synthetic .cas byte stream (+ some info for the UI).
const baudOf = (shortRef, rate) => Math.round(rate / (2 * shortRef) / 2 / 100) * 100;

export function decodeWavToCas(bytes) {
  const { samples, rate } = readWav(bytes);
  const hp = halfPeriods(samples);
  if (hp.length < 32) throw new Error('No cassette signal found in this WAV (too few edges).');

  // A block follows each leader, ending where the next leader begins. Each block
  // is decoded at the threshold its own leader calibrates — so the opening
  // BIOS-loadable block reads at standard baud even if a later block speeds up.
  const leaders = findLeaders(hp, rate / (2 * MIN_TONE_HZ));
  const blocks = [], perBlock = [];
  if (leaders.length === 0) {
    // No leader found (unusual) — fall back to one global threshold over it all.
    const { thr } = autoThreshold(hp);
    const b = frameBytes(decodeBits(hp, 0, hp.length, thr));
    if (b.length) { blocks.push(b); perBlock.push({ baud: baudOf(thr / THRESH_MULT, rate), thr }); }
  } else {
    for (let k = 0; k < leaders.length; k++) {
      // Decode from just after this leader up to the start of the next leader.
      const start = leaders[k].end;
      const stop = k + 1 < leaders.length ? leaders[k + 1].start : hp.length;
      const thr = leaders[k].shortRef * THRESH_MULT;
      const b = frameBytes(decodeBits(hp, start, stop, thr));
      if (b.length) { blocks.push(b); perBlock.push({ baud: baudOf(leaders[k].shortRef, rate), thr: +thr.toFixed(2) }); }
    }
  }
  if (blocks.length === 0) throw new Error('Found a cassette signal but could not frame any bytes (recording may be too degraded).');

  // Assemble a synthetic .cas: magic + bytes per block.
  let total = 0;
  for (const bl of blocks) total += 8 + bl.length;
  const cas = new Uint8Array(total);
  let o = 0;
  for (const bl of blocks) {
    cas.set(MAGIC, o); o += 8;
    cas.set(bl, o); o += bl.length;
  }

  const bauds = [...new Set(perBlock.map((p) => p.baud))];
  const info = {
    rate,
    halfPeriods: hp.length,
    baud: perBlock.length ? perBlock[0].baud : null,   // the opening (BIOS-loadable) block
    bauds,
    mixed: bauds.length > 1,
    shortHz: perBlock.length ? Math.round(perBlock[0].baud * 2) : null,
    longHz: perBlock.length ? perBlock[0].baud : null,
    blocks: blocks.length,
    bytes: total - 8 * blocks.length,
  };
  return { cas, info };
}
