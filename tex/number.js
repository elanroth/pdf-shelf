// Numbering pass (pure, no DOM): sections, theorems, equations, figures, tables, footnotes, enumerate items,
// bibliography. Annotates AST nodes in place (node.num, node.id, ...) and returns the label table.
import { detok } from './lexer.js';

export const alph = (n) => (n >= 1 ? alph(Math.floor((n - 1) / 26)) + String.fromCharCode(97 + ((n - 1) % 26)) : '');
export const Alph = (n) => alph(n).toUpperCase();
export function roman(n) {
  if (n <= 0 || n >= 4000) return String(n);
  const t = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let s = ''; for (const [v, r] of t) while (n >= v) { s += r; n -= v; } return s;
}
const FMT = { arabic: String, alph, Alph, roman, Roman: (n) => roman(n).toUpperCase(), fnsymbol: (n) => ['*', '†', '‡', '§', '¶', '‖', '**', '††', '‡‡'][n - 1] || String(n) };

const SECTION_LEVELS = ['part', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const SECNUMDEPTH = 3;

// Enumerate label formats: returns { label(n), ref(n, parentRef), start }
export function enumFormat(opt, depth) {
  const defaults = [
    { fmt: 'arabic', tpl: ['', '.'] }, { fmt: 'alph', tpl: ['(', ')'] }, { fmt: 'roman', tpl: ['', '.'] }, { fmt: 'Alph', tpl: ['', '.'] }];
  const d = defaults[Math.min(depth, 4) - 1] || defaults[0];
  let start = 1;
  let resume = false;
  let label = (n) => d.tpl[0] + FMT[d.fmt](n) + d.tpl[1];
  let ref = (n, parent) => (depth === 1 ? FMT[d.fmt](n) : (parent || '') + FMT[d.fmt](n));
  if (opt != null && opt.trim()) {
    const o = opt.trim();
    if (/=|^(nosep|noitemsep|resume\*?|wide|nolistsep|leftmargin|topsep|itemsep|start)\b/.test(o)) {
      // enumitem key=value list
      const kv = splitKV(o);
      if (kv.start) start = parseInt(kv.start, 10) || 1;
      if ('resume' in kv || 'resume*' in kv) resume = true;
      if (kv.label) {
        const L = kv.label.replace(/^\{|\}$/g, '');
        label = (n) => enumitemLabel(L, n);
        ref = kv.ref ? (n) => enumitemLabel(kv.ref.replace(/^\{|\}$/g, ''), n) : label;
      }
    } else {
      // enumerate package template: unbraced A a i I 1 are the counter
      const parts = []; let fmt = null; let depthB = 0; let buf = '';
      for (const c of o.replace(/\\/g, '')) {
        if (c === '{') { depthB++; continue; }
        if (c === '}') { depthB--; continue; }
        const f = depthB === 0 ? { A: 'Alph', a: 'alph', i: 'roman', I: 'Roman', 1: 'arabic' }[c] : null;
        if (f) { parts.push(buf); buf = ''; parts.push({ f }); fmt = f; } else buf += c;
      }
      parts.push(buf);
      if (fmt) {
        label = (n) => parts.map((p) => (typeof p === 'string' ? p : FMT[p.f](n))).join('');
        ref = (n, parent) => (depth === 1 ? '' : parent || '') + FMT[fmt](n);
      } else { label = () => o; ref = () => o; }
    }
  }
  return { label, ref, start, resume };
}
function enumitemLabel(L, n) {
  return L.replace(/\\(arabic|alph|Alph|roman|Roman)\*?/g, (m, f) => FMT[f](n))
    .replace(/\\textup\{([^}]*)\}|\\textbf\{([^}]*)\}|\\emph\{([^}]*)\}|\\textit\{([^}]*)\}/g, (m, a, b, c, d) => a || b || c || d || '')
    .replace(/[{}]/g, '').replace(/\\[a-zA-Z]+\s*/g, '').replace(/~/g, '\u00a0').trim();
}
function splitKV(s) {
  const out = {}; let depth = 0; let cur = '';
  const push = () => { const i = cur.indexOf('='); if (cur.trim()) { if (i < 0) out[cur.trim()] = true; else out[cur.slice(0, i).trim()] = cur.slice(i + 1).trim(); } cur = ''; };
  for (const c of s) { if (c === '{') depth++; if (c === '}') depth--; if (c === ',' && depth === 0) push(); else cur += c; }
  push();
  return out;
}

const KIND_NAMES = {
  part: ['part', 'Part'], section: ['section', 'Section'], subsection: ['section', 'Section'],
  subsubsection: ['section', 'Section'], paragraph: ['paragraph', 'Paragraph'], appendix: ['appendix', 'Appendix'],
  equation: ['eq.', 'Equation'], figure: ['fig.', 'Figure'], table: ['table', 'Table'], item: ['item', 'Item'],
  footnote: ['footnote', 'Footnote'],
};

export function numberShelfTex(ast, opts = {}) {
  const prefix = opts.idPrefix || 'stx-';
  const counters = Object.create(null);
  const within = { subsection: 'section', subsubsection: 'subsection', paragraph: 'subsubsection', subparagraph: 'paragraph', ...ast.counterWithin };
  const theorems = ast.theorems;
  for (const [name, th] of Object.entries(theorems)) {
    if (!th.numbered) continue;
    if (theorems[th.counter] && theorems[th.counter] !== th && th.counter !== name) th.counter = theorems[th.counter].counter || th.counter;
    if (th.within) within[th.counter] = theorems[th.within] && theorems[th.within].counter ? theorems[th.within].counter : th.within;
  }
  // shared counters inherit the "within" of the counter they share
  for (const th of Object.values(theorems)) if (th.numbered && !th.within && within[th.counter] === undefined) { /* top-level */ }
  let appendix = false;
  const display = (c) => {
    const v = counters[c] || 0;
    if (c === 'section' && appendix) return Alph(v);
    const w = within[c];
    return w ? display(w) + '.' + v : String(v);
  };
  const step = (c) => {
    counters[c] = (counters[c] || 0) + 1;
    const reset = (p) => { for (const [k, w] of Object.entries(within)) if (w === p && counters[k]) { counters[k] = 0; reset(k); } };
    reset(c);
  };
  const ids = new Set();
  let anon = 0;
  const mkId = (kind, num) => {
    const base = prefix + kind + '-' + (num ? String(num).replace(/[^\w.-]+/g, '_') : 'u' + ++anon);
    let id = base, k = 2;
    while (ids.has(id)) id = base + '-' + k++;
    ids.add(id);
    return id;
  };
  const labels = Object.create(null);
  const headings = [];
  const footnotes = [];
  const bib = Object.create(null);
  let bibN = 0;
  let target = null; // last \refstepcounter: {num, id, kind, name, title}
  const setLabel = (key, t) => { if (!key) return; labels[key] = t ? { ...t } : { num: '', id: null, kind: 'none' }; };
  let enumDepth = 0;
  const enumState = []; // for resume
  const stats = { equations: 0, theorems: 0, figures: 0, tables: 0, footnotes: 0 };

  // A picture the bundler lowered (\shelfasset) may have used equation numbers (asset.equations) and held \labels
  // (asset.labels: {key: number as LaTeX printed it}): step our counter and point those labels at the picture.
  const assets = opts.assets || (opts.bundle && opts.bundle.assets) || {};
  const lowered = (it) => {
    if (!it.asset) return;
    const a = assets[it.key] || assets[String(it.key).replace(/^\.\//, '')];
    if (!a) return;
    const n = Math.min(500, Math.max(0, Math.floor(Number(a.equations) || 0)));
    const labs = a.labels && typeof a.labels === 'object' ? Object.entries(a.labels) : [];
    if (!n && !labs.length) return;
    it.id = mkId('eq', '');
    const eqNums = new Set();
    for (let i = 0; i < n; i++) { step('equation'); eqNums.add(display('equation')); stats.equations++; }
    const outer = target;
    if (n) target = { num: display('equation'), id: it.id, kind: 'equation' };
    for (const [key, v] of labs) {
      const num = String(v);
      if (!eqNums.has(num) && outer && outer.num === num) setLabel(key, outer); // e.g. the figure around it
      else setLabel(key, { num, id: it.id, kind: 'equation' });
    }
  };
  const walkInline = (items) => { for (const it of items || []) inline(it); };
  const inline = (it) => {
    switch (it.type) {
      case 'label': setLabel(it.key, target); it.target = target ? target.id : null; break;
      case 'group': case 'unknown': case 'link': walkInline(it.children); break;
      case 'footnote': {
        if (it.textOnly) { walkInline(it.children); footnotes.push(it); it.num = it.mark || String(counters.footnote || 0); it.id = mkId('fn', it.num); break; }
        if (it.mark) it.num = it.mark;
        else if (it.thanks) { step('thanks'); it.num = FMT.fnsymbol(counters.thanks); }
        else { step('footnote'); it.num = String(counters.footnote); }
        it.id = mkId('fn', it.num);
        stats.footnotes++;
        footnotes.push(it);
        target = { num: it.num, id: it.id, kind: 'footnote' };
        walkInline(it.children);
        break;
      }
      case 'footnotemark': if (!it.mark) { step('footnote'); it.num = String(counters.footnote); } else it.num = it.mark; break;
      case 'bibitem': {
        bibN++;
        it.num = it.labelText || String(bibN);
        it.id = mkId('bib', it.key || bibN);
        bib[it.key] = { num: it.num, id: it.id, node: it };
        break;
      }
      case 'setcounter': {
        const v = it.add ? (counters[it.name] || 0) + it.value : it.value;
        counters[it.name] = v;
        break;
      }
      case 'math': break;
      case 'img': lowered(it); break;
      default: if (it.children) walkInline(it.children);
    }
  };
  const blocks = (bs) => { for (const b of bs || []) block(b); };
  const block = (b) => {
    switch (b.type) {
      case 'p': case 'marks':
        if (b.runin) block(b.runin);
        walkInline(b.children); break;
      case 'heading': {
        const name = SECTION_LEVELS[b.level] || 'subparagraph';
        const numbered = !b.star && b.level >= 1 && b.level <= SECNUMDEPTH;
        if (numbered) { step(name); b.num = display(name); } else b.num = null;
        b.id = mkId(b.level <= 1 ? 'sec' : 'sub', b.num || '');
        b.kind = appendix && b.level === 1 ? 'appendix' : name;
        if (numbered) target = { num: b.num, id: b.id, kind: b.kind, title: b.title };
        headings.push(b);
        walkInline(b.title);
        break;
      }
      case 'appendix': appendix = true; counters.section = 0; for (const k of Object.keys(counters)) if (within[k] === 'section') counters[k] = 0; break;
      case 'theorem': {
        const th = theorems[b.env];
        b.name = th ? th.title : b.env;
        b.style = th ? th.style : null;
        if (th && th.numbered) {
          step(th.counter);
          b.num = display(th.counter);
          b.id = mkId('thm', b.num);
          target = { num: b.num, id: b.id, kind: 'theorem', name: th.title, title: b.title };
          stats.theorems++;
        } else b.id = mkId('thm', '');
        walkInline(b.title);
        blocks(b.children);
        break;
      }
      case 'proof': walkInline(b.title); blocks(b.children); break;
      case 'display': {
        b.id = mkId('eq', '');
        for (const r of b.rows) {
          if (r.numbered) {
            if (r.tag) r.num = tagText(r.tag);
            else { step('equation'); r.num = display('equation'); stats.equations++; }
            r.id = b.id;
            const t = { num: r.num, id: b.id, kind: 'equation' };
            target = t;
            for (const l of r.labels) setLabel(l, t);
          } else {
            if (r.tag) r.num = tagText(r.tag);
            for (const l of r.labels) setLabel(l, r.tag ? { num: r.num, id: b.id, kind: 'equation' } : target);
          }
        }
        break;
      }
      case 'opaque': for (const l of b.labels || []) setLabel(l, target); break;
      case 'list': {
        const isEnum = b.kind === 'enumerate';
        if (isEnum) enumDepth++;
        const fmt = isEnum ? enumFormat(b.opt, enumDepth) : null;
        let n = 0;
        if (isEnum) {
          const prev = enumState[enumDepth];
          n = fmt.resume && prev ? prev.n : fmt.start - 1;
        }
        const parentRef = isEnum && enumDepth > 1 ? (enumState[enumDepth - 1] && enumState[enumDepth - 1].curRef) : '';
        for (const pre of b.items.pre || []) inline(pre);
        for (const li of b.items) {
          if (isEnum && !li.label) {
            n++;
            li.num = fmt.label(n);
            li.ref = fmt.ref(n, parentRef);
            li.id = mkId('item', '');
            target = { num: li.ref, id: li.id, kind: 'item' };
            enumState[enumDepth] = { n, curRef: li.ref };
          }
          if (li.label) walkInline(li.label);
          blocks(li.children);
        }
        if (isEnum) { enumState[enumDepth] = { n, curRef: '' }; enumState.length = enumDepth + 1; enumDepth--; }
        break;
      }
      case 'env': {
        if (b.kind === 'figure' || b.kind === 'table') {
          b.counter = b.kind;
          figureCtx.push(b);
          blocks(b.children);
          figureCtx.pop();
        } else blocks(b.children);
        break;
      }
      case 'caption': {
        const ctx = figureCtx[figureCtx.length - 1];
        const c = b.of || (ctx ? ctx.counter : null);
        if (c && !b.star) {
          step(c); b.num = display(c); b.kind = c; b.name = c === 'table' ? 'Table' : c === 'figure' ? 'Figure' : c;
          b.id = mkId(c === 'table' ? 'tab' : 'fig', b.num);
          stats[c === 'table' ? 'tables' : 'figures']++;
          target = { num: b.num, id: b.id, kind: c };
        }
        walkInline(b.children);
        break;
      }
      case 'tabular': for (const r of b.rows) for (const c of r.cells) walkInline(c.children); break;
      case 'bib': blocks(b.children); break;
      case 'div': blocks(b.children); break;
      case 'maketitle': walkInline(ast.title); walkInline(ast.author); walkInline(ast.date); break;
      case 'img': lowered(b); break;
      default: if (b.children) blocks(b.children);
    }
  };
  const figureCtx = [];
  blocks(ast.blocks);
  return { labels, headings, footnotes, bib, stats, kindNames: KIND_NAMES };
}

const TAG_SYMBOLS = { dagger: '\u2020', ddagger: '\u2021', ast: '*', star: '\u22c6', prime: '\u2032', S: '\u00a7',
  P: '\u00b6', sharp: '\u266f', flat: '\u266d', natural: '\u266e', clubsuit: '\u2663', diamondsuit: '\u2662',
  heartsuit: '\u2661', spadesuit: '\u2660', bullet: '\u2022', circ: '\u2218', square: '\u25a1', blacksquare: '\u25a0',
  triangle: '\u25b3', diamond: '\u22c4', heartsuit2: '', infty: '\u221e', alpha: '\u03b1', beta: '\u03b2', gamma: '\u03b3',
  delta: '\u03b4', epsilon: '\u03b5', varepsilon: '\u03b5', theta: '\u03b8', lambda: '\u03bb', mu: '\u03bc', pi: '\u03c0',
  sigma: '\u03c3', phi: '\u03c6', varphi: '\u03c6', psi: '\u03c8', omega: '\u03c9', Delta: '\u0394', Sigma: '\u03a3',
  Pi: '\u03a0', Phi: '\u03a6', Psi: '\u03a8', Omega: '\u03a9', Gamma: '\u0393', Lambda: '\u039b', Theta: '\u0398' };
function tagText(toks) {
  return detok(toks).replace(/\\([A-Za-z]+)\s*/g, (m, n) => (n in TAG_SYMBOLS ? TAG_SYMBOLS[n] : m)).replace(/\$/g, '').replace(/\\(?:text|mathrm|textup)\{([^}]*)\}/g, '$1').replace(/[{}\\]/g, '').trim();
}

// Numbered items in document order (for checks against the PDF).
export function numberedSequence(ast) {
  const seq = [];
  const walk = (bs) => {
    for (const b of bs || []) {
      if (b.type === 'heading' && b.num) seq.push({ kind: 'section', level: b.level, num: b.num, title: inlineText(b.title) });
      if (b.type === 'theorem' && b.num) seq.push({ kind: 'theorem', name: b.name, num: b.num });
      if (b.type === 'display') for (const r of b.rows) if (r.num && !r.tag) seq.push({ kind: 'equation', num: r.num });
      if (b.type === 'caption' && b.num) seq.push({ kind: b.kind, num: b.num });
      if (b.type === 'p' && b.runin) walk([b.runin]);
      if (b.children && b.type !== 'p') walk(b.children);
      if (b.type === 'list') for (const li of b.items) walk(li.children);
    }
  };
  walk(ast.blocks);
  return seq;
}
export function inlineText(items) {
  let s = '';
  for (const it of items || []) {
    if (it.type === 'text') s += it.v; else if (it.type === 'sp') s += ' ';
    else if (it.type === 'math') s += detok(it.toks);
    else if (it.children) s += inlineText(it.children);
  }
  return s.replace(/\s+/g, ' ').trim();
}
