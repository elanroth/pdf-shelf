// Shelf Lean: render a Lean presentation (a shelf-lean bundle made by bin/shelflean_bundle.py from Verso or a plain
// Lean module) as reflowing text with tappable code. Public API, the same view shape as tex/shelftex.js:
//
//   renderShelfLean(bundle, container, opts) -> {
//     root, title, headings: [{id, level, number, title}], warnings: [{kind, name, count}], stats,
//     ready: Promise (maths typeset), getPosition(), setPosition(pos), setScale(s), setNight(on), scrollToId(id),
//     openStep(n), openHover(i), closeSheet(), destroy() }
//
// opts: { scale (1), night (false), position (from getPosition), scroller (element that scrolls; default: nearest
//         scrolling ancestor or the page), topInset (px or () => px: a bar overlaying the scroller's top),
//         idPrefix ('sll-'), header (true: title, byline and the Lean version above the text), math (true) }
//
// Security: the bundle is first copied through sanitize.js (allow-list). DOM is built with createElement and
// textContent only; class names come from fixed tables, never from the bundle; the only attributes set are
// class, id, role, aria-*, type, href (https or #anchor, checked twice), rel, target, lang, hidden, disabled and
// data-* numbers; styles go through the CSSOM (CSP style-src 'self' allows that).
import { sanitizeBundle, safeHref } from './sanitize.js';

export { sanitizeBundle };

const KIND_CLASS = { kw: 'sl-kw', c: 'sl-c', v: 'sl-v', s: 'sl-s', n: 'sl-n', t: 'sl-t', l: 'sl-l', o: 'sl-o', doc: 'sl-doc', cm: 'sl-cm', op: 'sl-op', p: 'sl-p', m: 'sl-m', sorry: 'sl-sorry', '': '' };
const HOVER_LABEL = { const: 'Constant', var: 'Variable', term: 'Term', kw: 'Syntax', opt: 'Option' };
const SEV_LABEL = { error: 'Error', warning: 'Warning', info: 'Output' };
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function renderShelfLean(bundle, container, opts = {}) {
  const t0 = now();
  if (typeof bundle === 'string') bundle = JSON.parse(bundle);
  const { doc, problems } = sanitizeBundle(bundle);
  const prefix = typeof opts.idPrefix === 'string' && /^[A-Za-z][\w-]*$/.test(opts.idPrefix) ? opts.idPrefix : 'sll-';
  const d = container.ownerDocument || document;
  const el = (tag, cls, text) => {
    const e = d.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  };

  const root = el('article', 'sl' + (opts.night ? ' night' : ''));
  root.setAttribute('lang', 'en');
  root.style.setProperty('--sl-scale', String(opts.scale || 1));

  const headings = [];
  const usedIds = new Set();
  const steps = [];            // step id -> {g, p, o, l, els:[], block}
  const groups = new Map();    // proof key -> [step ids sorted by o]
  const mathQueue = [];
  const stats = { blocks: 0, lines: 0, tokens: 0, steps: 0, proofs: 0, messages: 0, buildMs: 0, mathMs: 0, totalMs: 0 };

  // ---------- prose ----------
  function inlines(xs, parent) {
    for (const x of xs) {
      if (typeof x === 'string') { parent.appendChild(d.createTextNode(x)); continue; }
      switch (x.t) {
        case 'em': { const e = el('em'); inlines(x.c, e); parent.appendChild(e); break; }
        case 'b': { const e = el('strong'); inlines(x.c, e); parent.appendChild(e); break; }
        case 'code': parent.appendChild(el('code', 'sl-icode', x.s)); break;
        case 'math': { const e = el('span', x.d ? 'sl-math sl-math-d' : 'sl-math', x.s); mathQueue.push({ el: e, src: x.s, display: !!x.d }); parent.appendChild(e); break; }
        case 'a': {
          const href = safeHref(x.href);
          if (!href) { inlines(x.c, parent); break; }
          const a = el('a', 'sl-link');
          a.setAttribute('href', href.startsWith('#') ? '#' + prefix + href.slice(1) : href);
          if (!href.startsWith('#')) { a.setAttribute('rel', 'noopener noreferrer'); a.setAttribute('target', '_blank'); }
          inlines(x.c, a);
          parent.appendChild(a);
          break;
        }
        case 'fn': { const e = el('span', 'sl-fn'); e.appendChild(d.createTextNode(' (')); inlines(x.c, e); e.appendChild(d.createTextNode(')')); parent.appendChild(e); break; }
        case 'lean': { const e = el('code', 'sl-ilean'); codeInline(x.c, e); parent.appendChild(e); break; }
        default: break;
      }
    }
  }
  const plainText = (xs) => xs.map((x) => (typeof x === 'string' ? x : x.s !== undefined ? x.s : x.c ? plainText(x.c) : '')).join('');
  function slug(text) {
    let s = text.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'section';
    let id = prefix + s, i = 2;
    while (usedIds.has(id)) id = prefix + s + '-' + i++;
    usedIds.add(id);
    return id;
  }
  function blocks(xs, parent, depth = 0) {
    for (const b of xs) {
      const e = block(b, depth);
      if (e) parent.appendChild(e);
    }
  }
  function block(b, depth) {
    switch (b.t) {
      case 'h': {
        const e = el('h' + Math.min(6, b.n + 1), 'sl-h sl-h' + b.n);
        inlines(b.c, e);
        if (depth === 0) {
          e.id = slug(plainText(b.c));
          headings.push({ id: e.id, level: b.n, number: '', title: e.textContent, el: e });
        }
        return e;
      }
      case 'p': { const e = el('p', 'sl-para'); inlines(b.c, e); return e; }
      case 'ul': case 'ol': {
        const e = el(b.t, 'sl-list');
        if (b.t === 'ol' && b.start !== 1) e.setAttribute('start', String(b.start));
        for (const it of b.c) { const li = el('li'); blocks(it, li, depth + 1); e.appendChild(li); }
        return e;
      }
      case 'dl': {
        const e = el('dl', 'sl-dl');
        for (const it of b.c) { const dt = el('dt'); inlines(it.term, dt); const dd = el('dd'); blocks(it.desc, dd, depth + 1); e.append(dt, dd); }
        return e;
      }
      case 'quote': { const e = el('blockquote', 'sl-quote'); blocks(b.c, e, depth + 1); return e; }
      case 'doc': { const e = el('div', 'sl-docstring'); blocks(b.c, e, depth + 1); return e; }
      case 'pre': { const e = el('pre', 'sl-pre'); e.appendChild(el('code', null, b.s)); return e; }
      case 'math': { const e = el('div', 'sl-math sl-math-d', b.s); mathQueue.push({ el: e, src: b.s, display: true }); return e; }
      case 'lean': return codeBlock(b.c, depth);
      case 'out': return messageBox({ sev: b.sev, c: [b.s] });
      case 'hr': return el('hr', 'sl-hr');
      default: return null;
    }
  }

  // ---------- code ----------
  // Flatten a code tree into lines of leaves; each leaf remembers the chain of tactic/message wrappers around it,
  // so every line can be its own block (hanging indent when it wraps) while a tactic or message spanning several
  // lines stays one thing to tap.
  function flatten(xs, chain, lines, ctx) {
    for (const x of xs) {
      if (typeof x === 'string') {
        const parts = x.split('\n');
        parts.forEach((part, i) => {
          if (i > 0) lines.push({ leaves: [], msgs: [], mark: null });
          if (part) lines[lines.length - 1].leaves.push({ text: part, chain });
        });
      } else if (x.t === 'tac') {
        const id = steps.length;
        const st = { id, g: x.g, p: x.p, o: x.o, l: x.l, els: [], key: ctx.block + ':' + x.p };
        steps.push(st);
        if (!groups.has(st.key)) groups.set(st.key, []);
        groups.get(st.key).push(id);
        flatten(x.c, chain.concat([{ kind: 'tac', step: id, node: x }]), lines, ctx);
        lines[lines.length - 1].mark = id; // last tactic to finish on this line: its state is the line's end state
      } else if (x.t === 'msg') {
        const wrap = { kind: 'msg', sev: worst(x.m), node: x };
        flatten(x.c, chain.concat([wrap]), lines, ctx);
        lines[lines.length - 1].msgs.push(...x.m);
      } else {
        lines[lines.length - 1].leaves.push({ tok: x, chain });
      }
    }
  }
  const worst = (ms) => (ms.some((m) => m.sev === 'error') ? 'error' : ms.some((m) => m.sev === 'warning') ? 'warning' : 'info');
  let blockNo = 0;
  function codeBlock(xs, depth, inGoal = false) {
    const box = el('div', inGoal ? 'sl-code sl-code-goal' : 'sl-code');
    const lines = [{ leaves: [], msgs: [], mark: null }];
    flatten(xs, [], lines, { block: blockNo++ });
    const blank = (l) => !l.msgs.length && l.mark === null && l.leaves.every((f) => f.text !== undefined && !f.text.trim());
    while (lines.length > 1 && blank(lines[lines.length - 1])) lines.pop();
    while (lines.length > 1 && blank(lines[0])) lines.shift();
    for (const line of lines) {
      const ln = el('div', 'sl-ln');
      stats.lines++;
      // leading spaces become the indent; wrapped continuation lines hang further in
      let indent = 0;
      if (line.leaves.length && line.leaves[0].text !== undefined) {
        const m = /^ */.exec(line.leaves[0].text)[0].length;
        indent = m;
        line.leaves[0] = { ...line.leaves[0], text: line.leaves[0].text.slice(m) };
      }
      if (indent) ln.style.setProperty('--ind', String(indent));
      const stack = []; // [{w, e}]
      for (const leaf of line.leaves) {
        // close wrappers not in this leaf's chain, open the missing ones
        let k = 0;
        while (k < stack.length && k < leaf.chain.length && stack[k].w === leaf.chain[k]) k++;
        stack.length = k;
        for (let j = k; j < leaf.chain.length; j++) {
          const w = leaf.chain[j];
          let e;
          if (w.kind === 'tac') {
            e = el('span', 'sl-tac');
            e.dataset.step = String(w.step);
            e.setAttribute('role', 'button');
            steps[w.step].els.push(e);
          } else {
            e = el('span', 'sl-msgspan sl-sev-' + w.sev);
          }
          (stack.length ? stack[stack.length - 1].e : ln).appendChild(e);
          stack.push({ w, e });
        }
        const parent = stack.length ? stack[stack.length - 1].e : ln;
        if (leaf.text !== undefined) { if (leaf.text) parent.appendChild(d.createTextNode(leaf.text)); continue; }
        parent.appendChild(token(leaf.tok));
      }
      if (!ln.firstChild) ln.appendChild(d.createTextNode('​'));
      if (line.mark !== null && !inGoal) {
        const b = el('button', 'sl-mark', '⊢');
        b.type = 'button';
        b.dataset.step = String(line.mark);
        b.setAttribute('aria-label', 'Proof state');
        ln.appendChild(b);
      }
      box.appendChild(ln);
      for (const m of line.msgs) { box.appendChild(messageBox(m)); stats.messages++; }
    }
    return box;
  }
  function token(t) {
    const cls = ['sl-tk', KIND_CLASS[t.k] || ''];
    if (t.def) cls.push('sl-def');
    const e = el('span', cls.filter(Boolean).join(' '), t.s);
    stats.tokens++;
    if (t.h !== undefined && doc.hovers[t.h]) {
      e.dataset.h = String(t.h);
      e.setAttribute('role', 'button');
      e.classList.add('sl-hov');
    }
    return e;
  }
  function codeInline(xs, parent) { // inline Lean in prose and in signatures: tokens keep hovers, no stepping
    for (const x of xs) {
      if (typeof x === 'string') parent.appendChild(d.createTextNode(x));
      else if (x.t === 'tac' || x.t === 'msg') codeInline(x.c, parent);
      else parent.appendChild(token(x));
    }
  }
  function messageBox(m) {
    const box = el('div', 'sl-msg sl-sev-' + m.sev);
    box.setAttribute('role', 'note');
    box.appendChild(el('span', 'sl-msg-label', SEV_LABEL[m.sev] || 'Message'));
    const body = el('div', 'sl-msg-body');
    for (const p of m.c) {
      if (typeof p === 'string') body.appendChild(d.createTextNode(p));
      else if (p.t === 'code') { const c = el('span', 'sl-msg-code'); codeInline(p.c, c); body.appendChild(c); }
      else if (p.t === 'goal') body.appendChild(goalView(p.g, null));
    }
    box.appendChild(body);
    return box;
  }

  // ---------- proof states ----------
  const codeKey = (xs) => JSON.stringify(xs);
  // A goal: hypotheses as `name : type` rows, then the turnstile. With a previous state (stepping), new or changed
  // rows are marked; when there are many hypotheses, the unchanged ones fold behind one button (opts.fold).
  let showAllHyps = false;
  const FOLD_AT = 6;
  function goalView(g, prev, { fold = false } = {}) {
    const box = el('div', 'sl-goal');
    if (g.name) { const c = el('div', 'sl-case'); c.appendChild(el('span', 'sl-case-k', 'case')); c.appendChild(el('code', 'sl-case-n', g.name)); box.appendChild(c); }
    const prevHyps = new Map();
    if (prev) for (const h of prev.hyps) for (const n of h.n) prevHyps.set(n, codeKey(h.t));
    if (g.hyps.length) {
      const hy = el('div', 'sl-hyps');
      const rows = g.hyps.map((h) => ({ h, changed: !!prev && h.n.some((n) => prevHyps.get(n) !== codeKey(h.t)) }));
      const folding = fold && prev && !showAllHyps && rows.length > FOLD_AT && rows.some((r) => !r.changed);
      const hidden = folding ? rows.filter((r) => !r.changed).length : 0;
      if (hidden) {
        const b = el('button', 'sl-unfold', `${hidden} unchanged hypothes${hidden === 1 ? 'is' : 'es'}`);
        b.type = 'button';
        b.dataset.act = 'unfold';
        hy.appendChild(b);
      }
      for (const { h, changed } of rows) {
        if (folding && !changed) continue;
        const row = el('div', 'sl-hyp');
        if (changed) { row.classList.add('sl-changed'); row.setAttribute('aria-label', 'new or changed'); }
        row.appendChild(el('span', 'sl-hyp-n', h.n.join(' ')));
        row.appendChild(el('span', 'sl-hyp-colon', ':'));
        const t = el('span', 'sl-hyp-t'); codeInline(h.t, t); row.appendChild(t);
        hy.appendChild(row);
      }
      box.appendChild(hy);
    }
    const concl = el('div', 'sl-concl');
    if (prev && codeKey(prev.c) !== codeKey(g.c)) concl.classList.add('sl-changed');
    concl.appendChild(el('span', 'sl-turnstile', '⊢'));
    const t = el('span', 'sl-concl-t'); codeInline(g.c, t); concl.appendChild(t);
    box.appendChild(concl);
    return box;
  }

  // ---------- build ----------
  if (opts.header !== false) {
    const head = el('header', 'sl-head');
    head.appendChild(el('p', 'sl-kicker', doc.meta.kind === 'module' ? 'Lean module' : 'Lean presentation'));
    head.appendChild(el('h1', 'sl-title', doc.meta.title || 'Untitled'));
    if (doc.meta.authors && doc.meta.authors.length) head.appendChild(el('p', 'sl-byline', doc.meta.authors.join(', ')));
    const facts = [];
    if (doc.meta.toolchain) facts.push('Lean ' + doc.meta.toolchain.replace(/^v/, ''));
    if (doc.meta.verso) facts.push('Verso ' + doc.meta.verso);
    if (doc.meta.module) facts.push(doc.meta.module);
    if (facts.length) head.appendChild(el('p', 'sl-facts', facts.join(' · ')));
    root.appendChild(head);
  }
  blocks(doc.body, root);
  stats.blocks = doc.body.length;
  for (const ids of groups.values()) ids.sort((a, b) => steps[a].o - steps[b].o || a - b);
  stats.steps = steps.length;
  stats.proofs = groups.size;
  const overlay = el('div', 'sl-overlay');
  overlay.dataset.slOverlay = '';
  root.appendChild(overlay);
  container.textContent = '';
  container.appendChild(root);
  stats.buildMs = Math.round(now() - t0);

  const warnings = problems.map((p) => ({ kind: 'sanitized', name: p.kind, count: p.count }));

  // ---------- scrolling & positions (as in shelftex.js) ----------
  const scroller = () => {
    if (opts.scroller) return opts.scroller;
    for (let e = root.parentElement; e && e !== d.body && e !== d.documentElement; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight) return e;
    }
    return d.scrollingElement || d.documentElement;
  };
  const isPage = (sc) => sc === d.scrollingElement || sc === d.documentElement;
  const inset = () => Number(typeof opts.topInset === 'function' ? opts.topInset() : opts.topInset) || 0;
  const viewTop = (sc) => (isPage(sc) ? 0 : sc.getBoundingClientRect().top) + inset();
  const viewBottom = (sc) => (isPage(sc) ? window.innerHeight : sc.getBoundingClientRect().bottom);
  const blockEls = () => Array.prototype.filter.call(root.children, (e) => !e.hasAttribute('data-sl-overlay'));
  function getPosition() {
    const sc = scroller(); const top = viewTop(sc) + 1;
    const kids = blockEls();
    let lo = 0, hi = kids.length - 1, found = kids.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (kids[mid].getBoundingClientRect().bottom > top) { found = mid; hi = mid - 1; } else lo = mid + 1;
    }
    const e = kids[found];
    if (!e) return { block: 0, offset: 0, heading: null, fraction: 0 };
    const r = e.getBoundingClientRect();
    const offset = r.height > 0 ? Math.min(1, Math.max(0, (top - r.top) / r.height)) : 0;
    let heading = null;
    for (const h of headings) { if (h.el.getBoundingClientRect().top <= top + 4) heading = h.id; else break; }
    const max = sc.scrollHeight - sc.clientHeight;
    return { block: found, offset: Math.round(offset * 10000) / 10000, heading, fraction: max > 0 ? sc.scrollTop / max : 0 };
  }
  function setPosition(pos) {
    if (!pos) return;
    const sc = scroller();
    const kids = blockEls();
    let e = Number.isInteger(pos.block) ? kids[Math.min(Math.max(0, pos.block), kids.length - 1)] : null;
    let offset = Number(pos.offset) || 0;
    if (!e && typeof pos.heading === 'string') { e = headings.find((h) => h.id === pos.heading)?.el || null; offset = 0; }
    if (e) { const r = e.getBoundingClientRect(); sc.scrollTop += r.top - viewTop(sc) + offset * r.height; }
    else if (typeof pos.fraction === 'number') sc.scrollTop = pos.fraction * (sc.scrollHeight - sc.clientHeight);
  }
  function scrollToId(id) {
    const h = headings.find((x) => x.id === id);
    const e = h ? h.el : null;
    if (!e) return false;
    const sc = scroller();
    sc.scrollTop += e.getBoundingClientRect().top - viewTop(sc) - 8;
    return true;
  }

  // ---------- the sheet: hovers and proof states ----------
  let sheet = null, current = null;
  function clearCurrent() {
    if (current !== null) for (const e of steps[current].els) e.classList.remove('sl-cur');
    current = null;
  }
  function closeSheet() {
    if (sheet) { sheet.remove(); sheet = null; }
    clearCurrent();
  }
  function makeSheet(label, kind) {
    if (sheet) sheet.remove();
    sheet = el('div', 'sl-sheet sl-sheet-' + kind);
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', label);
    const bar = el('div', 'sl-sheet-bar');
    const title = el('span', 'sl-sheet-kicker', label);
    const x = el('button', 'sl-sheet-close', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.dataset.act = 'close';
    bar.append(title, x);
    const body = el('div', 'sl-sheet-body');
    sheet.append(bar, body);
    overlay.appendChild(sheet);
    return { bar, title, body };
  }
  function openHover(i, fromEl) {
    const h = doc.hovers[i];
    if (!h) return false;
    clearCurrent();
    const { body } = makeSheet(HOVER_LABEL[h.k] || 'Term', 'hover');
    if (h.n && h.k !== 'var') body.appendChild(el('div', 'sl-hv-name', h.n));
    if (h.sig) { const s = el('div', 'sl-hv-sig'); s.appendChild(el('code', null, h.sig)); body.appendChild(s); }
    if (h.doc && h.doc.length) { const dd = el('div', 'sl-hv-doc'); blocks(h.doc, dd, 1); body.appendChild(dd); typesetSoon(dd); }
    else if (!h.sig) body.appendChild(el('p', 'sl-hv-none', 'No documentation.'));
    const tac = fromEl && fromEl.closest ? fromEl.closest('.sl-tac') : null;
    if (tac && root.contains(tac)) {
      const b = el('button', 'sl-hv-state', 'Proof state here');
      b.type = 'button';
      b.dataset.act = 'step';
      b.dataset.step = tac.dataset.step;
      body.appendChild(b);
    }
    return true;
  }
  function openStep(id, { scroll = true } = {}) {
    const st = steps[id];
    if (!st) return false;
    const ids = groups.get(st.key) || [id];
    const pos = ids.indexOf(id);
    const prevSt = pos > 0 ? steps[ids[pos - 1]] : null;
    const { title, body } = makeSheet('Proof state', 'step');
    title.textContent = '';
    title.appendChild(el('span', null, 'Proof state'));
    title.appendChild(el('span', 'sl-step-count', ` · step ${pos + 1} of ${ids.length}`));
    clearCurrent();
    current = id;
    for (const e of st.els) e.classList.add('sl-cur');
    const what = el('div', 'sl-step-what');
    if (!st.l) what.appendChild(el('span', null, 'Start of the proof'));
    else if (st.l.startsWith('case ')) { what.appendChild(el('span', null, 'Entering ')); what.appendChild(el('code', null, st.l)); }
    else { what.appendChild(el('span', null, 'After ')); what.appendChild(el('code', null, st.l)); }
    body.appendChild(what);
    const goals = doc.goals[st.g] || [];
    const prevGoals = prevSt ? doc.goals[prevSt.g] || [] : null;
    if (!goals.length) {
      const done = el('div', 'sl-done');
      done.appendChild(el('span', 'sl-done-mark', '∎'));
      done.appendChild(el('span', null, pos === ids.length - 1 ? 'No goals left: the proof is complete.' : 'No goals left here.'));
      body.appendChild(done);
    } else {
      if (goals.length > 1) body.appendChild(el('div', 'sl-ngoals', `${goals.length} goals`));
      goals.forEach((g, i) => {
        const match = prevGoals ? (prevGoals.find((p) => p.name && p.name === g.name) || prevGoals[i] || prevGoals[0]) : null;
        body.appendChild(goalView(g, match || null, { fold: true }));
      });
    }
    const kw = st.l && st.els[0] && st.els[0].querySelector ? st.els[0].querySelector('.sl-kw[data-h]') : null;
    if (kw) {
      const about = el('button', 'sl-about');
      about.type = 'button';
      about.dataset.act = 'hover';
      about.dataset.h = kw.dataset.h;
      about.appendChild(d.createTextNode('About '));
      about.appendChild(el('code', null, kw.textContent));
      body.appendChild(about);
    }
    const nav = el('div', 'sl-step-nav');
    const prev = el('button', 'sl-step-prev', '‹ Previous');
    prev.type = 'button'; prev.dataset.act = 'prev'; prev.disabled = pos <= 0;
    const next = el('button', 'sl-step-next', 'Next ›');
    next.type = 'button'; next.dataset.act = 'next'; next.disabled = pos >= ids.length - 1;
    nav.append(prev, next);
    sheet.appendChild(nav);
    if (scroll) keepVisible(st.els[0]);
    return true;
  }
  // scroll so the current tactic sits in the free space above the sheet
  function keepVisible(e) {
    if (!e || !sheet) return;
    const sc = scroller();
    const r = e.getBoundingClientRect();
    const top = viewTop(sc) + 8;
    const sheetTop = sheet.getBoundingClientRect().top || viewBottom(sc);
    const bottom = Math.min(viewBottom(sc), sheetTop) - 12;
    if (r.top >= top && r.bottom <= bottom) return;
    const target = top + Math.max(0, (bottom - top) * 0.3);
    sc.scrollTop += r.top - target;
  }
  function stepBy(delta) {
    if (current === null) return;
    const st = steps[current];
    const ids = groups.get(st.key);
    const i = ids.indexOf(current) + delta;
    if (i >= 0 && i < ids.length) openStep(ids[i]);
  }

  const onClick = (ev) => {
    const t = ev.target;
    if (!t || !t.closest) return;
    const act = t.closest('[data-act]');
    if (act && sheet && sheet.contains(act)) {
      ev.preventDefault();
      const a = act.dataset.act;
      if (a === 'close') closeSheet();
      else if (a === 'prev') stepBy(-1);
      else if (a === 'next') stepBy(1);
      else if (a === 'step') openStep(Number(act.dataset.step));
      else if (a === 'hover') openHover(Number(act.dataset.h), null);
      else if (a === 'unfold') { showAllHyps = true; if (current !== null) openStep(current, { scroll: false }); }
      return;
    }
    if (sheet && sheet.contains(t)) {
      const hv = t.closest('[data-h]');
      if (hv) { ev.preventDefault(); openHover(Number(hv.dataset.h), null); }
      return;
    }
    const mark = t.closest('.sl-mark');
    if (mark && root.contains(mark)) { ev.preventDefault(); openStep(Number(mark.dataset.step)); return; }
    const hv = t.closest('[data-h]');
    const tac = t.closest('.sl-tac');
    // a name opens its type; a tactic keyword (rw, show, induction…) opens the proof state, its docs one tap further
    if (hv && root.contains(hv) && !(tac && hv.classList.contains('sl-kw'))) { ev.preventDefault(); openHover(Number(hv.dataset.h), hv); return; }
    if (tac && root.contains(tac)) { ev.preventDefault(); openStep(Number(tac.dataset.step)); return; }
    const a = t.closest('a[href^="#"]');
    if (a && root.contains(a)) { ev.preventDefault(); closeSheet(); scrollToId(a.getAttribute('href').slice(1)); return; }
    if (sheet) closeSheet();
  };
  root.addEventListener('click', onClick);
  const onKey = (e) => {
    if (!sheet) return;
    if (e.key === 'Escape') closeSheet();
    else if (current !== null && (e.key === 'ArrowRight' || e.key === 'ArrowDown')) { e.preventDefault(); stepBy(1); }
    else if (current !== null && (e.key === 'ArrowLeft' || e.key === 'ArrowUp')) { e.preventDefault(); stepBy(-1); }
  };
  window.addEventListener('keydown', onKey);

  // ---------- maths (KaTeX, loaded on demand; source shown if it cannot load) ----------
  let katexP = null;
  const loadKatex = () => {
    if (!katexP) {
      katexP = Promise.all([import('../vendor/katex/katex.mjs'), import('../tex/katex-csp.js')])
        .then(([k, c]) => ({ katex: k.default || k, render: c.renderKatexCsp }))
        .catch(() => null);
    }
    return katexP;
  };
  async function typeset(queue) {
    if (opts.math === false || !queue.length) return;
    const t = now();
    const k = await loadKatex();
    if (!k) return;
    for (const m of queue) {
      if (m.done) continue;
      m.done = true;
      try {
        m.el.textContent = '';
        k.render(k.katex, m.src, m.el, { displayMode: m.display, throwOnError: false, trust: false, strict: 'ignore', output: 'html' });
        m.el.classList.add('sl-math-ok');
      } catch { m.el.textContent = m.src; }
    }
    stats.mathMs += Math.round(now() - t);
  }
  function typesetSoon(container2) { // maths inside hover docstrings
    const q = [];
    for (const e of container2.querySelectorAll('.sl-math')) q.push({ el: e, src: e.textContent, display: e.classList.contains('sl-math-d') });
    typeset(q);
  }

  // keep the reading position across width changes
  let lastPos = null, scrollRaf = 0, lastWidth = 0;
  const onScroll = () => { if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; lastPos = getPosition(); }); };
  const scrollTarget = () => { const sc = scroller(); return isPage(sc) ? window : sc; };
  const scrollEl = scrollTarget();
  scrollEl.addEventListener('scroll', onScroll, { passive: true });
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const w = root.clientWidth;
    if (w === lastWidth) return;
    const pos = lastPos; lastWidth = w;
    if (pos) requestAnimationFrame(() => setPosition(pos));
  }) : null;
  if (ro) ro.observe(root);

  function setScale(s) {
    const pos = getPosition();
    root.style.setProperty('--sl-scale', String(s));
    setPosition(pos);
    if (current !== null) keepVisible(steps[current].els[0]);
  }
  function setNight(on) { root.classList.toggle('night', !!on); }
  function destroy() {
    closeSheet();
    root.removeEventListener('click', onClick);
    window.removeEventListener('keydown', onKey);
    scrollEl.removeEventListener('scroll', onScroll);
    if (ro) ro.disconnect();
    root.remove();
  }

  if (opts.position) setPosition(opts.position);
  const api = {
    root,
    title: doc.meta.title || '',
    meta: doc.meta,
    headings: headings.map((h) => ({ id: h.id, level: h.level, number: h.number, title: h.title })),
    warnings,
    stats,
    ready: null,
    getPosition, setPosition, setScale, setNight, scrollToId,
    openStep: (n) => openStep(n), openHover: (i) => openHover(i, null), closeSheet,
    get steps() { return steps.map((s) => ({ id: s.id, proof: s.key, order: s.o, label: s.l, goals: s.g })); },
    destroy,
  };
  api.ready = typeset(mathQueue).then(() => {
    stats.totalMs = Math.round(now() - t0);
    if (opts.position) setPosition(opts.position);
    return api;
  });
  return api;
}
