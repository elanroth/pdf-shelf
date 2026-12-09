// Shelf TeX: render the owner's LaTeX as reflowing HTML with KaTeX math. Public API (see README.md):
//
//   renderShelfTex(bundle, container, opts) -> {
//     headings: [{id, level, number, title}], title, warnings: [{kind, name, count}],
//     ready: Promise (all math typeset), stats, root,
//     getPosition(), setPosition(pos), setScale(s), setNight(on), scrollToId(id), destroy() }
//   parseShelfTex(source) -> AST (pure; also works under node)
//   listUnsupported(source) -> [{kind, name, count}] (pure; parse-time warnings only)
//
// bundle: the shelf-tex JSON object ({format, version, main, assets, meta}) or a raw LaTeX string.
// opts: { scale (default 1), night (bool), debug (bool), lazy ('auto'|true|false), position (from getPosition),
//         scroller (element that scrolls; default: nearest scrolling ancestor or the page), idPrefix ('stx-'),
//         backButton (true), onNavigate(fn), topInset (px or () => px: an overlaid bar's height; positions and
//         the current heading are measured from there) }
import { parseShelfTex } from './parser.js';
import { numberShelfTex, inlineText, numberedSequence } from './number.js';
import { Renderer } from './render.js';

export { parseShelfTex, numberShelfTex, numberedSequence, inlineText };

export function listUnsupported(source) {
  return parseShelfTex(source).warnings;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const idle = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 200 }) : setTimeout(() => fn({ timeRemaining: () => 12, didTimeout: true }), 16));
const cancelIdle = (h) => (typeof cancelIdleCallback === 'function' ? cancelIdleCallback(h) : clearTimeout(h));

export function renderShelfTex(bundle, container, opts = {}) {
  const t0 = now();
  if (typeof bundle === 'string') bundle = { format: 'shelf-tex', version: 1, main: bundle, assets: {} };
  if (!bundle || typeof bundle.main !== 'string') throw new TypeError('renderShelfTex: bundle.main must be a string');
  const ast = parseShelfTex(bundle.main);
  const num = numberShelfTex(ast, { ...opts, assets: bundle.assets || {} });
  const r = new Renderer(ast, num, { ...opts, bundle });

  const root = document.createElement('article');
  root.className = 'stx' + (opts.night ? ' night' : '') + (opts.debug ? ' stx-debugging' : '');
  root.style.setProperty('--stx-scale', String(opts.scale || 1));
  root.lang = 'en';
  r.blocks(ast.blocks, root);
  const notes = r.notesEl();
  if (notes) root.appendChild(notes);
  r.fillToc(num.headings);
  const overlay = document.createElement('div');
  overlay.className = 'stx-overlay';
  overlay.dataset.stxOverlay = '';
  root.appendChild(overlay);
  container.textContent = '';
  container.appendChild(root);
  const buildMs = now() - t0;

  // ---------- warnings (live array) ----------
  const warnings = [];
  const syncWarnings = () => {
    const m = new Map();
    for (const w of [...ast.warnings, ...r.warnings.values()]) {
      const k = w.kind + '\u0000' + w.name;
      const x = m.get(k); if (x) x.count += w.count; else m.set(k, { ...w });
    }
    warnings.length = 0;
    warnings.push(...m.values());
  };
  syncWarnings();

  // ---------- scrolling & positions ----------
  const scroller = () => {
    if (opts.scroller) return opts.scroller;
    for (let e = root.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight) return e;
    }
    return document.scrollingElement || document.documentElement;
  };
  // the reading line: the scroller's top edge, moved down by opts.topInset (px, or a function returning px) when an
  // app bar overlays the top of the scroller
  const viewTop = (sc) => (sc === document.scrollingElement || sc === document.documentElement ? 0 : sc.getBoundingClientRect().top) +
    (Number(typeof opts.topInset === 'function' ? opts.topInset() : opts.topInset) || 0);
  const blockEls = () => Array.prototype.filter.call(root.children, (e) => !e.hasAttribute('data-stx-overlay'));
  function getPosition() {
    const sc = scroller(); const top = viewTop(sc) + 1;
    const kids = blockEls();
    let lo = 0, hi = kids.length - 1, found = kids.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (kids[mid].getBoundingClientRect().bottom > top) { found = mid; hi = mid - 1; } else lo = mid + 1;
    }
    const el = kids[found];
    if (!el) return { block: 0, offset: 0, heading: null, fraction: 0 };
    const rect = el.getBoundingClientRect();
    const offset = rect.height > 0 ? Math.min(1, Math.max(0, (top - rect.top) / rect.height)) : 0;
    let heading = null;
    for (const h of num.headings) { const he = h.el; if (!he) continue; if (he.getBoundingClientRect().top <= top + 4) heading = h.id; else break; }
    const max = sc.scrollHeight - sc.clientHeight;
    return { block: found, offset: Math.round(offset * 10000) / 10000, heading, fraction: max > 0 ? sc.scrollTop / max : 0 };
  }
  function setPosition(pos, { keep = true } = {}) {
    if (!pos) return;
    const sc = scroller();
    const kids = blockEls();
    let el = Number.isInteger(pos.block) ? kids[Math.min(pos.block, kids.length - 1)] : null;
    let offset = pos.offset || 0;
    if (!el && pos.heading) { el = root.querySelector('#' + cssEscape(pos.heading)); offset = 0; }
    if (el) {
      renderAround(el);
      const rect = el.getBoundingClientRect();
      sc.scrollTop += rect.top - viewTop(sc) + offset * rect.height;
    } else if (typeof pos.fraction === 'number') sc.scrollTop = pos.fraction * (sc.scrollHeight - sc.clientHeight);
    if (keep) pendingRestore = pos;
  }
  let pendingRestore = opts.position || null;
  const userScrolled = () => { pendingRestore = null; };
  root.addEventListener('touchstart', userScrolled, { passive: true });
  root.addEventListener('wheel', userScrolled, { passive: true });
  window.addEventListener('keydown', userScrolled);

  // ---------- math scheduling ----------
  const queue = r.mathQueue;
  const pendingByEl = new Map(queue.map((m) => [m.el, m]));
  for (const m of queue) { m.el.classList.add('stx-pending'); if (!m.display) m.el.textContent = m.src; }
  let mathMs = 0;
  const wideCheck = new Set();
  let wideRaf = 0;
  const scheduleWide = (m) => { if (!m.wrap) return; wideCheck.add(m.wrap); if (!wideRaf) wideRaf = requestAnimationFrame(runWide); };
  function runWide() {
    wideRaf = 0;
    for (const w of wideCheck) { const inner = w.firstElementChild; if (inner) w.classList.toggle('stx-wide', inner.scrollWidth > w.clientWidth + 2); }
    wideCheck.clear();
  }
  const renderOne = (m) => {
    if (m.done) return;
    const t = now();
    if (!m.display) m.el.textContent = '';
    r.renderMathEntry(m);
    m.el.classList.remove('stx-pending');
    pendingByEl.delete(m.el);
    if (io) io.unobserve(m.el);
    mathMs += now() - t;
    scheduleWide(m);
  };
  function renderAround(el) { // typeset everything in el (and the next screenful) right now
    const ms = el.querySelectorAll ? el.querySelectorAll('.stx-pending') : [];
    for (const e of ms) { const m = pendingByEl.get(e); if (m) renderOne(m); }
  }
  let io = null;
  let idleHandle = 0;
  let cursor = 0;
  let resolveReady;
  const ready = new Promise((res) => { resolveReady = res; });
  const finish = () => {
    syncWarnings();
    if (pendingRestore) setPosition(pendingRestore);
    stats.mathMs = Math.round(mathMs);
    stats.totalMs = Math.round(now() - t0);
    resolveReady(api);
  };
  const lazy = opts.lazy === undefined ? 'auto' : opts.lazy;
  const stats = { formulas: queue.length, buildMs: Math.round(buildMs), mathMs: 0, totalMs: 0, syncMath: 0 };
  if (lazy === false) {
    for (const m of queue) renderOne(m);
    stats.syncMath = queue.length;
  } else {
    // typeset synchronously around the starting position, within a time budget
    const kids = blockEls();
    const startBlock = opts.position && Number.isInteger(opts.position.block) ? Math.max(0, opts.position.block - 2) : 0;
    const budget = lazy === true ? 40 : 250;
    const tStart = now();
    for (let i = startBlock; i < kids.length && now() - tStart < budget; i++) renderAround(kids[i]);
    stats.syncMath = queue.filter((m) => m.done).length;
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver((entries) => {
        for (const en of entries) if (en.isIntersecting) { const m = pendingByEl.get(en.target); if (m) renderOne(m); }
      }, { rootMargin: '150% 0px 150% 0px' });
      for (const m of queue) if (!m.done) io.observe(m.el);
    }
    const step = (deadline) => {
      idleHandle = 0;
      const tEnd = now() + Math.max(8, Math.min(30, deadline && deadline.timeRemaining ? deadline.timeRemaining() : 12));
      while (cursor < queue.length && now() < tEnd) renderOne(queue[cursor++]);
      while (cursor < queue.length && queue[cursor].done) cursor++;
      if (pendingRestore) setPosition(pendingRestore);
      if (cursor < queue.length) idleHandle = idle(step); else finish();
    };
    if (queue.every((m) => m.done)) { /* all done */ } else idleHandle = idle(step);
  }
  if (opts.position) setPosition(opts.position);
  if (queue.every((m) => m.done)) Promise.resolve().then(finish);

  // keep the reading position across width changes (rotation, split view) and zoom
  let lastPos = null;
  let scrollRaf = 0;
  const onScroll = () => { if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; lastPos = getPosition(); }); };
  const scrollTarget = () => { const sc = scroller(); return sc === document.scrollingElement || sc === document.documentElement ? window : sc; };
  let scrollEl = null;
  const attachScroll = () => { scrollEl = scrollTarget(); scrollEl.addEventListener('scroll', onScroll, { passive: true }); };
  attachScroll();
  let lastWidth = 0;
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const w = root.clientWidth;
    if (w === lastWidth) return;
    const pos = lastPos; lastWidth = w;
    for (const m of queue) if (m.wrap && m.done) wideCheck.add(m.wrap);
    if (!wideRaf) wideRaf = requestAnimationFrame(runWide);
    if (pos) requestAnimationFrame(() => setPosition(pos, { keep: false }));
  }) : null;
  if (ro) ro.observe(root);

  // ---------- navigation: refs, footnotes, citations, back ----------
  const back = [];
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'stx-back';
  backBtn.textContent = '↩ Back';
  backBtn.hidden = true;
  if (opts.backButton !== false) overlay.appendChild(backBtn);
  backBtn.addEventListener('click', () => { const p = back.pop(); if (p) setPosition(p, { keep: false }); backBtn.hidden = !back.length; });
  function scrollToId(id, { remember = true } = {}) {
    const el = root.querySelector('#' + cssEscape(id));
    if (!el) return false;
    if (remember) { back.push(getPosition()); if (back.length > 50) back.shift(); backBtn.hidden = opts.backButton === false; }
    renderAround(el);
    el.scrollIntoView({ block: 'start' });
    el.classList.remove('stx-flash'); void el.offsetWidth; el.classList.add('stx-flash');
    if (opts.onNavigate) opts.onNavigate(id);
    root.dispatchEvent(new CustomEvent('stx-navigate', { bubbles: true, detail: { id } }));
    return true;
  }
  let sheet = null;
  function closeSheet() { if (sheet) { sheet.remove(); sheet = null; } }
  function showSheet(targetId, { goLabel } = {}) {
    const target = root.querySelector('#' + cssEscape(targetId));
    if (!target) return false;
    renderAround(target);
    closeSheet();
    sheet = document.createElement('div');
    sheet.className = 'stx-sheet';
    sheet.setAttribute('role', 'dialog');
    const bar = document.createElement('div'); bar.className = 'stx-sheet-bar';
    const go = document.createElement('button'); go.type = 'button'; go.className = 'stx-sheet-go'; go.textContent = goLabel || 'Go there';
    const x = document.createElement('button'); x.type = 'button'; x.className = 'stx-sheet-close'; x.textContent = '×'; x.setAttribute('aria-label', 'Close');
    bar.append(go, x);
    const body = document.createElement('div'); body.className = 'stx-sheet-body';
    const clone = target.cloneNode(true);
    clone.removeAttribute('id');
    for (const e of clone.querySelectorAll('[id]')) e.removeAttribute('id');
    clone.classList.remove('stx-flash');
    body.appendChild(clone);
    sheet.append(bar, body);
    overlay.appendChild(sheet);
    go.addEventListener('click', () => { closeSheet(); scrollToId(targetId); });
    x.addEventListener('click', closeSheet);
    return true;
  }
  // full-size picture viewer (block pictures): the image at max(natural size, 1.75 x screen width), pannable
  let viewer = null;
  function closeViewer() { if (viewer) { viewer.remove(); viewer = null; } }
  function openViewer(img) {
    closeSheet();
    closeViewer();
    viewer = document.createElement('div');
    viewer.className = 'stx-viewer';
    viewer.setAttribute('role', 'dialog');
    viewer.setAttribute('aria-label', 'Picture');
    const x = document.createElement('button'); x.type = 'button'; x.className = 'stx-viewer-close'; x.textContent = '×'; x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', closeViewer);
    const pane = document.createElement('div'); pane.className = 'stx-viewer-pane';
    const big = document.createElement('img');
    big.src = img.src; big.alt = img.alt; big.className = 'stx-viewer-img' + (img.classList.contains('stx-svg') ? ' stx-svg' : '');
    const natural = img.width || img.naturalWidth || 0;
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 390;
    big.style.width = Math.round(Math.min(4000, Math.max(natural, vw * 1.75))) + 'px';
    pane.appendChild(big);
    viewer.append(pane, x);
    overlay.appendChild(viewer);
    x.focus({ preventScroll: true });
  }

  const PREVIEW = /^(THM|EQ|FIG|TAB|ITEM|FN|BIB)-/;
  const onClick = (ev) => {
    if (viewer && viewer.contains(ev.target)) return;
    const zoom = ev.target.closest && ev.target.closest('.stx-zoomable');
    if (zoom && root.contains(zoom) && !zoom.closest('.stx-sheet')) { ev.preventDefault(); openViewer(zoom); return; }
    const a = ev.target.closest && ev.target.closest('a, button');
    if (sheet && !ev.target.closest('.stx-sheet')) { closeSheet(); if (!a) return; }
    if (!a || !root.contains(a)) return;
    const pop = a.dataset.stxPop;
    const ref = a.dataset.stxRef;
    const prefix = (opts.idPrefix || 'stx-');
    if (pop) { ev.preventDefault(); showSheet(pop, { goLabel: pop.startsWith(prefix + 'bib') ? 'Go to references' : 'Go to note' }); return; }
    if (ref) {
      ev.preventDefault();
      const kind = ref.slice(prefix.length).split('-')[0].toUpperCase() + '-';
      if (PREVIEW.test(kind) && !a.closest('.stx-sheet') && !a.closest('.stx-toc') && !a.closest('.stx-notes')) showSheet(ref);
      else { closeSheet(); scrollToId(ref); }
      return;
    }
    const href = a.getAttribute && a.getAttribute('href');
    if (href && href.startsWith('#')) { ev.preventDefault(); scrollToId(decodeURIComponent(href.slice(1))); }
  };
  root.addEventListener('click', onClick);
  const onKey = (e) => {
    if (e.key === 'Escape') { closeSheet(); closeViewer(); }
    else if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('stx-zoomable') && root.contains(e.target)) { e.preventDefault(); openViewer(e.target); }
  };
  window.addEventListener('keydown', onKey);

  function setScale(s) {
    const pos = getPosition();
    root.style.setProperty('--stx-scale', String(s));
    for (const m of queue) if (m.wrap && m.done) wideCheck.add(m.wrap);
    runWide();
    setPosition(pos, { keep: false });
  }
  function setNight(on) { root.classList.toggle('night', !!on); }
  function renderAllMath() { for (const m of queue) renderOne(m); finish(); return api; }
  function destroy() {
    if (idleHandle) cancelIdle(idleHandle);
    if (io) io.disconnect();
    if (ro) ro.disconnect();
    if (scrollEl) scrollEl.removeEventListener('scroll', onScroll);
    closeViewer();
    closeSheet();
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keydown', userScrolled);
    root.removeEventListener('click', onClick);
    for (const u of r.blobUrls) URL.revokeObjectURL(u);
    root.remove();
  }

  const api = {
    root,
    title: ast.titleText || (bundle.meta && bundle.meta.title) || '',
    headings: num.headings.map((h) => ({ id: h.id, level: h.level, number: h.num || '', title: inlineText(h.title) })),
    warnings,
    stats,
    ready,
    get mathErrors() { return r.mathErrors || []; },
    getPosition, setPosition: (p) => setPosition(p, { keep: false }), setScale, setNight, scrollToId, renderAllMath, destroy,
  };
  return api;
}

function cssEscape(s) {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/[^\w-]/g, (c) => '\\' + c);
}
