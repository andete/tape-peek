// app.js — wires the UI: load a cassette image, list its files, preview, download.

import { CasImage } from './cas.js';
import { decodeWavToCas } from './wav.js';
import { preview } from './preview.js';
import { makeZip } from './zip.js';
import { readZip, isZip } from './unzip.js';
import { disassemble } from './z80.js';

const SOURCE_URL = 'https://github.com/andete/tape-peek';
const SAMPLE_URL = 'samples/sample.cas';

const $ = (id) => document.getElementById(id);
const els = {
  dropzone: $('dropzone'), viewer: $('viewer'), fileInput: $('fileInput'),
  browseBtn: $('browseBtn'), sampleBtn: $('sampleBtn'),
  loadAnother: $('loadAnotherBtn'), downloadAll: $('downloadAllBtn'), downloadCas: $('downloadCasBtn'),
  zipPicker: $('zipPicker'), zpName: $('zpName'), zpList: $('zpList'), zpBack: $('zpBack'),
  tapeName: $('tapeName'), tapeBlocks: $('tapeBlocks'), tapeWav: $('tapeWav'), tapeStats: $('tapeStats'),
  tree: $('tree'),
  warnings: $('warnings'), warningsCount: $('warningsCount'), warningsList: $('warningsList'),
  previewEmpty: $('previewEmpty'), previewContent: $('previewContent'),
  previewName: $('previewName'), previewKind: $('previewKind'), previewBody: $('previewBody'),
  viewToggle: $('viewToggle'), downloadFileBtn: $('downloadFileBtn'), sourceLink: $('sourceLink'),
};

let tape = null;          // current CasImage
let selectedFile = null;  // currently previewed file record
let wavInfo = null;       // decode stats when the source was a .wav, else null

els.sourceLink.href = SOURCE_URL;

// ---- Loading -----------------------------------------------------------------
function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function isWav(bytes, name) {
  if (/\.wav$/i.test(name)) return true;
  return bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&   // "RIFF"
    bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45;   // "WAVE"
}

async function loadFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isZip(bytes) || /\.zip$/i.test(file.name)) await handleZip(bytes, file.name);
  else loadTapeBytes(bytes, file.name);
}

function loadTapeBytes(bytes, name) {
  try {
    if (isWav(bytes, name)) {
      const { cas, info } = decodeWavToCas(bytes);
      wavInfo = info;
      tape = new CasImage(cas, name.replace(/\.wav$/i, '.cas'));
    } else {
      wavInfo = null;
      tape = new CasImage(bytes, name);
    }
  } catch (err) {
    const kind = isWav(bytes, name) ? 'decode the WAV tape recording' : 'read this as an MSX cassette image';
    alert(`Could not ${kind}:\n\n${err.message}`);
    console.error(err);
    return;
  }
  renderTape();
}

// Tape files we recognise inside a ZIP. Sizes vary (unlike floppies), so match on
// extension only — skipping macOS/hidden junk.
function looksLikeTape(name) {
  const base = name.split('/').pop();
  if (!base || base.startsWith('.') || name.startsWith('__MACOSX/')) return false;
  const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
  return ext === 'cas' || ext === 'wav';
}

// A tape is often shipped inside a .zip. Look inside: load the one found, or — if
// several — let the user pick.
async function handleZip(bytes, zipName) {
  let entries;
  try { entries = readZip(bytes); }
  catch (err) { alert(`Could not read "${zipName}" as a ZIP file.\n\n${err.message}`); return; }

  const tapes = entries.filter((e) => !e.isDir && looksLikeTape(e.name));
  if (tapes.length === 0) {
    alert(`No cassette files found inside "${zipName}".\n\nExpected a .cas or .wav file.`);
  } else if (tapes.length === 1) {
    await extractAndLoad(tapes[0]);
  } else {
    showZipPicker(zipName, tapes);
  }
}

async function extractAndLoad(entry) {
  let data;
  try { data = await entry.extract(); }
  catch (err) { alert(`Could not extract "${entry.name}" from the ZIP.\n\n${err.message}`); return; }
  loadTapeBytes(data, entry.name.split('/').pop());
}

function showZipPicker(zipName, tapes) {
  els.zpName.textContent = zipName;
  els.zpList.innerHTML = '';
  for (const e of tapes) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'zp-item';
    const icon = document.createElement('span');
    icon.className = 'zp-icon';
    icon.textContent = /\.wav$/i.test(e.name) ? '🎵' : '📼';
    const nm = document.createElement('span');
    nm.className = 'zp-file';
    nm.textContent = e.name;                      // full path within the zip
    const sz = document.createElement('span');
    sz.className = 'zp-size';
    sz.textContent = fmtBytes(e.size);
    btn.append(icon, nm, sz);
    btn.addEventListener('click', () => { els.zipPicker.hidden = true; extractAndLoad(e); });
    li.appendChild(btn);
    els.zpList.appendChild(li);
  }
  els.dropzone.hidden = true;
  els.viewer.hidden = true;
  els.zipPicker.hidden = false;
}

function renderTape() {
  const s = tape.stats();
  els.tapeName.textContent = tape.filename;
  els.tapeBlocks.textContent = `${s.blockCount} block${s.blockCount === 1 ? '' : 's'}`;
  els.downloadCas.hidden = !wavInfo;   // only WAV-sourced tapes have a .cas to save
  if (wavInfo) {
    els.tapeWav.hidden = false;
    els.tapeWav.textContent = `🎵 WAV${wavInfo.baud ? ` · ~${wavInfo.baud} baud` : ''}`;
    els.tapeWav.title =
      `Decoded from tape audio\n` +
      `sample rate ${wavInfo.rate} Hz\n` +
      `opening block tones ${wavInfo.shortHz ?? '?'} / ${wavInfo.longHz ?? '?'} Hz\n` +
      (wavInfo.mixed ? `mixed baud on tape: ${wavInfo.bauds.join(', ')}\n` : '') +
      `${wavInfo.blocks} blocks · ${wavInfo.bytes.toLocaleString()} bytes framed`;
  } else {
    els.tapeWav.hidden = true;
  }
  els.tapeStats.textContent =
    `${s.fileCount} file${s.fileCount === 1 ? '' : 's'} · ${fmtBytes(s.payloadBytes)} of data`;

  renderWarnings();
  renderList();

  els.dropzone.hidden = true;
  els.zipPicker.hidden = true;
  els.viewer.hidden = false;
  els.previewContent.hidden = true;
  els.previewEmpty.hidden = false;
  selectedFile = null;
}

function renderWarnings() {
  const notes = [...tape.warnings];
  // When a recording yields no standard-format files, it almost always used a
  // custom "turbo" loader that the ROM tape format can't describe — say so.
  if (wavInfo && tape.files.length && tape.files.every((f) => f.kind === 'raw')) {
    notes.unshift('This recording appears to use a non-standard (turbo) loader — no standard MSX file headers were found, so its blocks are shown as raw data.');
  }
  els.warningsList.innerHTML = '';
  if (!notes.length) { els.warnings.hidden = true; return; }
  els.warnings.hidden = false;
  els.warningsCount.textContent =
    `${notes.length} note${notes.length === 1 ? '' : 's'} about this tape`;
  for (const w of notes) {
    const li = document.createElement('li');
    li.textContent = w;
    els.warningsList.appendChild(li);
  }
}

// ---- File list ---------------------------------------------------------------
const KIND_LABEL = { basic: 'BASIC', ascii: 'ASCII', binary: 'BIN', raw: 'RAW' };

// The tape-block span a file occupies, e.g. "block 1" or "blocks 1–2".
function blockSpan(file) {
  const last = file.firstBlock + file.blockCount - 1;
  return file.blockCount === 1 ? `block ${file.firstBlock}` : `blocks ${file.firstBlock}–${last}`;
}

function subline(file) {
  // A raw block's name already is its tape position ("block 3"), so don't repeat it.
  if (file.kind === 'raw') return `${fmtBytes(file.data.length)} · no file header`;
  if (file.kind === 'binary') {
    return `${blockSpan(file)} · ${fmtBytes(file.code.length)} · load ${hex4(file.begin)}–${hex4(file.end)}`;
  }
  return `${blockSpan(file)} · ${fmtBytes(file.data.length)}`;
}

function renderList() {
  els.tree.innerHTML = '';
  if (tape.files.length === 0) {
    const li = document.createElement('li');
    li.className = 'preview-empty';
    li.style.padding = '1rem';
    li.textContent = 'No files found on this tape.';
    els.tree.appendChild(li);
    return;
  }
  for (const file of tape.files) {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    const row = document.createElement('div');
    row.className = 'tape-row';

    const index = document.createElement('span');
    index.className = 'tape-index';
    index.textContent = file.index + 1;

    const main = document.createElement('div');
    main.className = 'tape-main';
    const name = document.createElement('span');
    name.className = 'tape-name' + (file.name === '(unnamed)' || file.kind === 'raw' ? ' unnamed' : '');
    name.textContent = file.name;
    const sub = document.createElement('span');
    sub.className = 'tape-sub';
    sub.textContent = subline(file);
    main.append(name, sub);

    const type = document.createElement('span');
    type.className = `tape-type ${file.kind}`;
    type.textContent = KIND_LABEL[file.kind] || 'RAW';

    row.append(index, main, type);
    li.appendChild(row);
    row.addEventListener('click', () => selectFile(file, row));
    els.tree.appendChild(li);
  }
}

// ---- Preview -----------------------------------------------------------------
let currentPreview = null;   // { pv, view, views }

function selectFile(file, rowEl) {
  document.querySelectorAll('.tape-row.selected').forEach((r) => r.classList.remove('selected'));
  rowEl.classList.add('selected');
  selectedFile = file;

  const pv = preview(file);
  const views = viewsFor(pv, file);
  currentPreview = { pv, file, views, view: views[0].id };

  els.previewEmpty.hidden = true;
  els.previewContent.hidden = false;
  els.previewName.textContent = file.name;
  els.previewKind.textContent = pv.title;

  buildToggle(views);
  renderPreviewBody();

  if (window.matchMedia('(max-width: 720px)').matches) {
    els.previewContent.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// Available views per preview kind. First entry is the default.
function viewsFor(pv, file) {
  switch (pv.kind) {
    case 'basic': return [{ id: 'decoded', label: 'BASIC' }, { id: 'hex', label: 'Hex' }];
    case 'text':  return [{ id: 'decoded', label: 'Text' }, { id: 'hex', label: 'Hex' }];
    case 'image': return [{ id: 'decoded', label: 'Image' }, { id: 'hex', label: 'Hex' }];
    default: {
      const z80 = { id: 'disasm', label: 'Z80' }, hex = { id: 'hex', label: 'Hex' };
      // BSAVE binaries read best as code; headerless raw blocks best as hex.
      return (file.kind === 'binary') ? [z80, hex] : [hex, z80];
    }
  }
}

function buildToggle(views) {
  els.viewToggle.innerHTML = '';
  els.viewToggle.hidden = views.length < 2;
  if (views.length < 2) return;
  for (const v of views) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.view = v.id;
    b.textContent = v.label;
    b.classList.toggle('active', v.id === currentPreview.view);
    els.viewToggle.appendChild(b);
  }
}

function setToggle(view) {
  currentPreview.view = view;
  els.viewToggle.querySelectorAll('button').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === view));
}

function renderPreviewBody() {
  const { pv, view } = currentPreview;
  els.previewBody.innerHTML = '';

  if (view === 'disasm') {
    // BSAVE binary → its exec/begin address; a raw block → 0.
    const code = pv.code || new Uint8Array(0);
    const origin = pv.header ? pv.header.begin : 0;
    const note = document.createElement('div');
    note.className = 'bin-header';
    note.innerHTML = `Z80 disassembly · origin <b>0x${hex4(origin)}</b>` +
      (pv.header ? ' (from tape header)' : '');
    const pre = document.createElement('pre');
    pre.className = 'hexdump';
    pre.textContent = disassemble(code, origin);
    els.previewBody.append(note, pre);
    return;
  }

  if (view === 'hex' || pv.kind === 'binary') {
    if (pv.kind === 'binary' && pv.header) {
      const h = document.createElement('div');
      h.className = 'bin-header';
      h.innerHTML =
        `Tape BSAVE header — load <b>0x${hex4(pv.header.begin)}</b> … <b>0x${hex4(pv.header.end)}</b>` +
        ` · exec <b>0x${hex4(pv.header.exec)}</b> · ${pv.header.dataLen.toLocaleString()} bytes`;
      els.previewBody.appendChild(h);
    }
    const pre = document.createElement('pre');
    pre.className = 'hexdump';
    pre.textContent = (view === 'hex' && pv.hex) ? pv.hex() : pv.text;
    els.previewBody.appendChild(pre);
    return;
  }

  if (pv.kind === 'image') {
    const wrap = document.createElement('div');
    wrap.className = 'image-wrap';
    const canvas = document.createElement('canvas');
    canvas.width = pv.image.width;
    canvas.height = pv.image.height;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(new ImageData(pv.image.data, pv.image.width, pv.image.height), 0, 0);
    const cap = document.createElement('div');
    cap.className = 'image-caption';
    cap.textContent = `${pv.image.width}×${pv.image.height} · rendered from VRAM`;
    wrap.append(canvas, cap);
    els.previewBody.appendChild(wrap);
    return;
  }

  // basic / text
  const pre = document.createElement('pre');
  if (pv.kind === 'text') pre.className = 'wrap';
  pre.textContent = pv.text;
  els.previewBody.appendChild(pre);
}

function hex4(n) { return n.toString(16).toUpperCase().padStart(4, '0'); }

// ---- Downloads ---------------------------------------------------------------
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadCurrentFile() {
  if (!selectedFile) return;
  const bytes = tape.downloadBytes(selectedFile);
  downloadBlob(new Blob([bytes], { type: 'application/octet-stream' }), tape.downloadName(selectedFile));
}

// Save the synthetic .cas we decoded from a WAV (tape.bytes is that image).
function downloadCas() {
  if (!wavInfo || !tape) return;
  const name = tape.filename.replace(/\.[^.]+$/, '') + '.cas';
  downloadBlob(new Blob([tape.bytes], { type: 'application/octet-stream' }), name);
}

function downloadAll() {
  if (!tape.files.length) return;
  const seen = new Map();
  const entries = tape.files.map((f) => {
    let name = tape.downloadName(f);
    // Guard against duplicate MSX names (they're only 6 chars) within one .zip.
    const count = seen.get(name) || 0;
    seen.set(name, count + 1);
    if (count) name = name.replace(/(\.[^.]+)?$/, `_${count}$1`);
    return { name, data: tape.downloadBytes(f) };
  });
  const base = tape.filename.replace(/\.[^.]+$/, '') || 'tape';
  downloadBlob(makeZip(entries), `${base}.zip`);
}

// ---- Events ------------------------------------------------------------------
els.browseBtn.addEventListener('click', (e) => { e.stopPropagation(); els.fileInput.click(); });
els.sampleBtn.addEventListener('click', (e) => { e.stopPropagation(); loadSample(); });
els.dropzone.addEventListener('click', (e) => {
  if (e.target === els.browseBtn || e.target === els.sampleBtn) return;
  els.fileInput.click();
});

async function loadSample() {
  try {
    const res = await fetch(SAMPLE_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    wavInfo = null;
    tape = new CasImage(new Uint8Array(buf), 'sample.cas');
    renderTape();
  } catch (err) {
    alert(`Could not load the sample tape (${err.message}).`);
  }
}
els.dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.fileInput.click(); }
});
els.fileInput.addEventListener('change', (e) => {
  if (e.target.files[0]) loadFile(e.target.files[0]);
  e.target.value = '';
});

['dragenter', 'dragover'].forEach((ev) =>
  els.dropzone.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.add('dragover'); }));
['dragleave', 'drop'].forEach((ev) =>
  els.dropzone.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.remove('dragover'); }));
els.dropzone.addEventListener('drop', (e) => {
  const f = e.dataTransfer.files[0];
  if (f) loadFile(f);
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  if (els.viewer.hidden) return;
  e.preventDefault();
  const f = e.dataTransfer.files[0];
  if (f) loadFile(f);
});

els.loadAnother.addEventListener('click', () => {
  els.viewer.hidden = true;
  els.zipPicker.hidden = true;
  els.dropzone.hidden = false;
  tape = null; selectedFile = null; wavInfo = null;
});
els.zpBack.addEventListener('click', () => {
  els.zipPicker.hidden = true;
  els.dropzone.hidden = false;
});
els.downloadAll.addEventListener('click', downloadAll);
els.downloadCas.addEventListener('click', downloadCas);
els.downloadFileBtn.addEventListener('click', downloadCurrentFile);

els.viewToggle.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  setToggle(btn.dataset.view);
  renderPreviewBody();
});
