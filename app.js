// Shelf: a phone reader for PDFs sent from the computer.
// Reads manifest.json + PDFs from a private GitHub repo (contents API, read-only token kept on the device),
// or from a plain folder URL for local testing. No build step, no dependencies besides vendored pdf.js.

import * as pdfjsLib from './vendor/pdfjs/pdf.min.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const $ = (s) => document.querySelector(s);
const LS = {
  source: 'shelf.source', manifest: 'shelf.manifest', pos: 'shelf.pos', seen: 'shelf.seen',
  zoom: 'shelf.zoom', night: 'shelf.night', filter: 'shelf.filter', trim: 'shelf.trim',
};
const PDF_CACHE = 'shelf-pdfs-v1';
const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

// ---------------------------------------------------------------- source

class SourceError extends Error { constructor(msg, kind) { super(msg); this.kind = kind; } }

function getSource() { return load(LS.source, null); }

function encPath(p) { return p.split('/').map(encodeURIComponent).join('/'); }

async function fetchFromSource(path, { fresh = false } = {}) {
  const src = getSource();
  if (!src) throw new SourceError('Not connected yet.', 'setup');
  let res;
  try {
    if (src.kind === 'github') {
      const url = `https://api.github.com/repos/${encodeURIComponent(src.owner)}/${encodeURIComponent(src.repo)}` +
        `/contents/${encPath(path)}?ref=${encodeURIComponent(src.branch || 'main')}`;
      res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${src.token}`,
          Accept: 'application/vnd.github.raw+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        cache: fresh ? 'no-store' : 'default',
        referrerPolicy: 'no-referrer',
      });
    } else {
      const base = new URL(src.base || './', location.href);
      res = await fetch(new URL(encPath(path), base), { cache: fresh ? 'no-store' : 'default' });
    }
  } catch (e) {
    throw new SourceError(navigator.onLine ? 'Could not reach the shelf.' : 'You are offline.', 'offline');
  }
  if (res.ok) return res;
  if (res.status === 401) throw new SourceError('The token was rejected. It may have expired; make a new one in Settings.', 'auth');
  if (res.status === 403) {
    const left = res.headers.get('x-ratelimit-remaining');
    throw new SourceError(left === '0' ? 'GitHub rate limit reached. Try again in a while.' :
      'The token is not allowed to read this repository.', 'auth');
  }
  if (res.status === 404) throw new SourceError(
    path === 'manifest.json' ? 'Repository or manifest not found. Check owner, repository, branch, and that the token covers this repo.'
      : 'That file is no longer on the shelf.', 'missing');
  throw new SourceError(`Unexpected response (${res.status}).`, 'other');
}

// ---------------------------------------------------------------- manifest

let docs = [];
let manifestFrom = null; // 'network' | 'cache'

function normalize(m) {
  const list = Array.isArray(m?.docs) ? m.docs : [];
  return list.filter((d) => d && d.id && d.path).map((d) => ({
    id: String(d.id), path: String(d.path), title: String(d.title || d.path.split('/').pop()),
    date: String(d.date || d.added || ''), added: String(d.added || d.date || ''),
    project: String(d.project || ''), tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
    pages: Number(d.pages) || null, size: Number(d.size) || null, sha256: String(d.sha256 || d.id),
    note: d.note ? String(d.note) : '',
  })).sort((a, b) => (b.added || b.date).localeCompare(a.added || a.date));
}

async function refreshManifest({ quiet = false } = {}) {
  const btn = $('#refresh');
  btn.classList.add('spin');
  try {
    const res = await fetchFromSource('manifest.json', { fresh: true });
    const m = await res.json();
    save(LS.manifest, m);
    docs = normalize(m);
    manifestFrom = 'network';
    setStatus('');
  } catch (e) {
    const cached = load(LS.manifest, null);
    if (cached) {
      docs = normalize(cached);
      manifestFrom = 'cache';
      setStatus(e.kind === 'offline' ? 'Offline. Showing the last list; saved documents still open.' : e.message,
        e.kind === 'offline' ? 'warn' : 'error');
    } else {
      docs = [];
      manifestFrom = null;
      if (!quiet || e.kind !== 'setup') setStatus(e.kind === 'setup' ? '' : e.message, 'error');
      lastError = e;
    }
  } finally {
    btn.classList.remove('spin');
  }
  await refreshCachedSet();
  renderLibrary();
}
let lastError = null;

function setStatus(text, cls = '') {
  const el = $('#status');
  el.textContent = text;
  el.className = 'status ' + cls;
  el.hidden = !text;
}

// ---------------------------------------------------------------- offline PDF cache

let cachedIds = new Set();
const cacheKey = (doc) => new URL(`./__pdf/${doc.sha256}.pdf`, location.href).href;

async function refreshCachedSet() {
  cachedIds = new Set();
  if (!('caches' in window)) return;
  try {
    const c = await caches.open(PDF_CACHE);
    const keys = new Set((await c.keys()).map((r) => r.url));
    for (const d of docs) if (keys.has(cacheKey(d))) cachedIds.add(d.id);
  } catch { /* private mode etc. */ }
}

// Read a response body, reporting progress; a connection dropped mid-body becomes a SourceError,
// not a generic error that the reader would show as "could not be read as a PDF".
async function readBody(res, expected, onProgress) {
  const total = Number(res.headers.get('content-length')) || expected || 0;
  try {
    if (!res.body || !onProgress) return await res.arrayBuffer();
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.byteLength;
      onProgress(got, total);
    }
    const out = new Uint8Array(got);
    let at = 0;
    for (const ch of chunks) { out.set(ch, at); at += ch.byteLength; }
    return out.buffer;
  } catch (e) {
    throw new SourceError(navigator.onLine
      ? 'The download was interrupted. Try again, ideally on Wi-Fi.'
      : 'You went offline during the download. Open it again once you are online.', 'network');
  }
}

async function getPdfBytes(doc, onProgress) {
  let c = null;
  if ('caches' in window) {
    try {
      c = await caches.open(PDF_CACHE);
      const hit = await c.match(cacheKey(doc));
      if (hit) return new Uint8Array(await hit.arrayBuffer());
    } catch { c = null; }
  }
  const res = await fetchFromSource(doc.path);
  const buf = await readBody(res, doc.size, onProgress);
  if (doc.size && buf.byteLength !== doc.size) {
    throw new SourceError('The download was incomplete. Try again, ideally on Wi-Fi.', 'network');
  }
  if (c) {
    try {
      await c.put(cacheKey(doc), new Response(buf.slice(0), { headers: { 'Content-Type': 'application/pdf' } }));
      cachedIds.add(doc.id);
    } catch { /* quota */ }
  }
  return new Uint8Array(buf);
}

async function pruneCache() {
  // Drop cached PDFs that are no longer in the manifest (only when we have a fresh manifest).
  if (manifestFrom !== 'network' || !('caches' in window)) return;
  try {
    const c = await caches.open(PDF_CACHE);
    const keep = new Set(docs.map(cacheKey));
    for (const r of await c.keys()) if (!keep.has(r.url)) await c.delete(r);
  } catch { }
}

// ---------------------------------------------------------------- library view

let filter = load(LS.filter, { project: '', tag: '' });

function fmtDate(s) {
  if (!s) return '';
  const d = new Date(s.length === 10 ? s + 'T12:00:00' : s);
  if (isNaN(d)) return s;
  const now = new Date();
  const days = Math.floor((now - d) / 864e5);
  if (days < 1 && now.getDate() === d.getDate()) return 'Today';
  if (days < 2) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
  return e;
}

function matches(d, q) {
  if (filter.project && d.project !== filter.project) return false;
  if (filter.tag && !d.tags.includes(filter.tag)) return false;
  if (!q) return true;
  const hay = `${d.title} ${d.project} ${d.tags.join(' ')} ${d.path} ${d.note} ${d.date}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w.replace(/^#/, '')));
}

function renderChips() {
  const nav = $('#chips');
  nav.replaceChildren();
  if (!docs.length) return;
  const count = (arr) => { const m = new Map(); for (const x of arr) if (x) m.set(x, (m.get(x) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map((x) => x[0]); };
  const projects = count(docs.map((d) => d.project));
  const tags = count(docs.flatMap((d) => d.tags));
  if (filter.project && !projects.includes(filter.project)) filter.project = '';
  if (filter.tag && !tags.includes(filter.tag)) filter.tag = '';
  const chip = (label, pressed, onclick, cls = '') => el('button', { class: 'chip ' + cls, 'aria-pressed': String(pressed), type: 'button', onclick }, label);
  nav.append(chip('All', !filter.project && !filter.tag, () => setFilter({ project: '', tag: '' })));
  for (const p of projects) nav.append(chip(p, filter.project === p, () => setFilter({ ...filter, project: filter.project === p ? '' : p })));
  for (const t of tags) nav.append(chip(t, filter.tag === t, () => setFilter({ ...filter, tag: filter.tag === t ? '' : t }), 'tag'));
}

function setFilter(f) { filter = f; save(LS.filter, f); renderLibrary(); }

function renderLibrary() {
  renderChips();
  const q = $('#q').value.trim();
  const list = $('#list');
  const empty = $('#empty');
  const pos = load(LS.pos, {});
  const seen = new Set(load(LS.seen, []));
  const shown = docs.filter((d) => matches(d, q));
  list.replaceChildren(...shown.map((d) => {
    const p = pos[d.id];
    const total = p?.pages || d.pages;
    const meta = [
      d.project && el('span', { class: 'proj' }, d.project),
      el('span', {}, fmtDate(d.date || d.added)),
      total && el('span', {}, p ? `p. ${p.page} of ${total}` : `${total} pp.`),
      !seen.has(d.id) && el('span', { class: 'badge new' }, 'New'),
      cachedIds.has(d.id) && el('span', { class: 'badge', title: 'Saved for offline reading' }, '● saved'),
    ];
    const item = el('button', { class: 'item', type: 'button', onclick: () => openDoc(d.id) },
      el('p', { class: 't' }, d.title),
      el('div', { class: 'm' }, meta),
      d.tags.length ? el('div', { class: 'tags' }, d.tags.map((t) => el('span', {}, t))) : null,
    );
    if (p && total) {
      const bar = el('div', { class: 'progress' });
      bar.style.width = `${Math.min(100, Math.round((p.page / total) * 100))}%`;
      item.append(bar);
    }
    return el('li', {}, item);
  }));

  empty.hidden = shown.length > 0;
  if (shown.length) return;
  empty.replaceChildren();
  if (!getSource()) {
    empty.append(el('h2', {}, 'Connect your shelf'),
      el('p', {}, 'Point this app at the private repository that holds your PDFs.'),
      el('button', { class: 'primary', type: 'button', onclick: openSettings }, 'Open settings'));
  } else if (!docs.length && lastError && manifestFrom === null) {
    empty.append(el('h2', {}, 'Could not load the shelf'), el('p', {}, lastError.message),
      el('button', { class: 'primary', type: 'button', onclick: () => refreshManifest() }, 'Try again'), ' ',
      el('button', { class: 'ghost', type: 'button', onclick: openSettings }, 'Settings'));
  } else if (!docs.length) {
    empty.append(el('h2', {}, 'Nothing on the shelf yet'),
      el('p', {}, 'After Claude makes a PDF on your computer, say “send it to the cloud”. It will show up here.'));
  } else {
    empty.append(el('h2', {}, 'No matches'), el('p', {}, 'Try fewer words, or clear the filter.'),
      el('button', { class: 'ghost', type: 'button', onclick: () => { $('#q').value = ''; setFilter({ project: '', tag: '' }); } }, 'Clear search'));
  }
}

// ---------------------------------------------------------------- reader

const ZOOMS = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const reader = { doc: null, pdf: null, task: null, crop: null, trim: true, pages: [], zoom: 1, page: 1, loadToken: 0, observer: null, sizes: [] };

async function openDoc(id, { push = true } = {}) {
  const doc = docs.find((d) => d.id === id);
  if (!doc) { showLibrary(false); return; }
  if (push) history.pushState({ doc: id }, '', `#doc/${encodeURIComponent(id)}`);
  const seen = new Set(load(LS.seen, [])); seen.add(id); save(LS.seen, [...seen]);
  $('#library').hidden = true;
  $('#reader').hidden = false;
  $('#r-title').textContent = doc.title;
  document.title = doc.title + ' · Shelf';
  $('#r-page').textContent = '…';
  const pagesEl = $('#pages');
  pagesEl.replaceChildren();
  closePdf();
  const token = ++reader.loadToken;
  reader.doc = doc;
  reader.zoom = load(LS.zoom, {})[id] || 1;
  reader.trim = load(LS.trim, {})[id] !== false;
  reader.crop = null;
  $('#trim').setAttribute('aria-pressed', String(reader.trim));
  msg('Opening…');
  try {
    const mb = (n) => (n / 1048576).toFixed(1);
    const data = await getPdfBytes(doc, (got, total) => {
      if (token !== reader.loadToken || total < 1048576) return;
      msg(`Downloading… ${mb(got)} of ${mb(total)} MB`);
    });
    if (token !== reader.loadToken) return;
    const task = pdfjsLib.getDocument({
      data, isEvalSupported: false, enableXfa: false,
      standardFontDataUrl: new URL('./vendor/pdfjs/standard_fonts/', import.meta.url).href,
    });
    const pdf = await task.promise;
    if (token !== reader.loadToken) { task.destroy(); return; }
    reader.task = task;
    reader.pdf = pdf;
    reader.sizes = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const pg = await pdf.getPage(i);
      const vp = pg.getViewport({ scale: 1 });
      reader.sizes.push({ w: vp.width, h: vp.height });
    }
    if (reader.trim) reader.crop = await computeCrop(pdf, token);
    if (token !== reader.loadToken) return;
    msg('');
    buildPages();
    const saved = load(LS.pos, {})[id];
    scrollToPage(saved?.page || 1, saved?.frac || 0);
    updatePage();
  } catch (e) {
    if (token !== reader.loadToken) return;
    console.error(e);
    const text = e instanceof SourceError
      ? (e.kind === 'offline' ? 'This document was not saved on the phone yet, and you are offline. Open it once while online to keep it.' : e.message)
      : (e?.name === 'PasswordException' ? 'This PDF is password protected.' : 'This file could not be read as a PDF.');
    msg(text, true);
  }
}

function msg(text, error = false) {
  const m = $('#r-msg');
  m.textContent = text;
  m.className = 'r-msg' + (error ? ' error' : '');
  m.hidden = !text;
}

function closePdf() {
  reader.observer?.disconnect();
  for (const p of reader.pages) p.task?.cancel?.();
  reader.pages = [];
  if (reader.task) { reader.task.destroy(); reader.task = null; }
  reader.pdf = null;
}

function fitWidth() {
  const w = $('#pages').clientWidth;
  return Math.max(200, w - (w > 700 ? 48 : 12));
}

function buildPages() {
  const pagesEl = $('#pages');
  const width = fitWidth() * reader.zoom;
  reader.observer?.disconnect();
  reader.observer = new IntersectionObserver(onIntersect, { root: pagesEl, rootMargin: '150% 0px' });
  reader.pages = reader.sizes.map((s, i) => {
    const div = el('div', { class: 'page', 'data-n': String(i + 1) });
    div.style.width = `${width}px`;
    const c = reader.crop || FULL;
    div.style.height = `${(width * s.h * (c.y1 - c.y0)) / (s.w * (c.x1 - c.x0))}px`;
    div.append(el('span', { class: 'pn' }, String(i + 1)));
    pagesEl.append(div);
    const rec = { n: i + 1, div, canvas: null, renderedWidth: 0, task: null, visible: false };
    reader.observer.observe(div);
    return rec;
  });
  pagesEl.style.overflowX = reader.zoom > 1 ? 'auto' : 'hidden';
}

function onIntersect(entries) {
  for (const en of entries) {
    const rec = reader.pages[Number(en.target.dataset.n) - 1];
    if (!rec) continue;
    rec.visible = en.isIntersecting;
    if (en.isIntersecting) renderPage(rec);
    else releasePage(rec);
  }
}

async function renderPage(rec) {
  const width = parseFloat(rec.div.style.width);
  if (rec.canvas && rec.renderedWidth === width) return;
  if (rec.task) { rec.task.cancel(); rec.task = null; }
  const pdf = reader.pdf;
  if (!pdf) return;
  const page = await pdf.getPage(rec.n);
  if (pdf !== reader.pdf || !rec.visible) return;
  const base = page.getViewport({ scale: 1 });
  const c = reader.crop || FULL;
  const cw = base.width * (c.x1 - c.x0), ch = base.height * (c.y1 - c.y0);
  // Cap the backing store: iOS kills tabs that hold too much canvas memory.
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let scale = (width / cw) * dpr;
  const maxPixels = 16e6;
  if (cw * ch * scale * scale > maxPixels) scale = Math.sqrt(maxPixels / (cw * ch));
  const vp = page.getViewport({ scale, offsetX: -c.x0 * base.width * scale, offsetY: -c.y0 * base.height * scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(cw * scale);
  canvas.height = Math.floor(ch * scale);
  const task = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp });
  rec.task = task;
  try {
    await task.promise;
  } catch (e) {
    if (e?.name !== 'RenderingCancelledException') console.error(e);
    return;
  } finally {
    if (rec.task === task) rec.task = null;
  }
  if (pdf !== reader.pdf || !rec.visible) { canvas.width = canvas.height = 0; return; }
  if (rec.canvas) { rec.canvas.width = rec.canvas.height = 0; rec.canvas.remove(); }
  rec.canvas = canvas;
  rec.renderedWidth = width;
  rec.div.prepend(canvas);
}

// ---- margin trimming: LaTeX pages have wide margins that waste a phone screen. Render sampled pages small,
// find the main block of ink (ignoring isolated marks such as an arXiv side stamp), and crop every page to
// the union of those blocks plus a little padding. Toggle with the scissors button.
const FULL = { x0: 0, y0: 0, x1: 1, y1: 1 };

function mainRun(profile, maxGap) {
  const runs = [];
  let cur = null;
  for (let i = 0; i < profile.length; i++) {
    if (!profile[i]) continue;
    if (cur && i - cur.end <= maxGap) { cur.end = i; cur.ink += profile[i]; }
    else { cur = { start: i, end: i, ink: profile[i] }; runs.push(cur); }
  }
  if (!runs.length) return null;
  return runs.reduce((a, b) => (b.ink > a.ink ? b : a));
}

async function inkBox(pdf, n) {
  const page = await pdf.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const scale = 200 / base.width;
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
  const { data, width: W, height: H } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const cols = new Uint32Array(W), rows = new Uint32Array(H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const k = (y * W + x) * 4;
      if (data[k + 3] > 0 && data[k] + data[k + 1] + data[k + 2] < 660) { cols[x]++; rows[y]++; }
    }
  }
  canvas.width = canvas.height = 0;
  const cx = mainRun(cols, Math.round(W * 0.06));
  const cy = mainRun(rows, Math.round(H * 0.2));
  if (!cx || !cy) return null;
  return { x0: cx.start / W, x1: (cx.end + 1) / W, y0: cy.start / H, y1: (cy.end + 1) / H };
}

async function computeCrop(pdf, token) {
  const n = pdf.numPages;
  const want = Math.min(n, 24);
  const sample = [...new Set(Array.from({ length: want }, (_, i) => 1 + Math.round((i * (n - 1)) / Math.max(1, want - 1))))];
  let box = null;
  for (const p of sample) {
    if (token !== reader.loadToken) return null;
    try {
      const b = await inkBox(pdf, p);
      if (!b) continue;
      box = box ? { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) } : b;
    } catch { /* ignore a page that fails */ }
  }
  if (!box) return null;
  const pad = 0.025;
  const c = { x0: Math.max(0, box.x0 - pad), y0: Math.max(0, box.y0 - pad), x1: Math.min(1, box.x1 + pad), y1: Math.min(1, box.y1 + pad) };
  if (c.x1 - c.x0 > 0.93 && c.y1 - c.y0 > 0.93) return null; // nothing worth trimming
  return c;
}

async function toggleTrim() {
  if (!reader.pdf) return;
  reader.trim = !reader.trim;
  const t = load(LS.trim, {}); if (reader.trim) delete t[reader.doc.id]; else t[reader.doc.id] = false; save(LS.trim, t);
  $('#trim').setAttribute('aria-pressed', String(reader.trim));
  const { page } = currentPosition();
  reader.crop = reader.trim ? await computeCrop(reader.pdf, reader.loadToken) : null;
  for (const rec of reader.pages) releasePage(rec);
  $('#pages').replaceChildren();
  buildPages();
  scrollToPage(page);
}

function releasePage(rec) {
  if (rec.task) { rec.task.cancel(); rec.task = null; }
  if (rec.canvas) { rec.canvas.width = rec.canvas.height = 0; rec.canvas.remove(); rec.canvas = null; rec.renderedWidth = 0; }
}

function currentPosition() {
  const pagesEl = $('#pages');
  const mid = pagesEl.scrollTop + pagesEl.clientHeight * 0.3;
  for (const rec of reader.pages) {
    const top = rec.div.offsetTop, h = rec.div.offsetHeight;
    if (mid < top + h + 8) return { page: rec.n, frac: Math.max(0, Math.min(1, (pagesEl.scrollTop - top) / h)) };
  }
  return { page: reader.pages.length || 1, frac: 0 };
}

function scrollToPage(n, frac = 0) {
  const rec = reader.pages[Math.max(1, Math.min(n, reader.pages.length)) - 1];
  if (!rec) return;
  const pagesEl = $('#pages');
  pagesEl.scrollTop = rec.div.offsetTop + frac * rec.div.offsetHeight - (frac ? 0 : 8);
}

let saveTimer = 0;
function updatePage() {
  if (!reader.doc || !reader.pages.length) return;
  const { page, frac } = currentPosition();
  reader.page = page;
  $('#r-page').textContent = `${page} / ${reader.pages.length}`;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!reader.doc) return;
    const pos = load(LS.pos, {});
    pos[reader.doc.id] = { page, frac: Math.round(frac * 1000) / 1000, pages: reader.pages.length, at: new Date().toISOString() };
    save(LS.pos, pos);
  }, 250);
}

function setZoom(z) {
  if (!reader.pdf) return;
  const { page, frac } = currentPosition();
  reader.zoom = z;
  const zs = load(LS.zoom, {}); if (z === 1) delete zs[reader.doc.id]; else zs[reader.doc.id] = z; save(LS.zoom, zs);
  for (const rec of reader.pages) releasePage(rec);
  $('#pages').replaceChildren();
  buildPages();
  scrollToPage(page, frac);
}

async function shareDoc() {
  const doc = reader.doc;
  if (!doc) return;
  try {
    const bytes = await getPdfBytes(doc);
    const name = (doc.title.replace(/[^\w.\- ]+/g, '').trim() || 'document').slice(0, 80) + '.pdf';
    const file = new File([bytes], name, { type: 'application/pdf' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: doc.title });
    } else {
      const url = URL.createObjectURL(file);
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  } catch (e) {
    if (e?.name !== 'AbortError') msgFlash('Could not share this file.');
  }
}

function msgFlash(text) { msg(text, true); setTimeout(() => msg(''), 2500); }

function showLibrary(push = true) {
  if (push && location.hash) history.pushState({}, '', location.pathname + location.search);
  closePdf();
  reader.doc = null;
  $('#reader').hidden = true;
  $('#library').hidden = false;
  document.title = 'Shelf';
  refreshCachedSet().then(renderLibrary);
}

// ---------------------------------------------------------------- settings

function openSettings() {
  const src = getSource() || { kind: 'github', owner: '', repo: 'pdf-shelf-store', branch: 'main', token: '' };
  $('#s-kind').value = src.kind;
  $('#s-owner').value = src.owner || '';
  $('#s-repo').value = src.repo || '';
  $('#s-branch').value = src.branch || 'main';
  $('#s-token').value = src.token || '';
  $('#s-base').value = src.base || '';
  $('#s-msg').textContent = '';
  $('#s-msg').className = 'hint';
  syncKind();
  $('#settings').showModal();
}

function syncKind() {
  const k = $('#s-kind').value;
  for (const d of document.querySelectorAll('[data-kind]')) d.hidden = d.dataset.kind !== k;
}

async function saveSettings(ev) {
  ev.preventDefault();
  const kind = $('#s-kind').value;
  const next = kind === 'github'
    ? { kind, owner: $('#s-owner').value.trim(), repo: $('#s-repo').value.trim(), branch: $('#s-branch').value.trim() || 'main', token: $('#s-token').value.trim() }
    : { kind, base: $('#s-base').value.trim() || './' };
  const m = $('#s-msg');
  if (kind === 'github' && (!next.owner || !next.repo || !next.token)) { m.textContent = 'Owner, repository and token are all needed.'; m.className = 'hint error'; return; }
  const prev = getSource();
  save(LS.source, next);
  m.textContent = 'Checking…'; m.className = 'hint';
  try {
    const res = await fetchFromSource('manifest.json', { fresh: true });
    const man = await res.json();
    m.textContent = `Connected: ${normalize(man).length} documents.`; m.className = 'hint ok';
    if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) localStorage.removeItem(LS.manifest);
    setTimeout(() => { $('#settings').close(); refreshManifest(); }, 500);
  } catch (e) {
    if (prev) save(LS.source, prev); else localStorage.removeItem(LS.source);
    m.textContent = e.message; m.className = 'hint error';
  }
}

async function forgetDevice() {
  if (!confirm('Remove the token, the document list, reading positions and saved PDFs from this device?')) return;
  for (const k of Object.values(LS)) localStorage.removeItem(k);
  if ('caches' in window) await caches.delete(PDF_CACHE);
  docs = []; cachedIds = new Set(); lastError = null; manifestFrom = null;
  $('#settings').close();
  setStatus('');
  renderLibrary();
}

// ---------------------------------------------------------------- wiring

function route() {
  const m = location.hash.match(/^#doc\/(.+)$/);
  if (m) openDoc(decodeURIComponent(m[1]), { push: false });
  else if (!$('#reader').hidden) showLibrary(false);
}

function init() {
  $('#q').addEventListener('input', renderLibrary);
  $('#refresh').addEventListener('click', () => refreshManifest().then(pruneCache));
  $('#open-settings').addEventListener('click', openSettings);
  $('#s-kind').addEventListener('change', syncKind);
  $('#settings-form').addEventListener('submit', saveSettings);
  $('#s-cancel').addEventListener('click', () => $('#settings').close());
  $('#s-forget').addEventListener('click', forgetDevice);
  $('#back').addEventListener('click', () => (history.state?.doc ? history.back() : showLibrary()));
  $('#zoom-in').addEventListener('click', () => setZoom(ZOOMS.find((z) => z > reader.zoom) ?? reader.zoom));
  $('#zoom-out').addEventListener('click', () => setZoom([...ZOOMS].reverse().find((z) => z < reader.zoom) ?? reader.zoom));
  $('#zoom-fit').addEventListener('click', () => setZoom(1));
  $('#share').addEventListener('click', shareDoc);
  $('#trim').addEventListener('click', toggleTrim);
  $('#r-page').addEventListener('click', () => {
    if (!reader.pages.length) return;
    const v = prompt(`Go to page (1–${reader.pages.length})`, String(reader.page));
    const n = parseInt(v, 10);
    if (n) scrollToPage(n);
  });
  const night = load(LS.night, false);
  $('#reader').classList.toggle('night', night);
  $('#night').setAttribute('aria-pressed', String(night));
  $('#night').addEventListener('click', () => {
    const on = !$('#reader').classList.contains('night');
    $('#reader').classList.toggle('night', on);
    $('#night').setAttribute('aria-pressed', String(on));
    save(LS.night, on);
  });
  let raf = 0;
  $('#pages').addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(updatePage); }, { passive: true });
  let lastW = 0;
  window.addEventListener('resize', () => {
    const w = $('#pages').clientWidth;
    if (reader.pdf && Math.abs(w - lastW) > 20) { lastW = w; setZoom(reader.zoom); }
  });
  window.addEventListener('popstate', route);
  window.addEventListener('online', () => refreshManifest());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') updatePage();
    else if (!reader.doc) refreshManifest({ quiet: true });
  });

  // Show the cached list instantly, then refresh from the network.
  const cached = load(LS.manifest, null);
  if (cached) { docs = normalize(cached); manifestFrom = 'cache'; }
  refreshCachedSet().then(renderLibrary);
  refreshManifest({ quiet: true }).then(() => { pruneCache(); route(); });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();
