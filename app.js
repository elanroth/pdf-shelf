// Shelf: a phone reader for the documents Claude Code sends from the computer (PDFs, and LaTeX / Lean sent as
// bundles that the phone typesets). Home: one bubble per section plus Random; a section is a grid of cards; every
// document opens on its title page. Where documents come from and how they are kept on the phone: store.js.
// Cover art: covers.js. Contract between the pieces: DESIGN.md. No build step; pdf.js is vendored, and the TeX / Lean
// renderers load only when such a document is first opened.

import * as pdfjsLib from './vendor/pdfjs/pdf.min.mjs';
import {
  LS, load, save, SourceError, getSource, fetchManifest, cachedManifest, normalizeManifest, getDocBytes,
  cachedIdSet, pruneCache, prefetchAll, clearDevice, errorText,
} from './store.js';
import { coverNode, defaultCover } from './covers.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
// UI state this file keeps on top of store.js's keys (cleared by "Forget this device" too)
const UI = { last: 'shelf.last', bag: 'shelf.randomSeen', projects: 'shelf.projectFilter' };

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
const icon = (name) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'ic'); s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
};

// ---------------------------------------------------------------- manifest model

let M = { sections: [], groups: [], docs: [] };
let byId = new Map(), groupById = new Map();
let manifestFrom = null; // 'network' | 'cache' | null
let manifestKey = '';
let lastError = null;
let cachedIds = new Set();

function setManifest(raw, from) {
  M = normalizeManifest(raw);
  byId = new Map(M.docs.map((d) => [d.id, d]));
  groupById = new Map(M.groups.map((g) => [g.id, g]));
  manifestFrom = from;
  const key = JSON.stringify(raw);
  const changed = key !== manifestKey;
  manifestKey = key;
  return changed;
}

// A doc with `listed: false` in the manifest appears in no list (section, recent, search): only its section's Random opens it.
const live = () => M.docs.filter((d) => !d.archived && d.listed);
const sectionDocs = (id) => M.docs.filter((d) => d.section === id && !d.archived && d.listed);

// Cards in recency order: the docs of a group collapse into one card at the position of its newest part.
function entries(docs) {
  const out = [], groups = new Map();
  for (const d of docs) {
    const g = d.group && groupById.get(d.group);
    if (!g) { out.push({ doc: d }); continue; }
    let e = groups.get(g.id);
    if (!e) { e = { group: g, parts: [] }; groups.set(g.id, e); out.push(e); }
    e.parts.push(d);
  }
  return out.map((e) => (e.group && e.parts.length === 1 ? { doc: e.parts[0] } : e));
}

function groupParts(gid) { return live().filter((d) => d.group === gid); }

// ---------------------------------------------------------------- formatting

function parseDate(s) {
  if (!s) return null;
  const d = new Date(s.length === 10 ? s + 'T12:00:00' : s);
  return isNaN(d) ? null : d;
}
function fmtDate(s) {
  const d = parseDate(s);
  if (!d) return s || '';
  const now = new Date();
  const days = Math.floor((now - d) / 864e5);
  if (days < 1 && now.getDate() === d.getDate()) return 'Today';
  if (days < 2 && days >= 0) return 'Yesterday';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
function fmtLongDate(s) {
  const d = parseDate(s);
  return d ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : (s || '');
}
const KIND_LABEL = { tex: 'TeX', lean: 'Lean' };
const kindOrPages = (d) => KIND_LABEL[d.kind] || (d.pages ? `${d.pages} pp` : 'PDF');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// Reading progress in percent (null: never read past the title page).
function progressOf(d, pos = load(LS.pos, {})) {
  const p = pos[d.id];
  if (!p) return null;
  if (d.kind !== 'pdf') return typeof p.pct === 'number' && p.tex ? p.pct : null;
  const total = p.pages || d.pages;
  return p.page >= 1 && total ? Math.min(100, Math.round(((p.page - 1 + (p.frac || 0)) / total) * 100) || 1) : null;
}

// ---------------------------------------------------------------- status line (home and section pages)

let statusText = '', statusCls = '';
function setStatus(text, cls = '') {
  statusText = text; statusCls = cls;
  for (const slot of $$('.status-slot')) {
    slot.replaceChildren(text ? el('p', { class: 'status ' + cls, role: 'status' }, text) : '');
  }
}

// ---------------------------------------------------------------- cards

// Cover art keeps to y = 20..250 of its 300 x 400 box (DESIGN.md / covers.js): a card sets the title over the free
// lower part; the title page and the group list show only the art band (crop).
function coverFor(cover, seedDoc, { crop = false } = {}) { // crop: false | true (the art band) | 'tight'
  let node;
  try { node = coverNode(cover || defaultCover(seedDoc)); } catch (e) { console.warn('cover', e); node = null; }
  if (!node) return el('span');
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('focusable', 'false');
  node.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  if (crop) node.setAttribute('viewBox', crop === 'tight' ? '20 20 260 217' : '0 12 300 250'); // tight: the art only, for thumbnails
  return node;
}

const titleSize = (t) => (t.length <= 26 ? 'lg' : t.length <= 58 ? 'md' : 'sm');

function statusBits(d, pos, seen) {
  const pct = progressOf(d, pos);
  const bits = [];
  if (pct != null) bits.push(el('span', { class: 'st-pct' }, `${pct}%`));
  else if (!seen.has(d.id)) bits.push(el('span', { class: 'st-new' }, 'New'));
  return { bits, pct };
}

function savedDot(on) {
  return el('span', { class: 'saved-dot', 'data-saved': on ? '1' : '0', title: 'Saved on this phone', 'aria-label': on ? 'saved on this phone' : null, role: on ? 'img' : null });
}

function docCard(d, { archive = false, pos, seen } = {}) {
  const { bits, pct } = statusBits(d, pos, seen);
  const btn = el('button', { class: 'card', type: 'button', 'data-id': d.id, onclick: () => navDoc(d.id) },
    el('span', { class: 'face' },
      el('span', { class: 'face-art' }, coverFor(d.cover, d)),
      el('span', { class: `face-title ${titleSize(d.title)}`, 'data-full': d.title }, d.title),
    ),
    el('span', { class: 'stats' },
      el('span', { class: 'st-top' },
        el('span', { class: 'st-proj' }, archive ? el('span', { class: 'st-archive' }, 'Archive') : null, d.project || sectionTitle(d.section)),
        el('span', { class: 'st-end' }, bits, savedDot(cachedIds.has(d.id)))),
      el('span', { class: 'st-row' },
        el('span', { class: 'st-kind' }, kindOrPages(d)), el('span', { class: 'st-sep', 'aria-hidden': 'true' }, '·'),
        el('span', { class: 'st-date' }, fmtDate(d.date || d.added))),
    ),
  );
  if (pct != null) { const bar = el('span', { class: 'progress', 'aria-hidden': 'true' }); bar.style.width = `${Math.max(3, pct)}%`; btn.append(bar); }
  return el('li', {}, btn);
}

function groupCard(g, parts, { pos, seen } = {}) {
  const newest = parts[0];
  const anyNew = parts.some((d) => !seen.has(d.id) && progressOf(d, pos) == null);
  const allSaved = parts.every((d) => cachedIds.has(d.id));
  const btn = el('button', { class: 'card', type: 'button', 'data-group': g.id, 'aria-haspopup': 'dialog', onclick: () => openGroup(g.id) },
    el('span', { class: 'face' },
      el('span', { class: 'face-art' }, coverFor(g.cover || newest.cover, { ...newest, id: g.id, title: g.title })),
      el('span', { class: `face-title ${titleSize(g.title)}`, 'data-full': g.title }, g.title),
    ),
    el('span', { class: 'stats' },
      el('span', { class: 'st-top' },
        el('span', { class: 'st-proj' }, newest.project || sectionTitle(newest.section)),
        el('span', { class: 'st-end' }, anyNew ? el('span', { class: 'st-new' }, 'New') : null, savedDot(allSaved))),
      el('span', { class: 'st-row' },
        el('span', { class: 'st-kind' }, `${parts.length} parts`), el('span', { class: 'st-sep', 'aria-hidden': 'true' }, '·'),
        el('span', { class: 'st-date' }, fmtDate(newest.date || newest.added))),
    ),
  );
  return el('li', { class: 'stack' }, btn);
}

function cardsFor(list, opts = {}) {
  const pos = load(LS.pos, {}), seen = new Set(load(LS.seen, []));
  return list.map((e) => (e.group ? groupCard(e.group, e.parts, { pos, seen }) : docCard(e.doc, { ...opts, pos, seen })));
}

// Titles are clamped at four lines, and only ever cut between words.
function fitTitles(root = document) {
  for (const t of root.querySelectorAll('.face-title')) {
    const full = t.dataset.full;
    t.textContent = full;
    if (t.scrollHeight <= t.clientHeight + 4) continue;
    const words = full.split(/\s+/);
    let lo = 1, hi = words.length - 1, best = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      t.textContent = words.slice(0, mid).join(' ') + '…';
      if (t.scrollHeight <= t.clientHeight + 4) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    t.textContent = words.slice(0, best).join(' ').replace(/[,:;.\s–—-]+$/, '') + '…';
  }
}

function updateSavedDots() {
  for (const b of $$('.card[data-id]')) b.querySelector('.saved-dot')?.replaceWith(savedDot(cachedIds.has(b.dataset.id)));
  for (const b of $$('.card[data-group]')) b.querySelector('.saved-dot')?.replaceWith(savedDot(groupParts(b.dataset.group).every((d) => cachedIds.has(d.id))));
  for (const b of $$('.g-part[data-id]')) b.querySelector('.saved-dot')?.replaceWith(savedDot(cachedIds.has(b.dataset.id)));
}

const sectionTitle = (id) => M.sections.find((s) => s.id === id)?.title || id;

// ---------------------------------------------------------------- views

const VIEWS = ['home', 'section', 'reader'];
function showView(name) {
  for (const v of VIEWS) $('#' + v).hidden = v !== name;
  document.documentElement.dataset.view = name;
}

// ---- home

let popNext = true; // the bubbles pop in when home is shown, not when its counts are refreshed

function renderHome() {
  const q = $('#q').value.trim();
  const empty = $('#empty');
  const bubbles = $('#bubbles');
  const searching = !!q;
  $('#results').hidden = !searching;
  let emptyState = null;
  if (!getSource()) emptyState = 'setup';
  else if (!M.docs.length && lastError && !manifestFrom) emptyState = 'error';
  else if (!M.docs.length && manifestFrom) emptyState = 'none';
  else if (!M.docs.length) emptyState = 'loading';
  bubbles.hidden = searching || !!emptyState || !M.docs.length;
  $('#continue-slot').hidden = searching || !!emptyState;
  $('#recent').hidden = bubbles.hidden;
  empty.hidden = !emptyState || searching;
  if (emptyState) renderEmpty(emptyState);

  if (!bubbles.hidden) {
    const items = M.sections.map((s) => {
      const n = entries(sectionDocs(s.id)).length;
      return { key: s.id, name: s.title, count: n, label: `${s.title}, ${plural(n, 'document')}`, go: () => nav(`#s/${encodeURIComponent(s.id)}`) };
    });
    const pool = randomPool();
    items.push({ key: '__random', name: 'Random', count: null, label: 'Random: open a random document', go: () => openRandom(), random: true, disabled: !pool.length });
    const existing = new Map([...bubbles.children].map((b) => [b.dataset.key, b]));
    const nodes = items.map((it, i) => {
      let b = existing.get(it.key);
      if (!b) {
        b = el('button', { class: 'bubble' + (it.random ? ' random' : ''), type: 'button', 'data-key': it.key, 'data-sec': it.random ? null : secKind(it.key), onclick: () => it.go() },
          it.random ? icon('shuffle') : secGlyph(it.key),
          el('span', { class: 'b-name' }, ''), el('span', { class: 'b-count' }, ''));
      }
      b.setAttribute('aria-label', it.label);
      b.disabled = !!it.disabled;
      b.querySelector('.b-name').textContent = it.name;
      b.querySelector('.b-count').textContent = it.random ? 'pick one' : String(it.count);
      b.style.animationDelay = `${i * 70}ms`;
      return b;
    });
    bubbles.replaceChildren(...nodes);
    bubbles.dataset.n = String(nodes.length);
    if (popNext) {
      bubbles.classList.remove('pop');
      void bubbles.offsetWidth; // restart the animation
      bubbles.classList.add('pop');
      popNext = false;
    }
  }
  const recent = $('#recent').hidden ? [] : renderRecent();
  renderContinue(recent);
  if (searching) renderResults(q);
}

// ---- home: the three most recently sent documents, across all sections (Elan opens the app to find what was just
// sent, without knowing which section it went to). Each row: cover thumbnail, title, section chip, how long ago, and
// how far he has read it ("New" if never opened).

// Each section has a small mark, shared by its bubble and its chip in the recent rows, so the eye links the two.
const SEC_KINDS = new Set(['acm', 'lean', 'others']);
const secKind = (sid) => (SEC_KINDS.has(sid) ? sid : 'other');
function secGlyph(sid) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('class', 'sec-glyph'); s.setAttribute('viewBox', '0 0 12 12');
  s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
  const add = (tag, a) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) n.setAttribute(k, v); s.append(n); };
  const k = secKind(sid);
  if (k === 'acm') { for (const y of [2, 6, 10]) add('circle', { cx: 6, cy: y, r: 1.6, fill: 'currentColor' }); } // a tower of dots
  else if (k === 'lean') { add('path', { d: 'M3 1.5v9M3 6h7', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' }); } // ⊢
  else if (k === 'others') { add('path', { d: 'M6 1.5 10.5 6 6 10.5 1.5 6Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }); }
  else add('circle', { cx: 6, cy: 6, r: 3.2, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 });
  return s;
}

const addedAt = (d) => { const t = Date.parse(d.added || d.date || ''); return isNaN(t) ? 0 : t; };
function recentDocs(n = 3) {
  return live().map((d, i) => ({ d, t: addedAt(d), i })).sort((a, b) => b.t - a.t || a.i - b.i).slice(0, n).map((x) => x.d);
}

function fmtAgo(t, now = Date.now()) {
  if (!t) return '';
  const min = Math.max(0, Math.round((now - t) / 6e4));
  if (min < 2) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return h === 1 ? 'an hour ago' : `${h} hours ago`;
  const days = Math.floor((now - t) / 864e5);
  if (days < 2) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
}

// How far into a document: "p. 4 of 12" for PDFs, "40%" for TeX / Lean; null if never read past the title page.
function readingOf(d, pos) {
  const pct = progressOf(d, pos);
  if (pct == null) return null;
  const p = pos[d.id];
  if (d.kind === 'pdf') { const n = p.pages || d.pages; return { pct, text: n ? `p. ${p.page} of ${n}` : `p. ${p.page}` }; }
  return { pct, text: `${pct}%` };
}

function renderRecent() {
  const list = $('#recent-list');
  const docs = recentDocs(3);
  $('#recent').hidden = !docs.length;
  const pos = load(LS.pos, {}), seen = new Set(load(LS.seen, []));
  const now = Date.now();
  list.replaceChildren(...docs.map((d) => {
    const r = readingOf(d, pos);
    const fresh = !r && !seen.has(d.id);
    const sec = sectionTitle(d.section);
    const ago = fmtAgo(addedAt(d), now);
    const btn = el('button', { class: 'rs-row', type: 'button', 'data-id': d.id, onclick: () => navDoc(d.id),
      'aria-label': [d.title, `in ${sec}`, ago && `sent ${ago}`, r ? `read to ${r.text}` : fresh ? 'new' : null].filter(Boolean).join(', ') },
      el('span', { class: 'rs-art' }, coverFor(d.cover, d, { crop: 'tight' })),
      el('span', { class: 'rs-text' },
        el('span', { class: 'rs-title' }, d.title),
        el('span', { class: 'rs-meta' },
          el('span', { class: 'rs-sec', 'data-sec': secKind(d.section) }, secGlyph(d.section), el('span', {}, sec)),
          ago ? el('span', { class: 'rs-ago' }, ago) : null,
          r ? el('span', { class: 'rs-read' }, r.text) : fresh ? el('span', { class: 'rs-new' }, 'New') : null)),
    );
    if (r) { const bar = el('span', { class: 'rs-bar', 'aria-hidden': 'true' }, el('i')); bar.firstChild.style.width = `${Math.max(4, r.pct)}%`; btn.append(bar); }
    return el('li', {}, btn);
  }));
  return docs;
}

function renderEmpty(kind) {
  const empty = $('#empty');
  empty.replaceChildren();
  if (kind === 'setup') {
    empty.append(el('h2', {}, 'Connect your shelf'),
      el('p', {}, 'Point this app at the private repository that holds your documents.'),
      el('button', { class: 'btn solid', type: 'button', onclick: openSettings }, 'Open settings'));
  } else if (kind === 'error') {
    empty.append(el('h2', {}, 'Could not load the shelf'), el('p', {}, lastError?.message || ''),
      el('div', { class: 'empty-actions' },
        el('button', { class: 'btn solid', type: 'button', onclick: () => refreshManifest() }, 'Try again'),
        el('button', { class: 'btn ghost', type: 'button', onclick: openSettings }, 'Settings')));
  } else if (kind === 'loading') {
    empty.append(el('p', { class: 'loading-line' }, 'Loading the shelf\u2026'));
  } else {
    empty.append(el('h2', {}, 'Nothing on the shelf yet'),
      el('p', {}, 'After Claude makes a document on your computer, say “send it to the cloud”. It will show up here.'));
  }
}

function inMiddle(d) {
  const p = load(LS.pos, {})[d.id];
  if (!p) return false;
  if (d.kind === 'pdf') { const n = p.pages || d.pages; return p.page >= 1 && !(n && p.page >= n && (p.frac || 0) > 0.6); }
  return !!p.tex && typeof p.pct === 'number' && p.pct < 98;
}

// The document he was last reading, when it is not already one of the recent rows (which show its progress).
function renderContinue(recent = []) {
  const slot = $('#continue-slot');
  const d = byId.get(load(UI.last, ''));
  if (!d || !inMiddle(d) || recent.includes(d)) { slot.replaceChildren(); return; }
  const pct = progressOf(d);
  slot.replaceChildren(el('button', { class: 'continue', type: 'button', onclick: () => navDoc(d.id) },
    el('span', { class: 'c-label' }, 'Continue'),
    el('span', { class: 'c-title' }, d.title),
    pct != null ? el('span', { class: 'c-pct' }, `${pct}%`) : null,
    icon('chev')));
}

function matches(d, words) {
  const g = d.group && groupById.get(d.group);
  const hay = `${d.title} ${d.project} ${d.tags.join(' ')} ${d.note} ${d.summary} ${d.part} ${g ? g.title : ''} ${sectionTitle(d.section)} ${KIND_LABEL[d.kind] || 'pdf'} ${d.date}`.toLowerCase();
  return words.every((w) => hay.includes(w.replace(/^#/, '')));
}

function renderResults(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = M.docs.filter((d) => d.listed && matches(d, words));
  hits.sort((a, b) => Number(a.archived) - Number(b.archived)); // stable: recency kept within each half
  $('#results-count').textContent = hits.length ? plural(hits.length, 'match', 'matches') : 'No matches';
  const grid = $('#results-grid');
  const pos = load(LS.pos, {}), seen = new Set(load(LS.seen, []));
  grid.replaceChildren(...hits.map((d) => docCard(d, { archive: d.archived, pos, seen })));
  requestAnimationFrame(() => fitTitles(grid));
}

// ---- section

function projectFilter(sid) { return load(UI.projects, {})[sid] || ''; }
function setProjectFilter(sid, p) {
  const f = load(UI.projects, {});
  if (p) f[sid] = p; else delete f[sid];
  save(UI.projects, f);
  renderSection(sid);
}

function renderSection(sid) {
  const s = M.sections.find((x) => x.id === sid);
  if (!s) return false;
  const docs = sectionDocs(sid);
  $('#s-title').textContent = s.title;
  document.title = `${s.title} · Shelf`;
  // projects, ordered by each project's newest document (docs are newest first)
  const projects = [...new Set(docs.map((d) => d.project).filter(Boolean))];
  let pf = projectFilter(sid);
  if (pf && !projects.includes(pf)) pf = '';
  const chips = $('#chips');
  chips.hidden = projects.length < 2;
  if (!chips.hidden) {
    const chip = (label, value) => el('button', { class: 'chip', type: 'button', 'aria-pressed': String(pf === value), onclick: () => setProjectFilter(sid, value) }, el('span', {}, label));
    chips.replaceChildren(chip('All', ''), ...projects.map((p) => chip(p, p)));
  }
  const shown = entries(pf ? docs.filter((d) => d.project === pf) : docs);
  $('#s-random').hidden = !hasUnlisted(sid);
  $('#s-random').onclick = () => openRandom(sid);
  $('#s-count').textContent = String(shown.length);
  $('#s-count').setAttribute('aria-label', plural(shown.length, 'card'));
  const grid = $('#grid');
  grid.replaceChildren(...cardsFor(shown));
  if (!shown.length) grid.append(el('li', { class: 'grid-empty' }, 'Nothing here yet.'));
  requestAnimationFrame(() => fitTitles(grid));
  return true;
}

// ---- group sheet

function openGroup(gid) {
  const g = groupById.get(gid);
  if (!g) return;
  const parts = groupParts(gid);
  const pos = load(LS.pos, {}), seen = new Set(load(LS.seen, []));
  $('#g-kicker').textContent = [parts[0]?.project, plural(parts.length, 'part')].filter(Boolean).join(' · ');
  $('#g-title').textContent = g.title;
  $('#g-summary').textContent = g.summary;
  $('#g-summary').hidden = !g.summary;
  $('#g-parts').replaceChildren(...parts.map((d) => {
    const { bits } = statusBits(d, pos, seen);
    return el('li', {}, el('button', { class: 'g-part', type: 'button', 'data-id': d.id, onclick: () => { $('#group').close(); navDoc(d.id); } },
      el('span', { class: 'g-art' }, coverFor(d.cover, d, { crop: true })),
      el('span', { class: 'g-text' },
        d.part ? el('span', { class: 'g-label' }, d.part) : null,
        el('span', { class: 'g-ptitle' }, d.title),
        el('span', { class: 'g-meta' }, kindOrPages(d), ' · ', fmtDate(d.date || d.added), ' ', bits, savedDot(cachedIds.has(d.id))),
        d.summary ? el('span', { class: 'g-psum' }, d.summary) : null)));
  }));
  $('#group').showModal();
}

// ---------------------------------------------------------------- navigation
// Routes (hash only): '' home, #s/<section>, #doc/<id>, #random. Entries the app pushes carry {app: true}, so Back
// can go back in history; a document opened by Random carries {random: true}, survives a reload, and "Another"
// replaces it rather than pushing, so Back returns to where Random was pressed.

let pendingRoute = false;
// The list is still on its way (first start, or a refresh running): a route to something not in it yet waits for it.
const waitingForList = () => !!refreshing || (!manifestFrom && !!getSource() && !lastError);

function nav(hash, state = {}, { replace = false } = {}) {
  const url = hash || location.pathname + location.search;
  history[replace ? 'replaceState' : 'pushState']({ app: true, ...state }, '', url);
  route();
}
const navDoc = (id) => nav(`#doc/${encodeURIComponent(id)}`);

function parseHash() {
  const h = location.hash;
  let m;
  if ((m = h.match(/^#doc\/(.+)$/))) return { view: 'doc', id: decodeURIComponent(m[1]) };
  if ((m = h.match(/^#s\/(.+)$/))) return { view: 'section', id: decodeURIComponent(m[1]) };
  if (h === '#random') return { view: 'random' };
  return { view: 'home' };
}

function route() {
  pendingRoute = false;
  const r = parseHash();
  if (r.view === 'doc') {
    if (!byId.has(r.id)) {
      if (waitingForList()) { pendingRoute = true; showReaderShell(); return; }
      nav('', {}, { replace: true });
      setStatus('That document is no longer on the shelf.', 'warn');
      return;
    }
    openDoc(r.id, { random: !!history.state?.random });
    return;
  }
  if (r.view === 'random') {
    const d = pickRandom();
    if (!d) {
      if (waitingForList()) { pendingRoute = true; return; }
      nav('', {}, { replace: true });
      return;
    }
    nav(`#doc/${encodeURIComponent(d.id)}`, { ...(history.state || {}), random: true }, { replace: true });
    return;
  }
  leaveReader();
  if (r.view === 'section') {
    if (!renderSection(r.id)) {
      if (waitingForList()) { pendingRoute = true; showView('section'); return; }
      nav('', {}, { replace: true });
      return;
    }
    const wasHidden = $('#section').hidden;
    showView('section');
    if (wasHidden) window.scrollTo(0, 0);
    return;
  }
  if ($('#home').hidden) popNext = true;
  showView('home');
  document.title = 'Shelf';
  renderHome();
}

// The parent of the current route, for Back when the app did not push the entry we are on (opened from a link).
function goBack() {
  if (history.state?.app) { history.back(); return; }
  const r = parseHash();
  const d = r.view === 'doc' && byId.get(r.id);
  nav(d && !history.state?.random && M.sections.some((s) => s.id === d.section) ? `#s/${encodeURIComponent(d.section)}` : '', {}, { replace: true });
}

// ---------------------------------------------------------------- random

// Home's Random draws from every listed document. A section's own Random (shown when the section has unlisted
// documents) draws from that section, listed or not.
function randomPool(sid) {
  return M.docs.filter((d) => !d.archived && d.random && (sid ? d.section === sid : d.listed));
}
const hasUnlisted = (sid) => M.docs.some((d) => d.section === sid && !d.archived && d.random && !d.listed);

// A shuffle bag: nothing repeats until every candidate has been seen. Offline, prefer documents saved on the phone.
function pickRandom(sid) {
  const pool = randomPool(sid);
  const bag = sid ? `${UI.bag}.${sid}` : UI.bag;
  if (!pool.length) return null;
  const current = reader.doc?.id;
  let seen = new Set(load(bag, []));
  let fresh = pool.filter((d) => !seen.has(d.id) && d.id !== current);
  if (!fresh.length) { seen = new Set(current ? [current] : []); fresh = pool.filter((d) => d.id !== current); }
  if (!fresh.length) fresh = pool;
  if (!navigator.onLine) {
    const saved = fresh.filter((d) => cachedIds.has(d.id));
    const anySaved = pool.filter((d) => cachedIds.has(d.id) && d.id !== current);
    if (saved.length) fresh = saved; else if (anySaved.length) fresh = anySaved;
  }
  const d = fresh[Math.floor(Math.random() * fresh.length)];
  seen.add(d.id);
  save(bag, [...seen].filter((id) => byId.has(id)));
  return d;
}

function openRandom(sid) {
  const d = pickRandom(sid);
  if (d) nav(`#doc/${encodeURIComponent(d.id)}`, sid ? { random: true, sec: sid } : { random: true });
}

function anotherRandom() {
  const d = pickRandom(history.state?.sec);
  if (d) nav(`#doc/${encodeURIComponent(d.id)}`, { ...(history.state || {}), random: true }, { replace: true });
}

// ---------------------------------------------------------------- reader

const ZOOMS = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
// TeX / Lean documents: text size steps (one setting per device, separate from the PDF zoom, which is per document)
const TEX_SCALES = [0.85, 1, 1.15, 1.3, 1.5, 1.75, 2];
// Documents that are typeset on the phone. Each renderer loads on first use and returns a view with the same shape:
// { ready, headings, title, getPosition(), setPosition(), scrollToId(), setScale(), setNight(), destroy() }.
const FLOW = {
  tex: { js: './tex/shelftex.js', css: 'tex/shelftex.css', render: 'renderShelfTex', format: 'shelf-tex', ext: '.tex', mime: 'text/x-tex', what: 'TeX' },
  lean: { js: './lean/shelflean.js', css: 'lean/shelflean.css', render: 'renderShelfLean', format: 'shelf-lean', ext: '.lean', mime: 'text/plain', what: 'Lean' },
};
const reader = {
  doc: null, random: false, failed: false, pdf: null, task: null, crop: null, trim: true, pages: [], zoom: 1, page: 0, loadToken: 0,
  observer: null, sizes: [],
  flow: null, bundle: null, texScale: 1, texSection: null, // the typeset view while a TeX / Lean document is open
};
const pagesEl = () => $('#pages');
const bodyEl = () => $('#doc-body');

function setRandomMode(on) {
  reader.random = on;
  $('#another').hidden = !on;
  $('#reader').classList.toggle('random', on);
  fillKicker();
}

function fillKicker() {
  const d = reader.doc;
  if (!d) return;
  $('#tp-kicker').replaceChildren(...[reader.random ? el('span', { class: 'tp-random' }, 'Random pick') : null,
    el('span', {}, [d.project || sectionTitle(d.section), d.archived ? 'Archive' : ''].filter(Boolean).join(' · '))].filter(Boolean));
}

function fillTitlePage(d) {
  fillKicker();
  $('#tp-title').textContent = d.title;
  const g = d.group && groupById.get(d.group);
  $('#tp-part').hidden = !g;
  $('#tp-part').textContent = g ? (d.part ? `${d.part} · part of “${g.title}”` : `Part of “${g.title}”`) : '';
  const art = $('#tp-art');
  art.replaceChildren(coverFor(d.cover, d, { crop: true }));
  const bits = [fmtLongDate(d.date || d.added), d.pages ? plural(d.pages, 'page') : null, KIND_LABEL[d.kind] || null].filter(Boolean);
  $('#tp-meta').textContent = bits.join('  ·  ');
  $('#tp-summary').textContent = d.summary;
  $('#tp-summary').hidden = !d.summary;
  $('#tp-note').textContent = d.note;
  $('#tp-note').hidden = !d.note || d.note === d.summary;
  $('#r-title').textContent = d.title;
  document.title = d.title + ' · Shelf';
}

// Loading state on the title page: text, a progress fraction (0..1) or null, and whether it is an error.
function setLoad(text, { progress = null, error = false } = {}) {
  const m = $('#r-msg');
  m.textContent = text;
  m.className = 'r-msg' + (error ? ' error' : '');
  m.hidden = !text;
  const bar = $('#r-bar');
  bar.hidden = progress == null;
  if (progress != null) bar.firstElementChild.style.width = `${Math.round(Math.max(0.02, Math.min(1, progress)) * 100)}%`;
  $('#r-retry').hidden = !error;
  $('#titlepage').classList.toggle('loading', !!text && !error);
  if (error) {
    reader.failed = true;
    setChrome(true);
    $('#r-retry').scrollIntoView({ block: 'nearest' }); // not under the toolbar on a small screen
  }
}

function showReaderShell() {
  // a document link opened before the list has arrived: an empty title page until it does
  showView('reader');
  setChrome(true);
  $('#tp-kicker').textContent = '';
  $('#tp-title').textContent = '';
  $('#tp-meta').textContent = '';
  $('#r-title').textContent = '';
  setLoad('Opening…');
}

// getDocBytes gave the copy saved on the phone because the newest version could not be fetched: say so, briefly.
function noteStale(bytes) {
  if (bytes?.stale) toast('Showing the copy saved on this phone; the newest version could not be fetched.', 5000);
}

function mb(n) { return (n / 1048576).toFixed(1); }

async function openDoc(id, { random = false, force = false } = {}) {
  const doc = byId.get(id);
  if (!doc) return;
  const readerShown = !$('#reader').hidden;
  if (!force && readerShown && reader.doc?.id === id && !reader.failed) {
    // already open (or opening): a repeated route must not restart the download
    if (reader.random !== random) setRandomMode(random);
    return;
  }
  const seen = new Set(load(LS.seen, [])); seen.add(id); save(LS.seen, [...seen]);
  save(UI.last, id);
  flushPosSave();
  closePdf();
  closeFlow();
  if ($('#group').open) $('#group').close();
  showView('reader');
  setChrome(true);
  bodyEl().replaceChildren();
  pagesEl().scrollTop = 0;
  pagesEl().style.overflowX = 'hidden';
  const token = ++reader.loadToken;
  reader.doc = doc;
  reader.failed = false;
  reader.page = 0;
  setRandomMode(random);
  setReaderMode(doc.kind);
  fillTitlePage(doc);
  sizeTitlePage();
  $('#r-page').textContent = doc.kind === 'pdf' && doc.pages ? `– / ${doc.pages}` : '–';
  setLoad('Opening…');
  const onProgress = (got, total) => {
    if (token !== reader.loadToken) return;
    if (total > 0) setLoad(total >= 1048576 ? `Downloading… ${mb(got)} of ${mb(total)} MB` : 'Downloading…', { progress: got / total });
    else setLoad(`Downloading… ${mb(got)} MB`);
  };
  if (FLOW[doc.kind]) { await openFlow(doc, token, onProgress); return; }
  reader.zoom = load(LS.zoom, {})[id] || 1;
  reader.trim = load(LS.trim, {})[id] !== false;
  reader.crop = null;
  $('#trim').setAttribute('aria-pressed', String(reader.trim));
  try {
    const data = await getDocBytes(doc, onProgress);
    if (token !== reader.loadToken) return;
    noteStale(data);
    setLoad('Opening…');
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
    setLoad('');
    buildPages();
    const saved = load(LS.pos, {})[id];
    if (saved?.page >= 1) scrollToPage(saved.page, saved.frac || 0); else pagesEl().scrollTop = 0;
    updatePage();
  } catch (e) {
    if (token !== reader.loadToken) return;
    console.warn(e);
    setLoad(e?.name === 'PasswordException' ? 'This PDF is password protected.' : errorText(e, doc), { error: true });
  }
}

// ---- TeX and Lean documents. The renderer and its stylesheet load on first use, so a PDF-only session never
// downloads them. The document goes into the same scroller as PDF pages (below the title page; same bars, same tap).
const flowModules = {};
function loadFlow(kind) {
  const spec = FLOW[kind];
  if (!flowModules[kind]) {
    const css = new Promise((res, rej) => {
      const existing = document.querySelector(`link[data-flow="${kind}"]`);
      if (existing) { res(); return; }
      const link = el('link', { rel: 'stylesheet', href: spec.css, 'data-flow': kind });
      link.addEventListener('load', res);
      link.addEventListener('error', () => { link.remove(); rej(new Error('stylesheet')); });
      document.head.append(link);
    });
    flowModules[kind] = Promise.all([import(spec.js), css]).then(([m]) => {
      if (typeof m[spec.render] !== 'function') throw new Error('renderer missing');
      return m;
    });
    flowModules[kind].catch(() => { delete flowModules[kind]; }); // try again next time (e.g. back online)
  }
  return flowModules[kind];
}

function setReaderMode(kind) {
  const flow = !!FLOW[kind];
  const r = $('#reader');
  r.classList.toggle('mode-flow', flow);
  for (const k of Object.keys(FLOW)) r.classList.toggle('mode-' + k, k === kind);
  $('#r-page').setAttribute('aria-label', flow ? 'Sections' : 'Go to page');
  $('#share').setAttribute('aria-label', flow ? `Share the ${FLOW[kind].what} source` : 'Share or open in another app');
  $('#trim').disabled = flow; // hidden for typeset documents by CSS
}

class RendererError extends Error {}

async function openFlow(doc, token, onProgress) {
  const spec = FLOW[doc.kind];
  reader.texScale = TEX_SCALES.includes(load(LS.texScale, 1)) ? load(LS.texScale, 1) : 1;
  try {
    const modP = loadFlow(doc.kind).catch((e) => { throw new RendererError(e?.message || 'renderer'); });
    modP.catch(() => {}); // reported below, after the bytes
    const bytes = await getDocBytes(doc, onProgress);
    if (token !== reader.loadToken) return;
    noteStale(bytes);
    setLoad('Typesetting…');
    const mod = await modP;
    if (token !== reader.loadToken) return;
    let bundle = null;
    try { bundle = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* below */ }
    if (!bundle || bundle.format !== spec.format || (doc.kind === 'tex' && typeof bundle.main !== 'string')) throw new Error(`not a Shelf ${spec.what} bundle`);
    const saved = load(LS.pos, {})[doc.id];
    const pages = pagesEl();
    const view = mod[spec.render](bundle, bodyEl(), {
      scale: reader.texScale, night: $('#reader').classList.contains('night'),
      position: saved?.tex || null, scroller: pages,
      // the top bar overlays the scroller: measure the reading position from where the text starts below it
      topInset: () => parseFloat(getComputedStyle(pages).paddingTop) || 0,
    });
    reader.flow = view;
    reader.bundle = bundle;
    setLoad('');
    if (!saved?.tex) pages.scrollTop = 0;
    updateFlowPos();
    Promise.resolve(view.ready).then(() => { if (reader.flow === view) updateFlowPos(); });
  } catch (e) {
    if (token !== reader.loadToken) return;
    console.warn(e);
    setLoad(e instanceof RendererError
      ? (navigator.onLine ? `The ${spec.what} reader could not be loaded.` : `The ${spec.what} reader is not saved on the phone yet, and you are offline.`)
      : e instanceof SourceError ? errorText(e, doc) : `This file could not be read as a ${spec.what} document.`, { error: true });
  }
}

function closeFlow() {
  if (reader.flow) { try { reader.flow.destroy(); } catch (e) { console.warn(e); } reader.flow = null; }
  reader.bundle = null;
  reader.texSection = null;
  if ($('#toc').open) $('#toc').close();
}

// The section that holds the reading position: the last heading of level <= 3 at or above it.
function flowSection(view, headingId) {
  const hs = view.headings || [];
  let i = headingId ? hs.findIndex((h) => h.id === headingId) : -1;
  while (i >= 0 && hs[i].level > 3) i--;
  return i >= 0 ? hs[i] : null;
}

// Is the reading line still on the title page? (Then that is what reopens.)
function atTitlePage() {
  const pages = pagesEl();
  const line = pages.getBoundingClientRect().top + pages.clientHeight * 0.3;
  return $('#titlepage').getBoundingClientRect().bottom > line;
}

function updateFlowPos() {
  const view = reader.flow, doc = reader.doc;
  if (!view || !doc) return;
  const p = view.getPosition();
  const pct = Math.round(Math.min(1, Math.max(0, p.fraction || 0)) * 100);
  const sec = flowSection(view, p.heading);
  reader.texSection = sec?.id || null;
  if (atTitlePage()) {
    $('#r-page').textContent = '0%';
    schedulePosSave(doc.id, { tex: null, pct: 0 });
    return;
  }
  $('#r-page').textContent = sec?.number ? `§${sec.number} · ${pct}%` : `${pct}%`;
  schedulePosSave(doc.id, { tex: { block: p.block, offset: p.offset, heading: p.heading, fraction: Math.round((p.fraction || 0) * 1e4) / 1e4 }, pct });
}

function stepTexScale(dir) {
  const i = TEX_SCALES.indexOf(reader.texScale);
  setTexScale(TEX_SCALES[Math.max(0, Math.min(TEX_SCALES.length - 1, (i < 0 ? 1 : i) + dir))]);
}

function setTexScale(s) {
  if (!reader.flow) return;
  reader.texScale = s;
  if (s === 1) localStorage.removeItem(LS.texScale); else save(LS.texScale, s);
  reader.flow.setScale(s);
  updateFlowPos();
}

// A heading's title for the section list: a copy of the rendered heading (so math in it is typeset), without its
// number, links or footnote marks; the plain text while its math is still waiting to be typeset.
function tocTitle(h) {
  const span = el('span', { class: 'toc-title' });
  const he = document.getElementById(h.id);
  if (!he || he.querySelector('.stx-pending')) { span.textContent = h.title || '(untitled)'; return span; }
  for (const n of he.childNodes) if (!(n.nodeType === 1 && n.classList.contains('stx-secnum'))) span.append(n.cloneNode(true));
  for (const e of span.querySelectorAll('.stx-fnref')) e.remove();
  for (const a of span.querySelectorAll('a')) a.replaceWith(...a.childNodes);
  for (const e of span.querySelectorAll('[id]')) e.removeAttribute('id');
  if (!span.textContent.trim()) span.textContent = h.title || '(untitled)';
  return span;
}

// Section list (tap on the pill): the title page, then headings of level <= 3; choosing one jumps there.
function openToc() {
  const view = reader.flow;
  if (!view) return;
  const list = $('#toc-list');
  const go = (fn) => () => { $('#toc').close(); fn(); updateFlowPos(); };
  const items = [el('li', {}, el('button', { type: 'button', class: 'toc-item lvl-0', onclick: go(() => { pagesEl().scrollTop = 0; }) },
    el('span', { class: 'toc-title' }, view.title || reader.doc.title)))];
  for (const h of view.headings || []) {
    if (h.level > 3) continue;
    items.push(el('li', {}, el('button', {
      type: 'button', class: `toc-item lvl-${Math.max(1, h.level)}`, 'aria-current': h.id === reader.texSection ? 'true' : null,
      onclick: go(() => view.scrollToId(h.id)),
    }, h.number && el('span', { class: 'toc-num' }, h.number), tocTitle(h))));
  }
  list.replaceChildren(...items);
  $('#toc').showModal();
  list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'center' });
}

let toastTimer = 0;
function toast(text, ms = 2800) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---- reader chrome (top bar + toolbar). A tap on the document hides both ("focus mode"); another tap brings
// them back. The bars overlay the scroller, so toggling never moves the document. Reuse for any document type:
// setChrome(visible) / toggleChrome(), class "chrome-hidden" on #reader, attachTapToggle(scrollerEl).
const CHROME = ['.reader-bar', '.reader-tools'];

function setChrome(visible) {
  const r = $('#reader');
  if (!visible && r.contains(document.activeElement) && document.activeElement.closest(CHROME.join(','))) pagesEl().focus({ preventScroll: true });
  r.classList.toggle('chrome-hidden', !visible);
  for (const s of CHROME) r.querySelector(s).inert = !visible;
}

function toggleChrome() { setChrome($('#reader').classList.contains('chrome-hidden')); }

// Calls onTap for a real tap on el: one finger/pointer, moved < 10px, released within 500ms, not on a link or
// control, not ending a text selection, and not the tap that stops a fling. A second tap within 350ms of a
// toggle is ignored, so a double tap does not flicker.
const INTERACTIVE = 'a[href], button, input, select, textarea, label, summary, [contenteditable], [role="button"], [role="link"], [tabindex]:not([tabindex="-1"]), ' +
  // TeX documents: refs/citations/footnote marks are a[href]; the reference preview sheet and the picture viewer are dialogs
  '[data-stx-ref], [data-stx-pop], [role="dialog"], .stx-sheet, .stx-viewer, .stx-back';

function attachTapToggle(el, onTap = toggleChrome) {
  const down = new Map(); // pointerId -> start
  let spoiled = false, lastScroll = 0, lastTap = 0;
  el.addEventListener('scroll', () => { lastScroll = performance.now(); spoiled = spoiled || down.size > 0; }, { passive: true });
  el.addEventListener('pointerdown', (e) => {
    if (e.isPrimary) down.clear(); // a new primary pointer means no others are down (drops a lost pointerup)
    spoiled = down.size > 0 || !e.isPrimary || e.button > 0 || performance.now() - lastScroll < 120;
    down.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), top: el.scrollTop, left: el.scrollLeft });
  });
  el.addEventListener('pointermove', (e) => {
    const s = down.get(e.pointerId);
    if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) spoiled = true;
  }, { passive: true });
  const end = (e, cancelled) => {
    const s = down.get(e.pointerId);
    if (!s) return;
    down.delete(e.pointerId);
    if (cancelled) spoiled = true;
    if (down.size || spoiled) return;
    const now = performance.now();
    if (now - s.t > 500 || Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) return;
    if (el.scrollTop !== s.top || el.scrollLeft !== s.left) return;
    const t = e.target instanceof Element ? e.target.closest(INTERACTIVE) : null;
    if (t && t !== el && el.contains(t)) return;
    if (String(getSelection?.() || '')) return;
    if (now - lastTap < 350) return;
    lastTap = now;
    onTap();
  };
  el.addEventListener('pointerup', (e) => end(e, false));
  el.addEventListener('pointercancel', (e) => end(e, true));
}

// ---- PDF pages

function closePdf() {
  reader.observer?.disconnect();
  for (const p of reader.pages) p.task?.cancel?.();
  reader.pages = [];
  if (reader.task) { reader.task.destroy(); reader.task = null; }
  reader.pdf = null;
}

function fitWidth() {
  const w = pagesEl().clientWidth;
  return Math.max(200, w - (w > 700 ? 48 : 12));
}

// The title page is "page 0": as wide as a PDF page at Fit; typeset documents give it their column (CSS).
function sizeTitlePage() {
  const tp = $('#titlepage');
  tp.style.width = reader.doc && !FLOW[reader.doc.kind] ? `${fitWidth()}px` : '';
}

function buildPages() {
  const pages = pagesEl();
  const width = fitWidth() * reader.zoom;
  reader.observer?.disconnect();
  reader.observer = new IntersectionObserver(onIntersect, { root: pages, rootMargin: '150% 0px' });
  const body = bodyEl();
  reader.pages = reader.sizes.map((s, i) => {
    const div = el('div', { class: 'page', 'data-n': String(i + 1) });
    div.style.width = `${width}px`;
    const c = reader.crop || FULL;
    div.style.height = `${(width * s.h * (c.y1 - c.y0)) / (s.w * (c.x1 - c.x0))}px`;
    div.append(el('span', { class: 'pn' }, String(i + 1)));
    body.append(div);
    const rec = { n: i + 1, div, canvas: null, renderedWidth: 0, task: null, visible: false };
    reader.observer.observe(div);
    return rec;
  });
  pages.style.overflowX = reader.zoom > 1 ? 'auto' : 'hidden';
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
    if (e?.name !== 'RenderingCancelledException') console.warn(e);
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
  const { page, frac } = currentPosition();
  reader.crop = reader.trim ? await computeCrop(reader.pdf, reader.loadToken) : null;
  rebuildPages(page, page ? 0 : frac);
}

function rebuildPages(page, frac) {
  for (const rec of reader.pages) releasePage(rec);
  bodyEl().replaceChildren();
  buildPages();
  if (page >= 1) scrollToPage(page, frac);
}

function releasePage(rec) {
  if (rec.task) { rec.task.cancel(); rec.task = null; }
  if (rec.canvas) { rec.canvas.width = rec.canvas.height = 0; rec.canvas.remove(); rec.canvas = null; rec.renderedWidth = 0; }
}

// Page 0 is the title page.
function currentPosition() {
  const pages = pagesEl();
  const mid = pages.scrollTop + pages.clientHeight * 0.3;
  if (!reader.pages.length || mid < reader.pages[0].div.offsetTop) return { page: 0, frac: 0 };
  for (const rec of reader.pages) {
    const top = rec.div.offsetTop, h = rec.div.offsetHeight;
    if (mid < top + h + 8) return { page: rec.n, frac: Math.max(0, Math.min(1, (pages.scrollTop - top) / h)) };
  }
  return { page: reader.pages.length || 1, frac: 0 };
}

function scrollToPage(n, frac = 0) {
  const pages = pagesEl();
  if (n < 1) { pages.scrollTop = 0; return; }
  const rec = reader.pages[Math.min(n, reader.pages.length) - 1];
  if (!rec) return;
  // At a page's top, leave the scroller's top padding (room for the top bar) above it.
  const pad = parseFloat(getComputedStyle(pages).paddingTop) || 8;
  pages.scrollTop = rec.div.offsetTop + frac * rec.div.offsetHeight - (frac ? 0 : pad);
}

// Reading positions are saved 250 ms after scrolling stops, and at once when the document closes or the app hides.
let saveTimer = 0, pendingSave = null;
function schedulePosSave(id, rec) {
  clearTimeout(saveTimer);
  pendingSave = { id, rec };
  saveTimer = setTimeout(flushPosSave, 250);
}
function flushPosSave() {
  clearTimeout(saveTimer);
  const p = pendingSave;
  pendingSave = null;
  if (!p) return;
  const pos = load(LS.pos, {});
  pos[p.id] = { ...p.rec, at: new Date().toISOString() };
  save(LS.pos, pos);
}

function updatePage() {
  if (reader.flow) { updateFlowPos(); return; }
  if (!reader.doc || !reader.pages.length) return;
  const { page, frac } = currentPosition();
  reader.page = page;
  const n = reader.pages.length;
  $('#r-page').textContent = page ? `${page} / ${n}` : `– / ${n}`;
  schedulePosSave(reader.doc.id, { page, frac: Math.round(frac * 1000) / 1000, pages: n });
}

function setZoom(z) {
  if (!reader.pdf) return;
  const { page, frac } = currentPosition();
  reader.zoom = z;
  const zs = load(LS.zoom, {}); if (z === 1) delete zs[reader.doc.id]; else zs[reader.doc.id] = z; save(LS.zoom, zs);
  sizeTitlePage();
  rebuildPages(page, frac);
}

async function shareDoc() {
  const doc = reader.doc;
  if (!doc) return;
  try {
    const base = (doc.title.replace(/[^\w.\- ]+/g, '').trim() || 'document').slice(0, 80);
    const spec = FLOW[doc.kind];
    let file;
    if (spec) {
      // the source as sent (TeX: inputs inlined, pictures the sender drew appear as \shelfasset{...}; Lean: the .lean file)
      const src = reader.bundle && (typeof reader.bundle.main === 'string' ? reader.bundle.main : JSON.stringify(reader.bundle, null, 1));
      if (!src) return;
      file = new File([src], base + spec.ext, { type: spec.mime });
      if (!navigator.canShare?.({ files: [file] })) file = new File([src], base + spec.ext, { type: 'text/plain' });
    } else {
      file = new File([await getDocBytes(doc)], base + '.pdf', { type: 'application/pdf' });
    }
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: doc.title });
    } else if (spec) {
      const url = URL.createObjectURL(file);
      const a = el('a', { href: url, download: file.name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } else {
      const url = URL.createObjectURL(file);
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  } catch (e) {
    if (e?.name !== 'AbortError') toast('Could not share this file.');
  }
}

function leaveReader() {
  if ($('#reader').hidden && !reader.doc) return;
  flushPosSave();
  closePdf();
  closeFlow();
  reader.loadToken++; // a document still loading must not appear later
  reader.doc = null;
  reader.failed = false;
  bodyEl().replaceChildren();
  setRandomMode(false);
  setReaderMode('pdf');
  setChrome(true);
  setLoad('');
  $('#toast').hidden = true;
  $('#reader').hidden = true;
  refreshCached().then(rerenderLists);
}

// ---------------------------------------------------------------- manifest refresh, saved-on-phone dots

let refreshing = null;
let prefetch = null;

async function refreshCached() { cachedIds = await cachedIdSet(M.docs); }

function refreshManifest({ quiet = false } = {}) {
  if (refreshing) return refreshing;
  const run = async () => {
    $('#refresh').classList.add('spin');
    let fresh = false;
    try {
      const raw = await fetchManifest();
      setManifest(raw, 'network');
      lastError = null;
      fresh = true;
      setStatus('');
    } catch (e) {
      const cached = cachedManifest();
      if (cached) {
        if (!manifestFrom) setManifest(cached, 'cache');
        setStatus(e.kind === 'offline' ? 'Offline. Showing the last list; documents saved on this phone still open.' : e.message,
          e.kind === 'offline' ? 'warn' : 'error');
      } else {
        lastError = e;
        if (!quiet || e.kind !== 'setup') setStatus(e.kind === 'setup' ? '' : e.message, 'error');
      }
    } finally {
      $('#refresh').classList.remove('spin');
    }
    if (fresh) { await pruneCache(M.docs).catch(() => {}); startPrefetch(); }
    await refreshCached();
  };
  refreshing = run().finally(() => { refreshing = null; onManifestUpdated(); });
  return refreshing;
}

function startPrefetch() {
  prefetch?.stop?.();
  let t = 0;
  try {
    // all documents, archived ones too (store.js saves those last), so search results open offline as well
    prefetch = prefetchAll(M.docs, () => {
      clearTimeout(t);
      t = setTimeout(async () => { await refreshCached(); updateSavedDots(); updateSavedLine(); }, 400);
    });
  } catch (e) { console.warn('prefetch', e); prefetch = null; }
}

// After a refresh: redraw what is on screen; a document already open keeps going unless its file changed.
function onManifestUpdated() {
  if (pendingRoute) { route(); return; }
  rerenderLists();
  updateSavedLine();
  const d = reader.doc;
  if (d && !$('#reader').hidden) {
    const fresh = byId.get(d.id);
    if (!fresh) return;
    if (fresh.sha256 !== d.sha256 || fresh.path !== d.path || fresh.kind !== d.kind) openDoc(fresh.id, { random: reader.random, force: true });
    else { reader.doc = fresh; fillTitlePage(fresh); }
  }
}

function rerenderLists() {
  const r = parseHash();
  if (!$('#home').hidden) renderHome();
  else if (!$('#section').hidden && r.view === 'section') renderSection(r.id);
  updateSavedDots();
}

function updateSavedLine() {
  const line = $('#s-saved');
  const docs = M.docs;
  line.hidden = !docs.length;
  const n = docs.filter((d) => cachedIds.has(d.id)).length;
  line.textContent = `${n} of ${docs.length} saved on this phone`;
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
  updateSavedLine();
  refreshCached().then(updateSavedLine);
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
  const prevManifest = cachedManifest();
  save(LS.source, next);
  m.textContent = 'Checking…'; m.className = 'hint';
  try {
    const raw = await fetchManifest();
    m.textContent = `Connected: ${plural(normalizeManifest(raw).docs.length, 'document')}.`; m.className = 'hint ok';
    setTimeout(() => { $('#settings').close(); refreshManifest(); }, 500);
  } catch (e) {
    if (prev) save(LS.source, prev); else localStorage.removeItem(LS.source);
    if (prevManifest) save(LS.manifest, prevManifest);
    m.textContent = e.message; m.className = 'hint error';
  }
}

async function forgetDevice() {
  if (!confirm('Remove the token, the document list, reading positions and saved documents from this device?')) return;
  prefetch?.stop?.();
  await clearDevice();
  for (const k of Object.values(UI)) localStorage.removeItem(k);
  M = { sections: [], groups: [], docs: [] }; byId = new Map(); groupById = new Map();
  cachedIds = new Set(); lastError = null; manifestFrom = null; manifestKey = '';
  $('#settings').close();
  setStatus('');
  nav('', {}, { replace: true });
}

// ---------------------------------------------------------------- wiring

function init() {
  $('#q').addEventListener('input', () => renderHome());
  $('#q').addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('#q').value = ''; renderHome(); } });
  $('#refresh').addEventListener('click', () => refreshManifest());
  $('#open-settings').addEventListener('click', openSettings);
  $('#s-kind').addEventListener('change', syncKind);
  $('#settings-form').addEventListener('submit', saveSettings);
  $('#s-cancel').addEventListener('click', () => $('#settings').close());
  $('#s-forget').addEventListener('click', forgetDevice);
  $('#s-back').addEventListener('click', goBack);
  $('#back').addEventListener('click', goBack);
  $('#another').addEventListener('click', anotherRandom);
  $('#r-retry').addEventListener('click', () => { if (reader.doc) openDoc(reader.doc.id, { random: reader.random, force: true }); });
  $('#g-close').addEventListener('click', () => $('#group').close());
  for (const d of ['#group', '#toc', '#settings']) {
    $(d).addEventListener('click', (e) => { if (e.target === $(d)) $(d).close(); }); // backdrop
  }
  $('#zoom-in').addEventListener('click', () => (reader.flow ? stepTexScale(1) : setZoom(ZOOMS.find((z) => z > reader.zoom) ?? reader.zoom)));
  $('#zoom-out').addEventListener('click', () => (reader.flow ? stepTexScale(-1) : setZoom([...ZOOMS].reverse().find((z) => z < reader.zoom) ?? reader.zoom)));
  $('#zoom-fit').addEventListener('click', () => (reader.flow ? setTexScale(1) : setZoom(1)));
  $('#share').addEventListener('click', shareDoc);
  $('#trim').addEventListener('click', toggleTrim);
  $('#r-page').addEventListener('click', () => {
    if (reader.flow) { openToc(); return; }
    if (!reader.pages.length) return;
    const v = prompt(`Go to page (1–${reader.pages.length})`, String(reader.page || 1));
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
    reader.flow?.setNight(on);
  });
  // In a TeX document, the tap that dismisses a reference preview sheet only dismisses it.
  attachTapToggle(pagesEl(), () => { if (!$('#pages .stx-sheet')) toggleChrome(); });
  $('#toc-close').addEventListener('click', () => $('#toc').close());
  document.addEventListener('keydown', (e) => {
    // Keyboard way back from focus mode (Tab then lands in the bars, which are no longer inert).
    if ((e.key === 'Escape' || e.key === 'Tab') && !$('#reader').hidden && $('#reader').classList.contains('chrome-hidden')) setChrome(true);
  });
  let raf = 0;
  pagesEl().addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(updatePage); }, { passive: true });
  let lastW = innerWidth, fitT = 0;
  window.addEventListener('resize', () => {
    if (Math.abs(innerWidth - lastW) < 20) return;
    lastW = innerWidth;
    if (reader.pdf) setZoom(reader.zoom); else sizeTitlePage();
    clearTimeout(fitT);
    fitT = setTimeout(() => fitTitles(), 150);
  });
  window.addEventListener('popstate', route);
  window.addEventListener('online', () => refreshManifest());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { updatePage(); flushPosSave(); }
    else if (!reader.doc) refreshManifest({ quiet: true });
  });

  // Show the cached list at once, route, then refresh from the network (which redraws, but never re-opens).
  const cached = cachedManifest();
  if (cached) setManifest(cached, 'cache');
  route();
  refreshCached().then(() => { updateSavedDots(); });
  refreshManifest({ quiet: true });

  keepCurrent();
}

// A home-screen app can stay open for days: look for a new version when it comes back to the front, and move to it
// the next time no document (and no sheet or search) is open. Reloading gives the page the new version's files.
function keepCurrent() {
  if (!('serviceWorker' in navigator)) return;
  let reg = null, waiting = false;
  const had = !!navigator.serviceWorker.controller; // the very first install is not an update
  const settle = () => {
    if (waiting && !reader.doc && !document.querySelector('dialog[open]') && !$('#q').value.trim()) { waiting = false; location.reload(); }
  };
  navigator.serviceWorker.register('sw.js').then((r) => { reg = r; }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) { waiting = true; settle(); } });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    reg?.update().catch(() => {});
    settle();
  });
  window.addEventListener('popstate', () => setTimeout(settle, 0));
}

init();
