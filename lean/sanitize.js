// Shelf Lean: validate a shelf-lean bundle and copy it into a fresh object that holds only what the renderer knows.
// Pure (no DOM), so it runs under node. Everything not on the allow-list is dropped and counted in `problems`;
// strings are capped, nesting is capped, table indices are checked, links are https or in-document anchors only.
//
//   sanitizeBundle(raw) -> { doc: {meta, body, hovers, goals}, problems: [{kind, count}] }
//   throws TypeError when raw is not a shelf-lean version 1 bundle at all.

export const LIMITS = {
  depth: 48,            // nesting of blocks/inlines/code
  nodes: 1500000,       // all nodes together
  str: 20000,           // one string (code text pieces, prose runs)
  short: 600,           // names, labels, meta fields
  sig: 6000,            // signatures
  hovers: 50000,
  goals: 50000,
  goalsPerSet: 64,
  hyps: 400,
  names: 64,
  msgs: 32,
  items: 5000,          // list items, dl entries
  body: 20000,          // top-level blocks
};

export const CODE_KINDS = new Set(['', 'kw', 'c', 'v', 's', 'n', 't', 'l', 'o', 'doc', 'cm', 'op', 'p', 'm', 'sorry']);
const HOVER_KINDS = new Set(['const', 'var', 'term', 'kw', 'opt']);
const SEVS = new Set(['error', 'warning', 'info']);
const META_STR = ['title', 'kind', 'toolchain', 'verso', 'subverso', 'built', 'source', 'module'];

export function safeHref(h) {
  if (typeof h !== 'string' || h.length > 2000) return null;
  if (/^#[A-Za-z0-9_.:-]{1,120}$/.test(h)) return h;
  if (!/^https:\/\/[^\s<>"'`\\]+$/i.test(h)) return null;
  try {
    const u = new URL(h);
    return u.protocol === 'https:' && u.hostname ? u.href : null;
  } catch { return null; }
}

export function sanitizeBundle(raw) {
  if (!raw || typeof raw !== 'object' || raw.format !== 'shelf-lean') throw new TypeError('not a Shelf Lean bundle');
  if (raw.version !== 1) throw new TypeError(`unsupported Shelf Lean version ${String(raw.version).slice(0, 20)}`);
  const probs = new Map();
  const bad = (kind) => probs.set(kind, (probs.get(kind) || 0) + 1);
  let nodes = 0;
  const budget = () => { if (++nodes > LIMITS.nodes) { bad('too-many-nodes'); return false; } return true; };
  const str = (s, max = LIMITS.str) => {
    if (typeof s !== 'string') return null;
    if (s.length > max) { bad('long-string'); return s.slice(0, max); }
    return s;
  };
  const arr = (a, max, kind) => {
    if (!Array.isArray(a)) return [];
    if (a.length > max) { bad(kind || 'long-array'); return a.slice(0, max); }
    return a;
  };
  const int = (n, lo, hi) => (Number.isInteger(n) && n >= lo && n <= hi ? n : null);
  const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

  const nH = Array.isArray(raw.hovers) ? Math.min(raw.hovers.length, LIMITS.hovers) : 0;
  const nG = Array.isArray(raw.goals) ? Math.min(raw.goals.length, LIMITS.goals) : 0;

  // ---------- code (Lean) ----------
  function code(xs, depth) {
    const out = [];
    if (!Array.isArray(xs)) { if (xs !== undefined) bad('code-not-array'); return out; }
    for (const x of xs) {
      if (!budget()) break;
      if (typeof x === 'string') { out.push(str(x)); continue; }
      if (!isObj(x)) { bad('code-node'); continue; }
      if (depth > LIMITS.depth) { bad('too-deep'); const t = flatText(x); if (t) out.push(t); continue; }
      if (x.t === undefined) {
        const s = str(x.s);
        if (s === null) { bad('token'); continue; }
        const tok = { s };
        tok.k = CODE_KINDS.has(x.k) ? x.k : (bad('token-kind'), '');
        if (x.h !== undefined) { const h = int(x.h, 0, nH - 1); if (h === null) bad('hover-index'); else tok.h = h; }
        if (x.def === 1 || x.def === true) tok.def = 1;
        out.push(tok);
      } else if (x.t === 'tac') {
        const g = int(x.g, 0, nG - 1);
        const inner = code(x.c, depth + 1);
        if (g === null) { bad('goal-index'); out.push(...inner); continue; }
        out.push({ t: 'tac', g, p: int(x.p, 0, 1e7) ?? 0, o: int(x.o, 0, 1e7) ?? 0, l: str(x.l, LIMITS.short) ?? '', c: inner });
      } else if (x.t === 'msg') {
        const m = arr(x.m, LIMITS.msgs, 'msgs').map((mm) => message(mm, depth + 1)).filter(Boolean);
        out.push({ t: 'msg', m, c: code(x.c, depth + 1) });
      } else bad('code-type');
    }
    return out;
  }
  function message(m, depth) {
    if (!isObj(m)) { bad('message'); return null; }
    const sev = SEVS.has(m.sev) ? m.sev : (bad('severity'), 'info');
    const c = [];
    for (const p of arr(m.c, 2000)) {
      if (!budget()) break;
      if (typeof p === 'string') c.push(str(p));
      else if (isObj(p) && p.t === 'code') c.push({ t: 'code', c: code(p.c, depth + 1) });
      else if (isObj(p) && p.t === 'goal') { const g = goal(p.g, depth + 1); if (g) c.push({ t: 'goal', g }); }
      else bad('message-part');
    }
    return { sev, c };
  }
  function goal(g, depth) {
    if (!isObj(g)) { bad('goal'); return null; }
    const r = { hyps: [], c: code(g.c, depth + 1) };
    const name = str(g.name, LIMITS.short);
    if (name) r.name = name;
    for (const h of arr(g.hyps, LIMITS.hyps, 'hyps')) {
      if (!isObj(h)) { bad('hyp'); continue; }
      const n = arr(h.n, LIMITS.names).map((s) => str(s, LIMITS.short)).filter((s) => s !== null);
      r.hyps.push({ n, t: code(h.t, depth + 1) });
    }
    return r;
  }
  function flatText(x) {
    if (typeof x === 'string') return x;
    if (!isObj(x)) return '';
    if (typeof x.s === 'string') return x.s.slice(0, LIMITS.str);
    if (Array.isArray(x.c)) return x.c.slice(0, 500).map(flatText).join('').slice(0, LIMITS.str);
    return '';
  }

  // ---------- prose ----------
  function inlines(xs, depth) {
    const out = [];
    if (!Array.isArray(xs)) { if (xs !== undefined) bad('inlines-not-array'); return out; }
    for (const x of xs) {
      if (!budget()) break;
      if (typeof x === 'string') { out.push(str(x)); continue; }
      if (!isObj(x)) { bad('inline'); continue; }
      if (depth > LIMITS.depth) { bad('too-deep'); out.push(flatText(x)); continue; }
      switch (x.t) {
        case 'em': case 'b': case 'fn': out.push({ t: x.t, c: inlines(x.c, depth + 1) }); break;
        case 'code': { const s = str(x.s); if (s !== null) out.push({ t: 'code', s }); else bad('inline-code'); break; }
        case 'math': { const s = str(x.s, 5000); if (s !== null) out.push(x.d ? { t: 'math', s, d: true } : { t: 'math', s }); else bad('math'); break; }
        case 'a': {
          const href = safeHref(x.href);
          const c = inlines(x.c, depth + 1);
          if (href) out.push({ t: 'a', href, c }); else { bad('unsafe-link'); out.push(...c); }
          break;
        }
        case 'lean': out.push({ t: 'lean', c: code(x.c, depth + 1) }); break;
        default: bad('inline-type'); { const t = flatText(x); if (t) out.push(t); }
      }
    }
    return out;
  }
  function blocks(xs, depth, max = LIMITS.items) {
    const out = [];
    for (const x of arr(xs, max, 'long-array')) {
      if (!budget()) break;
      if (!isObj(x)) { bad('block'); continue; }
      if (depth > LIMITS.depth) { bad('too-deep'); continue; }
      switch (x.t) {
        case 'h': out.push({ t: 'h', n: int(x.n, 1, 4) ?? 4, c: inlines(x.c, depth + 1) }); break;
        case 'p': out.push({ t: 'p', c: inlines(x.c, depth + 1) }); break;
        case 'ul': case 'ol': {
          const b = { t: x.t, c: arr(x.c, LIMITS.items).map((it) => blocks(it, depth + 1)) };
          if (x.t === 'ol') b.start = int(x.start, 0, 1e6) ?? 1;
          out.push(b); break;
        }
        case 'dl': out.push({ t: 'dl', c: arr(x.c, LIMITS.items).filter(isObj).map((it) => ({ term: inlines(it.term, depth + 1), desc: blocks(it.desc, depth + 1) })) }); break;
        case 'quote': case 'doc': out.push({ t: x.t, c: blocks(x.c, depth + 1) }); break;
        case 'pre': { const s = str(x.s); if (s !== null) out.push({ t: 'pre', s }); else bad('pre'); break; }
        case 'math': { const s = str(x.s, 5000); if (s !== null) out.push({ t: 'math', s }); else bad('math'); break; }
        case 'lean': out.push({ t: 'lean', c: code(x.c, depth + 1) }); break;
        case 'out': { const s = str(x.s); if (s !== null) out.push({ t: 'out', sev: SEVS.has(x.sev) ? x.sev : 'info', s }); else bad('out'); break; }
        case 'hr': out.push({ t: 'hr' }); break;
        default: bad('block-type');
      }
    }
    return out;
  }

  // ---------- tables ----------
  const hovers = [];
  for (const h of arr(raw.hovers, LIMITS.hovers, 'hovers')) {
    if (!isObj(h)) { bad('hover'); hovers.push({ k: 'term' }); continue; }
    const r = { k: HOVER_KINDS.has(h.k) ? h.k : (bad('hover-kind'), 'term') };
    const n = str(h.n, LIMITS.short); if (n) r.n = n;
    const sig = str(h.sig, LIMITS.sig); if (sig) r.sig = sig;
    if (h.doc !== undefined) r.doc = blocks(h.doc, 1, 200);
    hovers.push(r);
  }
  const goals = [];
  for (const gs of arr(raw.goals, LIMITS.goals, 'goals')) {
    if (!Array.isArray(gs)) { bad('goalset'); goals.push([]); continue; }
    goals.push(arr(gs, LIMITS.goalsPerSet, 'goals').map((g) => goal(g, 1)).filter(Boolean));
  }
  const meta = {};
  if (isObj(raw.meta)) {
    for (const k of META_STR) { const s = str(raw.meta[k], LIMITS.short); if (s) meta[k] = s; }
    if (Array.isArray(raw.meta.authors)) meta.authors = raw.meta.authors.slice(0, 8).map((a) => str(a, LIMITS.short)).filter(Boolean);
  }
  const body = blocks(raw.body, 0, LIMITS.body);
  return { doc: { meta, body, hovers, goals }, problems: [...probs].map(([kind, count]) => ({ kind, count })) };
}
