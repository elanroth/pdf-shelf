// Shelf TeX renderer: AST (parser.js) + numbering (number.js) -> DOM. Builds DOM with createElement/textContent
// only; style values are set through the CSSOM (element.style.x / setProperty), which CSP 'style-src' allows.
import katex from '../vendor/katex/katex.mjs';
import { detok } from './lexer.js';
import { KATEX_SHIMS } from './katex-shims.js';
import { inlineText } from './number.js';
import { cssColor } from './colors.js';
import { fixArrays } from './mathfix.js';
import { renderKatexCsp } from './katex-csp.js';

const SAFE_URL = /^(https?:|mailto:)/i;

export class Renderer {
  constructor(ast, num, opts) {
    this.ast = ast; this.num = num; this.opts = opts;
    this.assets = (opts.bundle && opts.bundle.assets) || {};
    this.warnings = new Map();
    this.mathQueue = [];
    this.blobUrls = [];
    this.macros = { ...KATEX_SHIMS };
    this.colors = ast.colors || {};
    this.footnoteEls = [];
    this.debug = !!opts.debug;
  }
  warn(kind, name) {
    const k = kind + '\u0000' + name;
    const w = this.warnings.get(k);
    if (w) w.count++; else this.warnings.set(k, { kind, name, count: 1 });
  }
  el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // ---------- inline ----------
  inline(items, parent, ctx = {}) {
    let buf = '';
    const flush = () => { if (buf) { parent.appendChild(document.createTextNode(buf)); buf = ''; } };
    const list = items || [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it.type === 'math') {
        // keep punctuation after inline math on the same line ("$x$," must not wrap before the comma)
        const nx = list[i + 1];
        const m = nx && nx.type === 'text' && !nx.verbatim && /^[.,;:!?)\]\u2019'\u201d]+/.exec(nx.v);
        if (m) {
          flush();
          this.inlineNode(it, parent, ctx);
          // after typesetting, the punctuation moves into KaTeX's last (unbreakable) box
          const tn = document.createTextNode(typo(m[0]));
          parent.appendChild(tn);
          this.mathQueue[this.mathQueue.length - 1].trail = tn;
          const rest = nx.v.slice(m[0].length);
          if (rest) buf += typo(rest);
          i++;
          continue;
        }
      }
      switch (it.type) {
        case 'text': buf += it.verbatim ? it.v : typo(it.v); break;
        case 'sp': if (!/\s$/.test(buf)) buf += ' '; break;
        case 'linebreak': case 'par': flush(); if (parent.lastChild) parent.appendChild(document.createElement('br')); break;
        case 'label': case 'setcounter': case 'align': case 'noindent': case 'colorswitch': break;
        default: flush(); this.inlineNode(it, parent, ctx);
      }
    }
    flush();
  }
  inlineNode(it, parent, ctx) {
    switch (it.type) {
      case 'math': parent.appendChild(this.mathEl(it.toks, false, ctx)); break;
      case 'group': {
        const e = this.styleEl(it, ctx);
        const c2 = it.style === 'boldmath' ? { ...ctx, boldmath: true } : it.style === 'unboldmath' ? { ...ctx, boldmath: false } : ctx;
        if (e) { this.inline(it.children, e, c2); parent.appendChild(e); } else this.inline(it.children, parent, c2);
        break;
      }
      case 'unknown': {
        if (this.debug) { const e = this.el('span', 'stx-unknown'); e.title = '\\' + it.name; this.inline(it.children, e, ctx); parent.appendChild(e); }
        else this.inline(it.children, parent, ctx);
        break;
      }
      case 'ref': parent.appendChild(this.refEl(it)); break;
      case 'cite': parent.appendChild(this.citeEl(it)); break;
      case 'footnote': {
        if (it.textOnly) { this.footnoteEls.push(it); break; }
        const s = this.el('sup', 'stx-fnref');
        const a = this.el('a', null, it.num);
        a.href = '#' + it.id;
        a.dataset.stxPop = it.id;
        a.id = it.id + '-ref';
        s.appendChild(a);
        parent.appendChild(s);
        this.footnoteEls.push(it);
        break;
      }
      case 'footnotemark': parent.appendChild(this.el('sup', 'stx-fnref', it.num)); break;
      case 'link': {
        if (SAFE_URL.test(it.href)) {
          const a = this.el('a', 'stx-link');
          a.href = it.href; a.rel = 'noopener noreferrer'; a.target = '_blank';
          this.inline(it.children, a, ctx); parent.appendChild(a);
        } else this.inline(it.children, parent, ctx);
        break;
      }
      case 'code': parent.appendChild(this.el('code', 'stx-code', it.v)); break;
      case 'img': parent.appendChild(this.imgEl(it, true)); break;
      case 'qed': case 'qedhere': {
        parent.appendChild(this.el('span', 'stx-qed', '∎'));
        if (it.type === 'qedhere' && ctx.proof) ctx.proof.qedPlaced = true;
        break;
      }
      case 'today': parent.appendChild(document.createTextNode(today())); break;
      case 'hspace': { if (it.v > 0) { const s = this.el('span', 'stx-hspace'); s.style.marginLeft = Math.min(it.v, 4) + 'em'; parent.appendChild(s); } break; }
      case 'and': parent.appendChild(this.el('span', 'stx-and')); break;
      case 'leantag': {
        const s = this.el('span', 'stx-lean');
        if (it.names) {
          s.appendChild(document.createTextNode('[Lean: '));
          it.names.forEach((n, i) => { if (i) s.appendChild(document.createTextNode(', ')); s.appendChild(this.el('code', null, n)); });
          s.appendChild(document.createTextNode(']'));
        } else s.textContent = '[' + it.text + ']';
        parent.appendChild(s);
        break;
      }
      case 'hrulefill': parent.appendChild(this.el('span', 'stx-fill')); break;
      case 'rule': {
        if (it.full) { parent.appendChild(this.el('span', 'stx-rule-full')); break; }
        const s = this.el('span', 'stx-rule');
        const w = emOf(it.w), h = emOf(it.h);
        s.style.width = Math.min(w || 0.5, 20) + 'em'; s.style.height = Math.max(Math.min(h || 0.05, 3), 0.04) + 'em';
        parent.appendChild(s);
        break;
      }
      case 'bibitem': break;
      case 'itemmark': break;
      default:
        if (it.children) this.inline(it.children, parent, ctx);
    }
  }
  styleEl(it, ctx) {
    let e = null;
    switch (it.style) {
      case 'em': e = this.el('em'); break;
      case 'it': e = this.el('i'); break;
      case 'bf': e = this.el('b'); break;
      case 'boldmath': e = this.el('b'); break;
      case 'tt': e = this.el('code', 'stx-tt'); break;
      case 'url': e = this.el('span', 'stx-url'); break;
      case 'sc': e = this.el('span', 'stx-sc'); break;
      case 'sf': e = this.el('span', 'stx-sf'); break;
      case 'rm': e = this.el('span', 'stx-rm'); break;
      case 'up': case 'normal': e = this.el('span', 'stx-up'); break;
      case 'md': e = this.el('span', 'stx-md'); break;
      case 'ul': e = this.el('u'); break;
      case 'strike': e = this.el('s'); break;
      case 'sup': e = this.el('sup'); break;
      case 'sub': e = this.el('sub'); break;
      case 'nowrap': e = this.el('span', 'stx-nowrap'); break;
      case 'fbox': e = this.el('span', 'stx-fbox'); break;
      case 'mark': e = this.el('mark'); break;
      case 'phantom': e = this.el('span', 'stx-phantom'); break;
      case 'upper': e = this.el('span', 'stx-upper'); break;
      case 'lower': e = this.el('span', 'stx-lower'); break;
      case 'none': case undefined: case null: break;
      default: if (/^size-/.test(it.style)) e = this.el('span', 'stx-' + it.style);
    }
    if (it.color || it.bg) {
      if (!e) e = this.el('span');
      if (it.color) this.applyColor(e, it.color, 'c');
      if (it.bg) { this.applyColor(e, it.bg, 'bg'); e.classList.add('stx-bgc'); }
    }
    void ctx;
    return e;
  }
  applyColor(e, spec, which) {
    const c = cssColor(spec, this.colors);
    if (!c) { this.warn('unknown-color', typeof spec === 'string' ? spec : spec.spec); return; }
    e.classList.add(which === 'c' ? 'stx-color' : 'stx-bg');
    e.style.setProperty('--stx-' + which, c.light);
    e.style.setProperty('--stx-' + which + '-night', which === 'bg' ? c.nightBg : c.night);
    if (c.isInk && which === 'c') e.classList.add('stx-color-ink');
  }

  refEl(it) {
    const labels = this.num.labels;
    const out = this.el('span', 'stx-refs');
    const kind = it.kind;
    it.keys.forEach((key, i) => {
      if (i) out.appendChild(document.createTextNode(i === it.keys.length - 1 && /cref/i.test(kind) ? (it.range ? ' to ' : ' and ') : ', '));
      const L = labels[key];
      if (!L || !L.id) {
        this.warn('unresolved-ref', key);
        const s = this.el('span', 'stx-unresolved', '??'); s.title = key; out.appendChild(s); return;
      }
      const a = this.el('a', 'stx-ref');
      a.href = '#' + L.id;
      a.dataset.stxRef = L.id;
      let text = L.num;
      const nm = refName(L, this.num.kindNames);
      if (it.children) { this.inline(it.children, a); out.appendChild(a); return; }
      if (kind === 'eqref' || (L.kind === 'equation' && /cref|autoref|Autoref|pageref/i.test(kind))) text = '(' + L.num + ')';
      if (kind === 'nameref') text = L.title ? inlineText(L.title) : L.num;
      if (/^(autoref|Autoref|cref|Cref|pageref|autopageref|cpageref|vref)$/.test(kind) && (i === 0 || !/cref/i.test(kind))) {
        const cap = kind !== 'cref' || /^[A-Z]/.test(nm[1]) && L.kind === 'theorem';
        const name = kind === 'cref' && L.kind !== 'theorem' ? nm[0] : nm[1];
        text = (cap ? name : name.toLowerCase()) + ' ' + text;
        if (kind === 'cref' && L.kind === 'theorem') text = text[0].toLowerCase() + text.slice(1);
      }
      a.textContent = text;
      out.appendChild(a);
    });
    return out;
  }
  citeEl(it) {
    const out = this.el('span', 'stx-cite');
    const bib = this.num.bib;
    const textual = /^(citet|Citet|textcite|citeauthor)$/.test(it.kind);
    const yearOnly = /^citeyear/.test(it.kind);
    const parts = it.keys.map((k) => {
      const b = bib[k];
      if (!b) this.warn('unresolved-cite', k);
      return { k, b };
    });
    const natbib = parts.some((p) => p.b && /\(\d{4}[a-z]?\)\s*$/.test(p.b.num));
    const linkFor = (p, text) => {
      if (!p.b) { const s = this.el('span', 'stx-unresolved', '?'); s.title = p.k; return s; }
      const a = this.el('a', 'stx-citelink', text);
      a.href = '#' + p.b.id; a.dataset.stxPop = p.b.id;
      return a;
    };
    if (natbib && (textual || yearOnly || /citep|parencite|cite$/.test(it.kind))) {
      // natbib author-year labels "Author et al.(2020)"
      const ay = (p) => { const m = p.b && /^(.*?)\s*\((\d{4}[a-z]?)\)\s*$/.exec(p.b.num); return m ? { a: m[1], y: m[2] } : { a: p.k, y: '?' }; };
      if (!textual && !yearOnly) out.appendChild(document.createTextNode('('));
      if (it.pre && !textual) { this.inline(it.pre, out); out.appendChild(document.createTextNode(' ')); }
      parts.forEach((p, i) => {
        if (i) out.appendChild(document.createTextNode('; '));
        const { a, y } = ay(p);
        if (textual) { out.appendChild(linkFor(p, a)); out.appendChild(document.createTextNode(' (' + y + ')')); }
        else if (yearOnly) out.appendChild(linkFor(p, y));
        else out.appendChild(linkFor(p, a + ', ' + y));
      });
      if (it.post) { out.appendChild(document.createTextNode(', ')); this.inline(it.post, out); }
      if (!textual && !yearOnly) out.appendChild(document.createTextNode(')'));
      return out;
    }
    out.appendChild(document.createTextNode('['));
    if (it.pre) { this.inline(it.pre, out); out.appendChild(document.createTextNode(' ')); }
    parts.forEach((p, i) => { if (i) out.appendChild(document.createTextNode(', ')); out.appendChild(linkFor(p, p.b ? p.b.num : '?')); });
    if (it.post) { out.appendChild(document.createTextNode(', ')); this.inline(it.post, out); }
    out.appendChild(document.createTextNode(']'));
    return out;
  }

  imgEl(it, inline) {
    const a = this.assets[it.key] || this.assets[it.key.replace(/^\.\//, '')];
    const width = widthPct(it.opts);
    if (!a || !a.data || !/^image\/(svg\+xml|png|jpeg|gif|webp)$/.test(a.mime || '')) {
      this.warn('missing-asset', it.key);
      const ph = this.el(inline && it.inline !== false && !it.asset ? 'span' : 'div', 'stx-missing');
      ph.textContent = 'Figure not bundled: ' + it.key;
      return ph;
    }
    const img = this.el('img', 'stx-img');
    img.alt = it.key;
    img.decoding = 'async';
    img.loading = 'lazy';
    img.src = this.assetUrl(it.key, a);
    if (a.mime === 'image/svg+xml') img.classList.add('stx-svg');
    if (a.width) img.width = a.width;
    if (a.height) img.height = a.height;
    // natural size (asset width/height are CSS px), never wider than the column; an explicit width= wins
    if (width) img.style.width = width + '%';
    else if (a.width) img.style.width = 'min(100%, ' + a.width + 'px)';
    if (!(it.asset && it.inline) || (a.width || 0) >= 120 || (a.height || 0) >= 60) {
      // figures and block pictures open full size (pannable) on tap; small inline pictures do not
      img.classList.add('stx-zoomable');
      img.tabIndex = 0;
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', 'Picture: tap to open full size');
    }
    if (it.asset && !it.inline) { const d = this.el('div', 'stx-asset'); if (it.id) d.id = it.id; d.appendChild(img); return d; }
    if (it.id) img.id = it.id;
    return img;
  }
  assetUrl(key, a) {
    this.urlCache = this.urlCache || new Map();
    if (this.urlCache.has(key)) return this.urlCache.get(key);
    let url;
    try {
      const bin = atob(a.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      url = URL.createObjectURL(new Blob([bytes], { type: a.mime }));
      this.blobUrls.push(url);
    } catch { url = 'data:' + a.mime + ';base64,' + a.data; }
    this.urlCache.set(key, url);
    return url;
  }

  // ---------- math ----------
  mathSource(toks, display) {
    // resolve \ref & co. inside math, drop what KaTeX cannot take
    const out = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === 'cs' && /^(ref|eqref|autoref|cref|Cref|pageref|cite|citep|citet)$/.test(t.v)) {
        let j = i + 1;
        let opt = '';
        if (toks[j] && toks[j].t === 'text' && toks[j].v === '[') { while (toks[j] && !(toks[j].t === 'text' && toks[j].v === ']')) { j++; } opt = ''; j++; }
        if (toks[j] && toks[j].t === 'bg') {
          let d = 1, k = j + 1; for (; k < toks.length; k++) { if (toks[k].t === 'bg') d++; else if (toks[k].t === 'eg' && --d === 0) break; }
          const key = detok(toks.slice(j + 1, k)).trim();
          let text;
          if (/^cite/.test(t.v)) { text = '[' + key.split(',').map((x) => { const b = this.num.bib[x.trim()]; if (!b) this.warn('unresolved-cite', x.trim()); return b ? b.num : '?'; }).join(', ') + ']'; }
          else { const L = this.num.labels[key]; if (!L) this.warn('unresolved-ref', key); text = L ? (t.v === 'eqref' ? '(' + L.num + ')' : L.num) : '??'; }
          out.push({ t: 'cs', v: 'text' }, { t: 'bg' }, { t: 'text', v: text.replace(/[\\{}$&#^_%~]/g, '') }, { t: 'eg' });
          i = k; void opt; continue;
        }
      }
      if (t.t === 'cs' && (t.v === 'label' || t.v === 'index')) { let j = i + 1; if (toks[j] && toks[j].t === 'bg') { let d = 1, k = j + 1; for (; k < toks.length; k++) { if (toks[k].t === 'bg') d++; else if (toks[k].t === 'eg' && --d === 0) break; } i = k; } continue; }
      if (t.t === 'cs' && t.complexMacro) { this.warn('complex-macro', '\\' + t.v); }
      out.push(t);
    }
    void display;
    return fixArrays(detok(out).trim());
  }
  mathEl(toks, display, ctx = {}) {
    let src = this.mathSource(toks, display);
    if (ctx.boldmath) src = '\\boldsymbol{' + src + '}';
    const e = this.el('span', 'stx-m');
    e.dataset.tex = src;
    this.mathQueue.push({ el: e, src, display: false });
    return e;
  }
  displayEl(b, ctx) {
    const wrap = this.el('div', 'stx-display');
    wrap.id = b.id;
    const inner = this.el('div', 'stx-dm');
    wrap.appendChild(inner);
    const env = b.env;
    const rows = b.rows.map((r) => {
      let s = this.mathSource(r.toks, true);
      if (r.num != null && (r.numbered || r.tag)) s += r.tag && r.tagStar ? ' \\tag*{' + detok(r.tag) + '}' : ' \\tag{' + r.num + '}';
      else if (r.qedhere && ctx.proof) { s += ' \\tag*{$\\square$}'; ctx.proof.qedPlaced = true; }
      return s;
    });
    let src;
    if (env === 'align' || env === 'eqnarray' || env === 'flalign') {
      const fixed = env === 'eqnarray' ? rows.map((r) => r.replace(/&([^&]*)&/, '&$1')) : rows;
      src = '\\begin{align*}' + fixed.join('\\\\') + '\\end{align*}';
    } else if (env === 'alignat') src = '\\begin{alignat*}{' + (b.alignatArg || '2') + '}' + rows.join('\\\\') + '\\end{alignat*}';
    else if (env === 'gather') src = '\\begin{gather*}' + rows.join('\\\\') + '\\end{gather*}';
    else if (env === 'multline') {
      // KaTeX has no multline: lines as a gather, number on the last line
      const r = b.rows[0];
      const body = this.mathSource(r.toks, true);
      const tag = r.num != null && (r.numbered || r.tag) ? (r.tag && r.tagStar ? ' \\tag*{' + detok(r.tag) + '}' : ' \\tag{' + r.num + '}') : '';
      const lines = body.split(/\\\\(?:\[[^\]]*\])?/);
      lines[lines.length - 1] += tag;
      src = '\\begin{gather*}' + lines.join('\\\\') + '\\end{gather*}';
    } else src = rows[0];
    if (ctx.boldmath) src = '\\boldsymbol{' + src + '}';
    inner.dataset.tex = src;
    this.mathQueue.push({ el: inner, src, display: true, wrap });
    return wrap;
  }

  // ---------- blocks ----------
  blocks(bs, parent, ctx = {}) {
    // \centering / \raggedleft inside a container applies to the container
    for (const b of bs) {
      if ((b.type === 'p' || b.type === 'marks') && b.children.some((x) => x.type === 'align')) {
        const a = b.children.find((x) => x.type === 'align').v;
        parent.classList.add(a === 'centering' ? 'stx-center' : a === 'raggedleft' ? 'stx-right' : 'stx-left');
      }
    }
    for (const b of bs) {
      const e = this.block(b, ctx);
      if (e) parent.appendChild(e);
    }
  }
  block(b, ctx) {
    switch (b.type) {
      case 'p': {
        const p = this.el('p', 'stx-p');
        if (b.noindent) p.classList.add('stx-noindent');
        if (b.cont) p.classList.add('stx-cont');
        if (b.runin) {
          const h = this.el('span', 'stx-runin');
          h.id = b.runin.id;
          this.inline(b.runin.title, h, ctx);
          p.appendChild(h);
          p.appendChild(document.createTextNode(' '));
          b.runin.el = h;
        }
        this.inline(b.children, p, ctx);
        return p;
      }
      case 'marks': return null;
      case 'heading': {
        const lvl = Math.min(Math.max(b.level, 0) + 1, 6);
        const h = this.el('h' + lvl, 'stx-h stx-h' + b.level);
        h.id = b.id;
        if (b.num) { h.appendChild(this.el('span', 'stx-secnum', b.kind === 'appendix' && b.level === 1 ? 'Appendix ' + b.num : b.num)); h.appendChild(document.createTextNode(' ')); }
        this.inline(b.title, h, ctx);
        b.el = h;
        return h;
      }
      case 'display': return this.displayEl(b, ctx);
      case 'list': return this.listEl(b, ctx);
      case 'theorem': return this.theoremEl(b, ctx);
      case 'proof': return this.proofEl(b, ctx);
      case 'env': return this.envEl(b, ctx);
      case 'div': {
        const d = this.el('div', 'stx-div');
        const tmp = this.styleEl({ style: b.style, color: b.color, bg: b.bg }, ctx);
        if (tmp) { for (const c of tmp.classList) d.classList.add(c); for (const p of ['--stx-c', '--stx-c-night', '--stx-bg', '--stx-bg-night']) { const v = tmp.style.getPropertyValue(p); if (v) d.style.setProperty(p, v); } if (tmp.tagName === 'B') d.classList.add('stx-bold'); if (tmp.tagName === 'I' || tmp.tagName === 'EM') d.classList.add('stx-italic'); if (tmp.tagName === 'CODE') d.classList.add('stx-tt'); }
        const c2 = b.style === 'boldmath' ? { ...ctx, boldmath: true } : ctx;
        this.blocks(b.children, d, c2);
        return d;
      }
      case 'tabular': return this.tableEl(b, ctx);
      case 'caption': {
        const c = this.el('p', 'stx-caption');
        if (b.num) { c.appendChild(this.el('span', 'stx-caption-label', b.name + ' ' + b.num + ':')); c.appendChild(document.createTextNode(' ')); }
        this.inline(b.children, c, ctx);
        return c;
      }
      case 'pre': return this.el('pre', 'stx-pre', b.v);
      case 'opaque': {
        const d = this.el('div', 'stx-missing stx-opaque');
        d.textContent = b.env + ': drawn only in the PDF (bundle it with bin/shelf to see it here)';
        return d;
      }
      case 'img': return this.imgEl(b, false);
      case 'bib': return this.bibEl(b, ctx);
      case 'missing-bib': return this.el('p', 'stx-missing', 'References: the bibliography was not bundled.');
      case 'toc': { const n = this.el('nav', 'stx-toc'); this.tocEl = n; return n; }
      case 'maketitle': return this.titleEl();
      case 'appendix': return null;
      case 'vspace': { if (!(b.v > 0)) return null; const d = this.el('div', 'stx-vspace'); d.style.height = Math.min(b.v, 3) + 'em'; return d; }
      case 'rule': { if (b.full) return this.el('hr', 'stx-hr'); const p = this.el('p', 'stx-p'); this.inlineNode(b, p, ctx); return p; }
      case 'group': { const p = this.el('p', 'stx-p'); this.inlineNode(b, p, ctx); return p; }
      default: {
        if (b.children) { const d = this.el('div'); this.blocks(b.children, d, ctx); return d; }
        return null;
      }
    }
  }
  theoremEl(b, ctx) {
    const st = b.style || { head: 'bf', body: 'it', punct: '.' };
    const d = this.el('div', 'stx-thm stx-thm-' + (st.body === 'it' ? 'it' : 'up'));
    d.id = b.id;
    d.dataset.env = b.env;
    const head = this.el('span', 'stx-thm-head stx-head-' + st.head);
    head.appendChild(document.createTextNode(b.name + (b.num ? ' ' + b.num : '')));
    if (b.title) {
      const t = this.el('span', 'stx-thm-title');
      t.appendChild(document.createTextNode(' ('));
      this.inline(b.title, t, ctx);
      t.appendChild(document.createTextNode(')'));
      head.appendChild(t);
    }
    head.appendChild(document.createTextNode(st.punct));
    this.blocks(b.children, d, ctx);
    prependHead(d, head, this);
    return d;
  }
  proofEl(b, ctx) {
    const d = this.el('div', 'stx-proof');
    const head = this.el('span', 'stx-proof-head');
    if (b.title) this.inline(b.title, head, ctx); else head.textContent = 'Proof';
    head.appendChild(document.createTextNode('.'));
    const pctx = { ...ctx, proof: { qedPlaced: false } };
    this.blocks(b.children, d, pctx);
    prependHead(d, head, this);
    if (!pctx.proof.qedPlaced) {
      const last = d.lastElementChild;
      const q = this.el('span', 'stx-qed', '∎');
      q.setAttribute('aria-label', 'end of proof');
      if (last && last.tagName === 'P') last.appendChild(q);
      else { const p = this.el('p', 'stx-p stx-qedline'); p.appendChild(q); d.appendChild(p); }
    }
    return d;
  }
  envEl(b, ctx) {
    let d;
    switch (b.kind) {
      case 'quote': case 'verse': d = this.el('blockquote', 'stx-quote'); break;
      case 'center': d = this.el('div', 'stx-center'); break;
      case 'left': d = this.el('div', 'stx-left'); break;
      case 'right': d = this.el('div', 'stx-right'); break;
      case 'abstract': d = this.el('div', 'stx-abstract'); d.appendChild(this.el('div', 'stx-abstract-head', 'Abstract')); break;
      case 'minipage': d = this.el('div', 'stx-minipage'); break;
      case 'multicols': d = this.el('div', 'stx-multicols'); break;
      case 'boxed': d = this.el('div', 'stx-boxed'); break;
      case 'titlepage': d = this.el('div', 'stx-titlepage'); break;
      case 'figure': case 'table': {
        d = this.el('figure', 'stx-float stx-' + b.kind);
        const cap = findCaption(b.children);
        if (cap && cap.id) d.id = cap.id;
        break;
      }
      default: d = this.el('div', 'stx-env stx-env-unknown' + (this.debug ? ' stx-debug' : ''));
    }
    this.blocks(b.children, d, ctx);
    return d;
  }
  listEl(b, ctx) {
    const depth = (ctx.listDepth || 0) + 1;
    const c2 = { ...ctx, listDepth: depth };
    const tag = b.kind === 'enumerate' ? 'ol' : b.kind === 'description' ? 'dl' : 'ul';
    const l = this.el(tag === 'dl' ? 'div' : tag, 'stx-list stx-' + b.kind);
    if (b.inline) l.classList.add('stx-inline-list');
    const bullets = ['•', '–', '∗', '·'];
    const itemLabel = b.kind === 'itemize' && b.opt && /label\s*=\s*([^,]+)/.exec(b.opt);
    for (const li of b.items) {
      const e = this.el(tag === 'dl' ? 'div' : 'li', 'stx-li');
      if (li.id) e.id = li.id;
      const lab = this.el('span', b.kind === 'description' ? 'stx-dt' : 'stx-label');
      if (li.label) this.inline(li.label, lab, c2);
      else if (b.kind === 'enumerate') lab.textContent = li.num;
      else if (b.kind === 'itemize') lab.textContent = itemLabel ? typo(itemLabel[1].replace(/[{}$\\]/g, '').replace(/textbullet/, '•').trim()) : bullets[(depth - 1) % 4];
      if (b.kind !== 'description' && lab.textContent.length > 4) e.classList.add('stx-li-wide');
      const body = this.el('div', 'stx-li-body');
      this.blocks(li.children, body, c2);
      if (b.kind === 'description') {
        lab.appendChild(document.createTextNode(' '));
        const first = body.firstElementChild;
        if (first && first.tagName === 'P') first.insertBefore(lab, first.firstChild); else body.insertBefore(lab, body.firstChild);
      } else e.appendChild(lab);
      e.appendChild(body);
      l.appendChild(e);
    }
    return l;
  }
  tableEl(b, ctx) {
    const wrap = this.el('div', 'stx-tablewrap');
    const t = this.el('table', 'stx-table');
    wrap.appendChild(t);
    const tbody = this.el('tbody');
    let thead = null;
    if (b.headRows) { thead = this.el('thead'); t.appendChild(thead); }
    t.appendChild(tbody);
    const hasBorders = b.cols.some((c) => c.borderLeft || c.borderRight);
    if (hasBorders) t.classList.add('stx-grid');
    b.rows.forEach((r, ri) => {
      const tr = this.el('tr');
      if (r.rules.length) tr.classList.add(r.rules.some((x) => x === 'toprule' || x === 'bottomrule') ? 'stx-rule-top-thick' : 'stx-rule-top');
      if (r.after.length) tr.classList.add(r.after.some((x) => x === 'bottomrule' || x === 'toprule') ? 'stx-rule-bottom-thick' : 'stx-rule-bottom');
      let col = 0;
      for (const c of r.cells) {
        const td = this.el('td');
        const spec = b.cols[col] || { align: 'l' };
        const align = c.align || spec.align;
        td.className = 'stx-' + (align === 'c' ? 'tc' : align === 'r' ? 'tr' : 'tl') + (spec.wrap ? ' stx-wrap' : '');
        if (spec.borderLeft && col === 0) td.classList.add('stx-bl');
        if (spec.wrap && spec.width && !(c.span > 1)) {
          const f = /^([\d.]*)\s*\\(textwidth|linewidth|columnwidth|hsize)/.exec(spec.width);
          const em = f ? (parseFloat(f[1] || '1') || 1) * 28 : emOf(spec.width) * 0.9;
          if (em > 0) td.style.minWidth = Math.max(2.5, Math.min(em, 16)).toFixed(1) + 'em';
        }
        const endSpec = b.cols[col + (c.span || 1) - 1];
        if (endSpec && endSpec.borderRight) td.classList.add('stx-br');
        if (c.span > 1) td.colSpan = c.span;
        if (c.rowspan > 1) td.rowSpan = c.rowspan;
        this.inline(c.children, td, ctx);
        tr.appendChild(td);
        col += c.span || 1;
      }
      (thead && ri < b.headRows ? thead : tbody).appendChild(tr);
    });
    return wrap;
  }
  bibEl(b, ctx) {
    const sec = this.el('section', 'stx-bib');
    const h = this.el('h2', 'stx-h stx-h1 stx-bib-head', 'References');
    h.id = (this.opts.idPrefix || 'stx-') + 'references';
    sec.appendChild(h);
    this.bibHeading = h;
    const ol = this.el('ol', 'stx-bib-list');
    // flatten inline items and split at \bibitem
    const items = [];
    const collect = (bs) => { for (const x of bs) { if (x.type === 'p' || x.type === 'marks') { items.push(...x.children); items.push({ type: 'sp' }); } else if (x.children && x.type !== 'list') collect(x.children); else items.push({ type: 'block', b: x }); } };
    collect(b.children);
    let cur = null;
    for (const it of items) {
      if (it.type === 'bibitem') {
        cur = this.el('li', 'stx-bibitem');
        cur.id = it.id;
        cur.appendChild(this.el('span', 'stx-biblabel', '[' + it.num + ']'));
        cur.appendChild(document.createTextNode(' '));
        ol.appendChild(cur);
        continue;
      }
      if (!cur) continue;
      if (it.type === 'block') { const e = this.block(it.b, ctx); if (e) cur.appendChild(e); continue; }
      const span = document.createDocumentFragment();
      this.inline([it], span, ctx);
      cur.appendChild(span);
    }
    sec.appendChild(ol);
    return sec;
  }
  titleEl() {
    const h = this.el('header', 'stx-titleblock');
    const a = this.ast;
    if (a.title && a.title.length) { const t = this.el('h1', 'stx-title'); this.inline(a.title, t); h.appendChild(t); }
    if (a.author && a.author.length) {
      const au = this.el('div', 'stx-author');
      // \and separates authors
      let cur = this.el('span', 'stx-author-one');
      for (const it of a.author) {
        if (it.type === 'and') { au.appendChild(cur); cur = this.el('span', 'stx-author-one'); continue; }
        this.inline([it], cur);
      }
      au.appendChild(cur);
      if (au.textContent.trim()) h.appendChild(au);
    }
    const date = a.date == null ? [{ type: 'today' }] : a.date;
    if (date.length) { const d = this.el('div', 'stx-date'); this.inline(date, d); if (d.textContent.trim()) h.appendChild(d); }
    return h;
  }
  notesEl() {
    const notes = this.footnoteEls.filter((f) => f.children && f.children.length);
    if (!notes.length) return null;
    const sec = this.el('section', 'stx-notes');
    const h = this.el('h2', 'stx-h stx-h1 stx-notes-head', 'Notes');
    sec.appendChild(h);
    const ol = this.el('ol', 'stx-notes-list');
    for (const f of notes) {
      const li = this.el('li', 'stx-note');
      li.id = f.id;
      const back = this.el('a', 'stx-note-num', f.num);
      back.href = '#' + f.id + '-ref';
      back.dataset.stxRef = f.id + '-ref';
      li.appendChild(back);
      li.appendChild(document.createTextNode(' '));
      const body = this.el('span', 'stx-note-body');
      this.inline(f.children, body);
      li.appendChild(body);
      ol.appendChild(li);
    }
    sec.appendChild(ol);
    return sec;
  }
  fillToc(headings) {
    if (!this.tocEl) return;
    const n = this.tocEl;
    n.appendChild(this.el('div', 'stx-toc-head', 'Contents'));
    const ul = this.el('ul', 'stx-toc-list');
    for (const h of headings) {
      if (h.level > 3 || h.level < 0) continue;
      const li = this.el('li', 'stx-toc-' + h.level);
      const a = this.el('a');
      a.href = '#' + h.id; a.dataset.stxRef = h.id;
      if (h.num) { a.appendChild(this.el('span', 'stx-toc-num', h.num)); a.appendChild(document.createTextNode(' ')); }
      this.inline(h.title, a);
      li.appendChild(a);
      ul.appendChild(li);
    }
    n.appendChild(ul);
  }

  // ---------- KaTeX ----------
  katexOptions(display) {
    return {
      displayMode: display, throwOnError: true, strict: 'ignore', output: 'html', macros: this.macros,
      trust: (c) => (c.command === '\\href' || c.command === '\\url') && SAFE_URL.test(c.url || ''),
      maxExpand: 2000, maxSize: 50,
    };
  }
  renderMathEntry(m) {
    if (m.done) return;
    m.done = true;
    try {
      renderKatexCsp(katex, m.src, m.el, this.katexOptions(m.display));
      if (!m.display) m.el.setAttribute('aria-label', m.src);
      if (m.trail) { const bases = m.el.querySelectorAll('.katex-html > .katex-base'); const last = bases[bases.length - 1]; if (last) { const s = this.el('span', 'stx-trail'); s.appendChild(m.trail); last.appendChild(s); } }
    } catch (e) {
      const msg = String(e && e.message || e);
      this.mathErrors = this.mathErrors || [];
      this.mathErrors.push({ src: m.src, message: msg });
      this.warn('math-error', m.src.length > 80 ? m.src.slice(0, 77) + '...' : m.src);
      m.el.textContent = '';
      const s = this.el('span', 'stx-math-error', (m.display ? '' : '$') + m.src + (m.display ? '' : '$'));
      s.title = msg;
      m.el.appendChild(s);
    }
  }
}

function prependHead(d, head, r) {
  const first = d.firstElementChild;
  if (first && first.tagName === 'P' && !first.classList.contains('stx-caption')) {
    first.insertBefore(document.createTextNode(' '), first.firstChild);
    first.insertBefore(head, first.firstChild);
    first.classList.add('stx-noindent');
  } else {
    const p = r.el('p', 'stx-p stx-noindent stx-headonly');
    p.appendChild(head);
    d.insertBefore(p, first);
  }
}
function findCaption(bs) {
  for (const b of bs || []) {
    if (b.type === 'caption') return b;
    if (b.children && b.type !== 'p') { const c = findCaption(b.children); if (c) return c; }
  }
  return null;
}
function refName(L, names) {
  if (L.kind === 'theorem') return [L.name || 'Theorem', L.name || 'Theorem'];
  return names[L.kind] || ['', ''];
}
export function typo(s) {
  if (!/[`'\-<>!?]/.test(s)) return s;
  return s.replace(/---/g, '—').replace(/--/g, '–').replace(/``/g, '“').replace(/''/g, '”')
    .replace(/`/g, '‘').replace(/'/g, '’').replace(/!`/g, '¡').replace(/\?`/g, '¿')
    .replace(/<</g, '«').replace(/>>/g, '»');
}
function today() {
  try { return new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }); } catch { return ''; }
}
function emOf(s) {
  const m = /^(-?[\d.]+)\s*(pt|em|ex|mm|cm|in|bp)?/.exec(String(s || '').trim());
  if (!m) return 0;
  return parseFloat(m[1]) * ({ pt: 0.1, em: 1, ex: 0.45, mm: 0.284, cm: 2.84, in: 7.2, bp: 0.1 }[m[2] || 'pt']);
}
function widthPct(opts) {
  if (!opts) return 0;
  const m = /(?:^|,)\s*(?:width|max width)\s*=\s*([\d.]*)\s*\\(textwidth|linewidth|columnwidth|hsize)/.exec(opts);
  if (m) return Math.min(100, Math.round((parseFloat(m[1] || '1') || 1) * 100));
  const s = /(?:^|,)\s*scale\s*=\s*([\d.]+)/.exec(opts);
  if (s) return Math.min(100, Math.round(parseFloat(s[1]) * 100));
  const w = /(?:^|,)\s*width\s*=\s*([\d.]+)\s*(cm|in|mm|pt)/.exec(opts);
  if (w) { const inches = parseFloat(w[1]) * { cm: 1 / 2.54, in: 1, mm: 1 / 25.4, pt: 1 / 72 }[w[2]]; return Math.min(100, Math.round(inches / 6.5 * 100)); }
  return 0;
}
