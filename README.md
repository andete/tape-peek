# Tape Peek

**▶ Live: <https://damad.be/joost/tape-peek/>**

A polished, **100% client-side** web tool for inspecting and extracting files from
MSX cassettes — both `.cas` images **and `.wav` audio recordings of real tapes**.
Drag a tape in, browse the files it holds, preview them, and download them
individually or as a `.zip`. **Nothing is ever uploaded** — all parsing, including
the FSK audio decoding, happens in your browser.

It's the tape-shaped sibling of **Disk Peek** — live at
<https://damad.be/joost/disk-peek/> ([source](https://github.com/andete/disk-peek)) —
sharing its MSX-BASIC detokenizer, screen renderers, and Z80 disassembler.

## Features

- **Drag & drop** (or browse) a `.cas` image, a `.wav` recording, **or a `.zip`**
  containing either — no server, works offline. If a `.zip` holds several tapes, a
  picker lets you choose; one tape loads straight away. DEFLATE is inflated by the
  browser's native `DecompressionStream` (no libraries).
- **Decodes tape audio (`.wav`) directly** — the raw FSK waveform of a cassette
  recording is demodulated into blocks and files in the browser (see
  [The `.wav` audio path](#the-wav-audio-path) below). Auto-detects the baud rate.
- **File list** in tape order, with each file's type, size, and block count.
- **Smart previews:**
  - MSX‑BASIC programs (CSAVE) are **detokenized** back to a readable listing.
  - ASCII files (`SAVE "CAS:",A`) shown as text.
  - **MSX screen images** rendered from a screen-dump binary's VRAM: a BSAVE block
    whose load addresses match a known screen mode (SCREEN 1/2, 5, 8) is
    **auto-detected** and drawn, using the palette embedded in the dump when present.
  - Binaries (BSAVE) shown as a hex dump — with the **begin/end/exec** load
    addresses decoded from the tape header — and a **Z80 disassembly** view
    (origin taken from the header). BSAVE binaries default to the disassembly view.
  - A per-file view toggle (Decoded ⇄ Hex, or Z80 ⇄ Hex).
- **Robust block reader** for real-world tapes:
  - splits the stream at each cassette-header magic (`1F A6 DE BA CC 13 7D 74`),
  - groups header + data blocks into files by their ID byte (`D3`/`EA`/`D0`),
  - keeps **non-standard blocks** (custom turbo loaders, stray data) as raw blocks
    instead of dropping them, and notes them.
- **Try it instantly** with the bundled [sample tape](samples/sample.cas) — one file
  per preview type: tokenized BASIC, ASCII text, a BSAVE binary, a SCREEN 2 image,
  and a headerless raw block.
- **Download** individual files (reconstructed into their conventional on-disk form:
  BASIC as a `0xFF`-prefixed `.bas`, binaries as a BSAVE `.bin`, ASCII as `.asc`),
  or bundle everything into a `.zip`.
- **Save the decoded `.cas`** — when you open a `.wav`, one click writes out the
  `.cas` image the FSK decoder produced, so the slow audio decode is a one-time step
  (open the `.cas` next time, or use it in an emulator).

## The .cas format, briefly

A `.cas` file is the byte-level image of an MSX tape. It is a flat sequence of
**blocks**, each introduced by the 8-byte cassette-header identifier

```
1F A6 DE BA CC 13 7D 74
```

(a leader tone on the real tape, collapsed to this magic word in the `.cas`;
openMSX aligns each magic to an 8-byte boundary). The MSX BASIC ROM lays a *file*
down as a header block followed by its data:

| ID byte (×10) | File type | Data layout |
|---------------|-----------|-------------|
| `0xD3` | tokenized BASIC (CSAVE) | one block: the tokenized program body |
| `0xD0` | binary (BSAVE) | one block: begin, end, exec (2B LE ×3) + code |
| `0xEA` | ASCII (`SAVE ...,A`) | 256-byte blocks, ending at a Ctrl-Z (`0x1A`) |

The header block also carries the 6-character MSX filename.

## The `.wav` audio path

A `.wav` is an actual audio recording of a tape, so there is no block structure to
read — it has to be **demodulated**. MSX tape is Kansas-City-style **FSK**: a `0`
bit is one cycle of the low tone, a `1` bit is two cycles of the high tone (exactly
double), and a byte is framed as start(0) / 8 data bits LSB-first / stop(1). A block
is preceded by a **leader** (a continuous high-tone carrier) — on real tape *that*
is the block boundary, not the `1F A6 …` sync word (which belongs only to the `.cas`
container).

[`js/wav.js`](js/wav.js) decodes it:

1. read the PCM samples (8/16-bit, mono/stereo), remove DC;
2. find edges with a **Schmitt trigger** (hysteresis rejects the comparator chatter
   real analog captures have at the zero crossing) and measure **half-periods**;
3. find every **leader** — a long run of near-uniform half-periods (a pure carrier
   tone) — with no global threshold, so a leader at *any* baud is found the same way;
4. **calibrate per block**: each leader sets the short/long discrimination threshold
   for the block that follows it (this is what the real MSX BIOS's `TAPION` does —
   it measures the leader tone rather than being told the rate);
5. turn each block's half-periods into bits (`LL`→0, `SSSS`→1) and frame them into
   bytes (start 0 / 8 LSB-first / stop 1);
6. re-emit the blocks behind the `.cas` magic — a synthetic `.cas` the same reader
   then parses unchanged.

Per-block calibration matters because a tape must **open with a block the BIOS can
load** (standard 1200/2400 baud), but many games then switch to a **faster custom
loader** for the bulk data. A single global threshold can't read both; calibrating
from each block's own leader recovers the standard opening block even on such tapes
(a small BSAVE boot stub that installs the turbo loader), while the turbo blocks
that follow show as raw data.

The FSK scheme is the documented MSX cassette format (Kansas-City-style FSK, MSX2
Technical Handbook cassette I/O chapter): the two tones are an octave apart, the
byte frame is start(0) / 8 data LSB-first / stop(1), and a block is preceded by a
leader carrier. The Schmitt-trigger front-end, weighted-2-means / per-block leader
calibration, and block segmentation are this project's own, tuned for real, noisy,
mixed-baud captures.

Blocks that carry no standard ROM file header — a turbo loader's payload, or a
partial capture — are shown honestly as **raw blocks**, with a note, rather than
mis-parsed. A tape whose *every* block is raw falls into one of three cases, none of
which a decoder can turn into named files: a **secondary/data tape** (the loader was
already in memory from another medium — pure `begin/end/exec` data blocks with no
header, e.g. multi-load games or save tapes), a **non-standard/custom** encoding, or
a **corrupt** capture. Sub-audio hum or DC drift on the lead-in is rejected as a
leader (`MIN_TONE_HZ`), so it can't spawn phantom blocks.

## Running it

It's a static site with **no build step**. Because it uses ES modules, serve it over
HTTP (opening `file://` directly won't load the modules):

```sh
python3 -m http.server 8778
# then open http://localhost:8778/
```

To deploy, copy the folder to any static host. To rebuild the sample tape:

```sh
node tools/make-sample-tape.mjs
```

## Project layout

| File | Purpose |
|------|---------|
| [`index.html`](index.html) | Page shell |
| [`css/styles.css`](css/styles.css) | Theme-aware styling (light/dark) |
| [`js/cas.js`](js/cas.js) | `.cas` reader (blocks, file grouping, raw-block handling) |
| [`js/wav.js`](js/wav.js) | `.wav` FSK decoder (edges → half-periods → bits → blocks → synthetic `.cas`) |
| [`js/unzip.js`](js/unzip.js) | dependency-free ZIP *reader* (central directory + native DEFLATE) for tapes shipped in a `.zip` |
| [`js/msxbasic.js`](js/msxbasic.js) | MSX‑BASIC detokenizer (canonical token table) |
| [`js/preview.js`](js/preview.js) | Preview dispatch: BASIC / text / image / binary |
| [`js/screens.js`](js/screens.js) | MSX screen renderers (SCREEN 1/2/4/5/6/7/8) + palettes |
| [`js/z80.js`](js/z80.js) | Z80 disassembler (CB/ED/DD/FD/DDCB/FDCB) |
| [`js/zip.js`](js/zip.js) | Minimal dependency-free ZIP writer (store method) |
| [`js/app.js`](js/app.js) | UI wiring |
| [`tools/make-sample-tape.mjs`](tools/make-sample-tape.mjs) | Node script that builds the bundled `samples/sample.cas` |

## Notes & limitations

- Input formats: `.cas` (openMSX-style byte image) and `.wav` (PCM tape audio,
  8/16-bit, mono/stereo), either loose or inside a `.zip`. `.tsx` and compressed
  audio are out of scope.
- Read/extract only, by design — writing tapes back out is out of scope.
- Custom turbo-loader blocks are kept as raw data but not decoded; their internal
  structure is loader-specific. A `.wav` of a turbo-loaded game therefore shows raw
  blocks (validated: the standard ROM-format tapes in the test corpus decode to
  files; the turbo ones have no standard headers for *any* decoder to find).
- WAV decoding tolerates the noise of real analog captures but is not magic — a very
  degraded recording may frame some bytes wrongly.
- Screen auto-detection covers only the modes whose VRAM size is unambiguous
  (SCREEN 1/2, 5, 8); the 256-wide MSX2 modes share a size and can't be told apart
  from load addresses alone.
- Disassembly is **Z80** only.

## License

[MIT](LICENSE) © 2026 Joost Yervante Damad.
