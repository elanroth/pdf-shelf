// Cover art for Shelf. Contract: DESIGN.md, "covers.js".
//
// Every cover is a pure function of a small JSON spec { art: <family>, ...params } and comes out as SVG with
// viewBox 0 0 300 400. The art stays inside y = 20..250; the app sets the title in HTML below or over it.
// No <style>, no style attributes (strict CSP), no ids, no gradients or markers: everything is plain shapes.
//
// Colour. Each shape carries one of the classes cv-paper, cv-ink, cv-soft, cv-accent, cv-warm, a `color`
// presentation attribute with the light-mode hex as fallback, and fill/stroke="currentColor". The app's
// stylesheet sets `.cv-ink { color: var(--cv-ink) }` etc., which beats the presentation attribute, so covers
// follow light and dark. (var() inside presentation attributes is not relied on.)
//
// Families: towers, random, puzzle, lean, notes, cards, sealed, plain. See FAMILIES at the end for parameters.

const NS = 'http://www.w3.org/2000/svg';
const SERIF = "'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif";

export const PALETTE = {
  light: { paper: '#fbfaf6', ink: '#1f1b16', soft: '#bcb5a8', accent: '#5b3fa6', warm: '#c2410c' },
  dark: { paper: '#17151c', ink: '#ebe6dc', soft: '#5f5a52', accent: '#ab97ea', warm: '#f0874a' },
};

// One visual vocabulary for the whole series.
const S = {
  dot: 6.5,        // dot radius
  small: 2.4,      // grid / ellipsis dot
  ring: 11.5,      // ring radius around a dot
  line: 1.7,       // main stroke
  thin: 1.1,       // guides
  head: 7.5,       // arrowhead arm
  top: 30, bottom: 244, left: 30, right: 270,
};

// ---------------------------------------------------------------------------------------------------------
// Tiny element tree: built once, serialised to a string or to DOM nodes.

function el(tag, attrs = {}, kids = []) { return { tag, attrs, kids: kids.filter(Boolean) }; }

const r2 = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);

function paint(c, mode, pal) {
  // mode: 'fill' | 'stroke' | 'both'
  const a = { class: 'cv-' + c, color: pal[c] };
  if (mode === 'fill') { a.fill = 'currentColor'; a.stroke = 'none'; }
  else if (mode === 'stroke') { a.fill = 'none'; a.stroke = 'currentColor'; }
  else { a.fill = 'currentColor'; a.stroke = 'currentColor'; }
  return a;
}

function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

function toString(n) {
  if (typeof n === 'string') return esc(n);
  const attrs = Object.entries(n.attrs).filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => ` ${k}="${esc(r2(v))}"`).join('');
  if (!n.kids.length) return `<${n.tag}${attrs}/>`;
  return `<${n.tag}${attrs}>${n.kids.map(toString).join('')}</${n.tag}>`;
}

function toNode(n, doc) {
  if (typeof n === 'string') return doc.createTextNode(n);
  const e = doc.createElementNS(NS, n.tag);
  for (const [k, v] of Object.entries(n.attrs)) if (v !== undefined && v !== null) e.setAttribute(k, String(r2(v)));
  for (const k of n.kids) e.appendChild(toNode(k, doc));
  return e;
}

// ---------------------------------------------------------------------------------------------------------
// Drawing context: primitives plus a record of geometry for the lint.

function ctx(pal) {
  const out = [];
  const geo = { dots: [], curves: [], boxes: [] };
  const box = (x0, y0, x1, y1) => geo.boxes.push([Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]);
  const P = {
    out, geo, pal,
    dot(x, y, o = {}) {
      const r = o.r ?? S.dot, c = o.c || 'ink';
      if (o.hollow) {
        out.push(el('circle', { cx: x, cy: y, r, ...paint('paper', 'fill', pal) }));
        out.push(el('circle', { cx: x, cy: y, r: r - 0.6, 'stroke-width': S.line, ...paint(c, 'stroke', pal), opacity: o.o }));
      } else out.push(el('circle', { cx: x, cy: y, r, ...paint(c, 'fill', pal), opacity: o.o }));
      if (!o.free) geo.dots.push([x, y, r]);
      box(x - r, y - r, x + r, y + r);
    },
    circle(x, y, r, o = {}) {
      out.push(el('circle', { cx: x, cy: y, r, 'stroke-width': o.w ?? S.line, 'stroke-dasharray': o.dash, ...paint(o.c || 'accent', o.fill ? 'fill' : 'stroke', pal), opacity: o.o }));
      box(x - r, y - r, x + r, y + r);
    },
    rect(x, y, w, h, o = {}) {
      out.push(el('rect', { x, y, width: w, height: h, rx: o.rx, 'stroke-width': o.fill ? undefined : (o.w ?? S.line), 'stroke-dasharray': o.dash, ...paint(o.c || 'ink', o.fill ? 'fill' : 'stroke', pal), opacity: o.o }));
      box(x, y, x + w, y + h);
    },
    line(x1, y1, x2, y2, o = {}) {
      out.push(el('line', { x1, y1, x2, y2, 'stroke-width': o.w ?? S.line, 'stroke-linecap': 'round', 'stroke-dasharray': o.dash, ...paint(o.c || 'ink', 'stroke', pal), opacity: o.o }));
      box(x1, y1, x2, y2);
      if (o.track) geo.curves.push({ pts: [[x1, y1], [x2, y2]], ends: o.track });
    },
    path(d, o = {}) {
      out.push(el('path', { d, 'stroke-width': o.fill ? undefined : (o.w ?? S.line), 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-dasharray': o.dash, ...paint(o.c || 'ink', o.fill ? 'fill' : 'stroke', pal), opacity: o.o }));
      if (o.bbox) box(...o.bbox);
    },
    text(x, y, s, o = {}) {
      out.push(el('text', { x, y, 'font-family': SERIF, 'font-size': o.size ?? 16, 'font-style': o.italic === false ? undefined : 'italic', 'text-anchor': o.anchor || 'middle', ...paint(o.c || 'soft', 'fill', pal), opacity: o.o }, [s]));
      const w = (o.size ?? 16) * 0.5 * s.length;
      const x0 = o.anchor === 'start' ? x : o.anchor === 'end' ? x - w : x - w / 2;
      box(x0, y - (o.size ?? 16) * 0.75, x0 + w, y + 2);
    },
    // Quadratic arrow from a to b (points), trimmed by ta / tb at the ends; bend > 0 arcs to the left of travel.
    arrow(a, b, o = {}) {
      const [ax, ay] = a, [bx, by] = b;
      const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1;
      const bend = (o.bend ?? 0.28) * L;
      const cx = (ax + bx) / 2 + (dy / L) * bend, cy = (ay + by) / 2 - (dx / L) * bend;
      const ta = o.ta ?? S.dot + 5, tb = o.tb ?? S.dot + 5;
      const ua = unit(cx - ax, cy - ay), ub = unit(cx - bx, cy - by);
      const sx = ax + ua[0] * ta, sy = ay + ua[1] * ta, ex = bx + ub[0] * tb, ey = by + ub[1] * tb;
      const c = o.c || 'accent';
      out.push(el('path', { d: `M${r2(sx)} ${r2(sy)} Q${r2(cx)} ${r2(cy)} ${r2(ex)} ${r2(ey)}`, 'stroke-width': o.w ?? S.line, 'stroke-linecap': 'round', 'stroke-dasharray': o.dash, ...paint(c, 'stroke', pal), opacity: o.o }));
      const pts = [];
      for (let i = 0; i <= 24; i++) { const t = i / 24, m = 1 - t; pts.push([m * m * sx + 2 * m * t * cx + t * t * ex, m * m * sy + 2 * m * t * cy + t * t * ey]); }
      geo.curves.push({ pts, ends: [a, b] });
      for (const p of pts) box(p[0], p[1], p[0], p[1]);
      if (o.head !== false) {
        const [hx, hy] = unit(ex - cx, ey - cy);
        P.head(ex, ey, hx, hy, c, o.w);
      }
      if (o.cross) {
        // a small cross just short of the end: the map cannot be made
        const t = 0.82, m = 1 - t;
        const qx = m * m * sx + 2 * m * t * cx + t * t * ex, qy = m * m * sy + 2 * m * t * cy + t * t * ey;
        const k = 5;
        out.push(el('path', { d: `M${r2(qx - k)} ${r2(qy - k)} L${r2(qx + k)} ${r2(qy + k)} M${r2(qx - k)} ${r2(qy + k)} L${r2(qx + k)} ${r2(qy - k)}`, 'stroke-width': S.line, 'stroke-linecap': 'round', ...paint(o.crossC || 'warm', 'stroke', pal) }));
      }
      return { mid: [(sx + 2 * cx + ex) / 4, (sy + 2 * cy + ey) / 4] };
    },
    head(x, y, ux, uy, c = 'accent', w) {
      const k = S.head, ang = 0.5;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const l1 = [x - k * (ux * ca - uy * sa), y - k * (uy * ca + ux * sa)];
      const l2 = [x - k * (ux * ca + uy * sa), y - k * (uy * ca - ux * sa)];
      out.push(el('path', { d: `M${r2(l1[0])} ${r2(l1[1])} L${r2(x)} ${r2(y)} L${r2(l2[0])} ${r2(l2[1])}`, 'stroke-width': w ?? S.line, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...paint(c, 'stroke', pal) }));
    },
  };
  return P;
}

const unit = (x, y) => { const L = Math.hypot(x, y) || 1; return [x / L, y / L]; };

// Deterministic pseudo-random numbers from a string or number seed.
function hash(s) { let h = 2166136261 >>> 0; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
function rng(seed) { let a = hash(seed) || 1; return () => { a ^= a << 13; a >>>= 0; a ^= a >>> 17; a ^= a << 5; a >>>= 0; return a / 4294967296; }; }

// ---------------------------------------------------------------------------------------------------------
// towers: abelian p-groups as columns of dots.
// A tower of n dots is the cyclic group Z/p^n: the bottom dot is a generator x (height 0), the dot above it is px,
// and so on up to p^(n-1)x at height n-1, which lies in the socle. Multiplication by p moves up one level, rows are
// heights, so all bases sit on one ground line and the number of towers whose top dot is at height k is the Ulm
// invariant f(k). "inf" is the divisible part Z(p^inf): a tower with no top, every element of height infinity,
// drawn rising past every level and fading out. B (the source) is on the left, A (the target) on the right.

function parseRef(ref) {
  // 'b0.2' tower 0 row 2; 'b0.t' top; 'b0.1-2' rows 1..2; 'b0-2.1' towers 0..2 at row 1
  const m = /^([ab])(\d+)(?:-(\d+))?\.(t|\d+)(?:-(t|\d+))?$/.exec(ref);
  if (!m) throw new Error('bad ref ' + ref);
  return { g: m[1], t0: +m[2], t1: m[3] === undefined ? +m[2] : +m[3], r0: m[4], r1: m[5] === undefined ? m[4] : m[5] };
}

function treeLayout(node, slot) {
  // node: number (a leaf at that row) or [row, [children]]. Returns flat nodes with x offsets (in slots).
  const nodes = [];
  let leaf = 0;
  function walk(n, parent) {
    const row = Array.isArray(n) ? n[0] : n, kids = Array.isArray(n) ? n[1] : [];
    const me = { row, parent, x: 0 };
    nodes.push(me);
    if (!kids.length) { me.x = leaf++ * slot; return me; }
    const xs = kids.map((k) => walk(k, me).x);
    me.x = (Math.min(...xs) + Math.max(...xs)) / 2;
    return me;
  }
  walk(node, null);
  return { nodes, width: (leaf - 1) * slot };
}

function towers(spec, P) {
  const groups = [];
  for (const g of ['b', 'a']) {
    const v = spec[g];
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) groups.push({ g, towers: v.map((n) => (n === 'inf' ? Infinity : +n)) });
    else if (v.tree) groups.push({ g, tree: v.tree });
  }
  const gaps = (spec.gaps || []).map((x) => (typeof x === 'number' ? { row: x } : x));
  // vertical scale
  let maxRow = 0;
  for (const gr of groups) {
    if (gr.towers) for (const n of gr.towers) if (Number.isFinite(n)) maxRow = Math.max(maxRow, n - 1);
    if (gr.tree) { const t = treeLayout(gr.tree, 1); maxRow = Math.max(maxRow, ...t.nodes.map((n) => n.row)); }
  }
  const hasInf = groups.some((gr) => gr.towers && gr.towers.some((n) => !Number.isFinite(n)));
  const rowsShown = Math.max(spec.rows ?? 0, maxRow + (hasInf ? 2 : 0));
  const gapK = 1.25;
  const avail = 196;
  const dy = Math.min(spec.dy ?? 30, avail / Math.max(1, rowsShown + gapK * gaps.length));
  const extent = dy * (rowsShown + gapK * gaps.length);
  const base = spec.base ?? Math.min(232, Math.max(196, 138 + extent / 2));
  const gapBelow = (row) => gaps.filter((g) => g.row <= row).length;
  const Y = (row) => base - dy * row - gapK * dy * gapBelow(row);

  // horizontal layout
  let dx = spec.dx ?? 30;
  const gapX = spec.gapX ?? (groups.length > 1 ? 72 : 0);
  const nT = groups.reduce((s, gr) => s + (gr.towers ? gr.towers.length - 1 : 0), 0);
  const treeW = groups.reduce((s, gr) => s + (gr.tree ? treeLayout(gr.tree, spec.slot ?? 20).width : 0), 0);
  if (nT && nT * dx + treeW + gapX * (groups.length - 1) > 220) dx = Math.max(20, (220 - treeW - gapX * (groups.length - 1)) / nT);
  for (const gr of groups) {
    if (gr.towers) gr.width = (gr.towers.length - 1) * dx;
    else { gr.layout = treeLayout(gr.tree, spec.slot ?? 20); gr.width = gr.layout.width; }
  }
  const total = groups.reduce((s, gr) => s + gr.width, 0) + gapX * (groups.length - 1);
  let x = 150 - total / 2 + (spec.shift ?? 0);
  for (const gr of groups) { gr.x0 = x; x += gr.width + gapX; }
  const G = Object.fromEntries(groups.map((gr) => [gr.g, gr]));
  const TX = (g, t) => G[g].x0 + t * dx;
  const topRow = (g, t) => { const n = G[g].towers[t]; return Number.isFinite(n) ? n - 1 : rowsShown; };
  const rowOf = (g, t, r) => (r === 't' ? topRow(g, t) : +r);
  const pt = (ref) => { const q = parseRef(ref); return [TX(q.g, q.t0), Y(rowOf(q.g, q.t0, q.r0))]; };

  const left = Math.min(...groups.map((gr) => gr.x0)) - 22, right = Math.max(...groups.map((gr) => gr.x0 + gr.width)) + 22;

  // bands (a highlighted level) and windows (a range of levels)
  for (const b of [].concat(spec.band ?? [])) {
    const y = Y(b);
    P.rect(left - 4, y - dy * 0.42, right - left + 8, dy * 0.84, { fill: true, c: 'accent', o: 0.11, rx: dy * 0.42 });
  }
  if (spec.window) {
    const [r0, r1] = spec.window, y0 = Y(r1) - dy * 0.5, y1 = Y(r0) + dy * 0.5;
    P.rect(left - 4, y0, right - left + 8, y1 - y0, { fill: true, c: 'accent', o: 0.09, rx: 10 });
  }
  // limit gaps: a dashed line across, a small vertical ellipsis in every tower that passes it
  for (const g of gaps) {
    const y = (Y(g.row) + Y(g.row - 1)) / 2;
    P.line(left - 6, y, right + 6, y, { w: S.thin, c: 'soft', dash: '2 4' });
    if (g.label) P.text(right + 10, y + 5, g.label, { anchor: 'start', size: 14, italic: false });
  }
  // height lines through a row
  for (const l of [].concat(spec.line ?? [])) {
    const row = typeof l === 'number' ? l : l.row;
    const y = Y(row);
    P.line(left - 8, y, right + 8, y, { w: S.thin, c: (l && l.c) || 'accent', dash: '5 4', o: 0.9 });
    if (l && l.label) P.text(right + 12, y + 5, l.label, { anchor: 'start', size: 14, italic: false });
  }
  // links: faint level lines joining equal rows across the two groups
  if (spec.links && G.a && G.b) {
    const rows = Math.min(...[G.a, G.b].map((gr) => Math.max(...gr.towers.map((n) => (Number.isFinite(n) ? n : 1))))) - 1;
    for (let r = 0; r <= rows; r++) {
      const y = Y(r);
      P.line(G.b.x0 + G.b.width + 14, y, G.a.x0 - 14, y, { w: S.thin, c: 'soft', dash: '1 4' });
    }
  }
  // ground lines
  if (spec.ground !== false) for (const gr of groups) {
    P.line(gr.x0 - 15, base + 18, gr.x0 + gr.width + 15, base + 18, { w: S.thin, c: 'soft' });
  }

  const fadeGroup = (g) => (spec.fade === g ? 'soft' : null);
  const dotStyle = {};
  const setStyle = (list, k, v) => { for (const ref of [].concat(list ?? [])) { const q = parseRef(ref); for (let t = q.t0; t <= q.t1; t++) { const a = rowOf(q.g, t, q.r0), b = rowOf(q.g, t, q.r1); for (let r = Math.min(a, b); r <= Math.max(a, b); r++) (dotStyle[`${q.g}${t}.${r}`] ||= {})[k] = v; } } };
  setStyle(spec.accent, 'c', 'accent');
  setStyle(spec.warm, 'c', 'warm');
  setStyle(spec.soft, 'c', 'soft');
  setStyle(spec.hollow, 'hollow', true);
  setStyle(spec.hide, 'hide', true);

  // stems (thin connectors x -> px) and dots
  for (const gr of groups) {
    if (gr.tree) {
      const root = gr.layout.nodes[0];
      for (const n of gr.layout.nodes) {
        const x = gr.x0 + n.x, y = Y(n.row);
        if (n.parent) {
          const px = gr.x0 + n.parent.x, py = Y(n.parent.row);
          const [ux, uy] = unit(px - x, py - y);
          P.line(x + ux * (S.dot + 3), y + uy * (S.dot + 3), px - ux * (S.dot + 3), py - uy * (S.dot + 3), { w: S.thin, c: 'soft' });
        }
      }
      for (const n of gr.layout.nodes) P.dot(gr.x0 + n.x, Y(n.row), n === root ? { hollow: true, c: 'ink' } : { c: fadeGroup(gr.g) || 'ink' });
      continue;
    }
    gr.towers.forEach((n, t) => {
      const x = TX(gr.g, t);
      const inf = !Number.isFinite(n);
      const top = inf ? rowsShown : n - 1;
      const st = spec.stems ?? 'soft';
      for (let r = 0; r <= top; r++) {
        const y = Y(r);
        const ds = dotStyle[`${gr.g}${t}.${r}`] || {};
        if (ds.hide) continue;
        let o;
        if (inf) { const fromTop = top - r; o = fromTop >= 3 ? undefined : [0.18, 0.4, 0.68][fromTop]; }
        if (st && r < top && !(dotStyle[`${gr.g}${t}.${r + 1}`] || {}).hide) {
          const y2 = Y(r + 1);
          const gapped = y - y2 > dy * 1.5;
          if (gapped) {
            // ellipsis through a limit gap
            for (let k = 1; k <= 3; k++) P.dot(x, y - (y - y2) * k / 4, { r: 1.6, c: 'ink', free: true, o });
          } else if (st !== 'none') {
            P.line(x, y - S.dot - 3, x, y2 + S.dot + 3, { w: S.thin, c: st, o: inf ? o : undefined });
          }
        }
        P.dot(x, y, { c: ds.c || fadeGroup(gr.g) || (inf ? spec.infC || 'ink' : 'ink'), hollow: ds.hollow, o });
      }
    });
  }

  // rings: around one dot, or a capsule around a run of dots in a tower or along a row
  const ringOne = (ref, o) => {
    const q = parseRef(ref);
    const x0 = TX(q.g, q.t0), x1 = TX(q.g, q.t1);
    const ra = rowOf(q.g, q.t0, q.r0), rb = rowOf(q.g, q.t0, q.r1);
    const y0 = Y(Math.max(ra, rb)), y1 = Y(Math.min(ra, rb));
    const R = S.ring;
    if (x0 === x1 && y0 === y1) P.circle(x0, y0, R, { c: o.c, dash: o.dash });
    else P.rect(x0 - R, y0 - R, x1 - x0 + 2 * R, y1 - y0 + 2 * R, { rx: R, c: o.c || 'accent', dash: o.dash });
  };
  for (const r of [].concat(spec.ring ?? [])) ringOne(typeof r === 'string' ? r : r.at, { c: r.c || 'accent' });
  for (const r of [].concat(spec.dring ?? [])) ringOne(typeof r === 'string' ? r : r.at, { c: r.c || 'accent', dash: '3 3.2' });

  // arrows between dots
  for (const a of [].concat(spec.arrows ?? [])) {
    const p = pt(a.from), q = pt(a.to);
    const kind = a.kind || 'map';
    const ta = a.ta ?? (a.ringFrom ? S.ring + 4 : S.dot + 5), tb = a.tb ?? (a.ringTo ? S.ring + 5 : S.dot + 6);
    if (kind === 'p') P.arrow(p, q, { bend: 0, c: a.c || 'soft', w: S.thin, ta, tb });
    else if (kind === 'fail') P.arrow(p, q, { bend: a.bend ?? 0.3, c: a.c || 'ink', dash: '4 4', head: false, cross: true, ta, tb });
    else P.arrow(p, q, { bend: a.bend ?? 0.3, c: a.c || 'accent', dash: a.dash, ta, tb });
  }
  if (spec.labels) {
    for (const gr of groups) P.text(gr.x0 + gr.width / 2, base + 40, gr.g.toUpperCase(), { size: 17, c: 'soft' });
  }
}

// ---------------------------------------------------------------------------------------------------------
// random: Omega, left-c.e. approximations, Sigma_3.

function random(spec, P) {
  const kind = spec.kind || 'omega';
  if (kind === 'omega') return omegaTree(spec, P);
  if (kind === 'leftce') return leftce(spec, P);
  if (kind === 'sigma3') return sigma3(spec, P);
  if (kind === 'mltest') return mltest(spec, P);
  throw new Error('random kind ' + kind);
}

// Binary tree of strings; a prefix-free set of nodes (the halting programs of a prefix-free machine) with their cones.
// The bar underneath is [0,1] with the dyadic intervals of those cones filled: their total length is Omega.
function omegaTree(spec, P) {
  const depth = spec.depth ?? 4;
  const set = spec.set ?? ['00', '011', '10', '1101'];
  for (const a of set) for (const b of set) if (a !== b && b.startsWith(a)) throw new Error('omega set not prefix-free');
  const x0 = 40, x1 = 260, yTop = 40, yBot = 196;
  const pos = (s) => {
    const d = s.length, n = d ? parseInt(s, 2) : 0;
    return [x0 + (x1 - x0) * (n + 0.5) / 2 ** d, yTop + (yBot - yTop) * d / depth];
  };
  const inCone = (s) => set.some((a) => s.startsWith(a));
  const isRoot = (s) => set.includes(s);
  const all = [''];
  for (let d = 1; d <= depth; d++) for (let n = 0; n < 2 ** d; n++) all.push(n.toString(2).padStart(d, '0'));
  for (const s of all) if (s.length < depth) for (const b of '01') {
    const t = s + b, [ax, ay] = pos(s), [bx, by] = pos(t);
    const cone = inCone(t) && !isRoot(t);
    P.line(ax, ay, bx, by, { w: S.thin, c: cone ? 'accent' : 'soft', o: cone ? 0.75 : undefined });
  }
  for (const s of all) {
    const [x, y] = pos(s);
    const r = Math.max(2, 5.2 - s.length * 0.62);
    if (isRoot(s)) P.dot(x, y, { r: 5.6, c: 'accent' });
    else if (inCone(s)) P.dot(x, y, { r, c: 'accent', o: 0.75, free: true });
    else P.dot(x, y, { r, c: 'ink', free: true });
  }
  for (const a of set) { const [x, y] = pos(a); P.circle(x, y, 10, { c: 'accent', w: S.thin }); }
  // the unit interval
  const yb = 228;
  P.line(x0, yb, x1, yb, { w: S.thin, c: 'soft' });
  P.line(x0, yb - 5, x0, yb + 5, { w: S.thin, c: 'soft' });
  P.line(x1, yb - 5, x1, yb + 5, { w: S.thin, c: 'soft' });
  for (const a of set) {
    const n = parseInt(a, 2), d = a.length;
    const u0 = x0 + (x1 - x0) * n / 2 ** d, u1 = x0 + (x1 - x0) * (n + 1) / 2 ** d;
    P.line(u0 + 1.5, yb, u1 - 1.5, yb, { w: 4, c: 'accent' });
  }
}

// A left-c.e. real: a computable non-decreasing sequence of rationals creeping up to its limit, which it never
// reaches. Late jumps can be large: the convergence is not computably fast.
function leftce(spec, P) {
  const R = rng(spec.seed ?? 'leftce');
  const steps = spec.steps ?? 13;
  const x0 = 46, x1 = 254, yLo = 226, yLim = 62;
  let v = 0;
  const vals = [];
  for (let i = 0; i < steps; i++) {
    const room = 1 - v;
    const jump = room * (i === 0 ? 0.18 : (R() < 0.25 ? 0.42 + R() * 0.2 : 0.06 + R() * 0.22));
    v += jump; vals.push(v);
  }
  const X = (i) => x0 + (x1 - x0) * i / (steps - 1 + 1.2), Yv = (v) => yLo - (yLo - yLim) * v;
  P.line(x0 - 14, yLim, x1 + 10, yLim, { w: S.thin, c: 'accent', dash: '5 4' });
  P.line(x0 - 14, yLo + 14, x1 + 10, yLo + 14, { w: S.thin, c: 'soft' });
  let d = '';
  vals.forEach((u, i) => {
    const x = X(i), y = Yv(u);
    d += i === 0 ? `M${r2(x)} ${r2(y)}` : ` V${r2(y)}`;
    d += ` H${r2(X(i + 1))}`;
  });
  P.path(d, { w: S.thin, c: 'soft' });
  vals.forEach((u, i) => P.dot(X(i), Yv(u), { r: 4.6, c: 'ink' }));
  if (spec.glyph !== false) P.text(x0 - 18, yLim + 5, spec.glyph || 'Ω', { anchor: 'end', size: 17, c: 'accent' });
}

// Sigma_3 = there is a row i such that for every j there is a stage k: row i fires infinitely often.
// Rows are candidate witnesses, columns are stages; one row keeps firing to the edge, the others stop.
function sigma3(spec, P) {
  const R = rng(spec.seed ?? 'sigma3');
  const rows = spec.rows ?? 6, cols = spec.cols ?? 13, win = spec.win ?? 3;
  const x0 = 54, x1 = 246, y0 = 52, y1 = 220;
  const X = (j) => x0 + (x1 - x0) * j / (cols - 1), Yr = (i) => y0 + (y1 - y0) * i / (rows - 1);
  const fires = [];
  for (let i = 0; i < rows; i++) {
    const row = new Array(cols).fill(false);
    if (i === win) { for (let j = 1; j < cols; j++) row[j] = (j % 2 === 1) || R() < 0.3; }
    else { const stop = 2 + Math.floor(R() * (cols * 0.6)); for (let j = 0; j < stop; j++) row[j] = R() < 0.45; }
    fires.push(row);
  }
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const on = fires[i][j];
    if (on) P.dot(X(j), Yr(i), { r: 4.4, c: i === win ? 'accent' : 'ink' });
    else P.dot(X(j), Yr(i), { r: 1.6, c: 'soft', free: true });
  }
  // the winning row runs on past the edge
  for (let k = 1; k <= 3; k++) P.dot(x1 + 9 + k * 7, Yr(win), { r: 1.6, c: 'accent', free: true });
  P.line(x0 - 16, Yr(win) - 13, x0 - 16, Yr(win) + 13, { w: S.line, c: 'accent' });
}

// A Martin-Lof test: open sets U_1 > U_2 > ... of measure at most 2^-n; a random point escapes from some level on.
function mltest(spec, P) {
  const R = rng(spec.seed ?? 'ml');
  const levels = spec.levels ?? 6, x0 = 40, x1 = 260;
  const pt = spec.point ?? 0.62;
  const px = x0 + (x1 - x0) * pt;
  let cur = [[0.08, 0.92]];
  for (let n = 1; n <= levels; n++) {
    const y = 40 + (n - 1) * 34;
    P.line(x0, y, x1, y, { w: S.thin, c: 'soft', o: 0.6 });
    for (const [a, b] of cur) P.line(x0 + (x1 - x0) * a, y, x0 + (x1 - x0) * b, y, { w: 4, c: 'accent', o: 1 - n * 0.08 });
    // shrink: keep sub-intervals of half the measure, avoiding the point after the second level
    const next = [];
    for (const [a, b] of cur) {
      const w = (b - a), k = 0.3 + R() * 0.15;
      const c1 = a + w * R() * (1 - k);
      let s = [c1, c1 + w * k];
      if (n >= 2 && s[0] <= pt && pt <= s[1]) s = pt - a > b - pt ? [a, a + w * k * 0.9] : [b - w * k * 0.9, b];
      next.push(s);
    }
    cur = next;
  }
  P.line(px, 30, px, 40 + (levels - 1) * 34 + 14, { w: S.thin, c: 'ink', dash: '2 3' });
  P.dot(px, 40 + (levels - 1) * 34 + 26, { r: 5.6, c: 'ink' });
}

// ---------------------------------------------------------------------------------------------------------
// puzzle: grids and figures that look like the puzzles in a document, without any answers.

function gridLines(P, x, y, n, m, cell, o = {}) {
  for (let i = 0; i <= n; i++) P.line(x, y + i * cell, x + m * cell, y + i * cell, { w: S.thin, c: o.c || 'soft' });
  for (let j = 0; j <= m; j++) P.line(x + j * cell, y, x + j * cell, y + n * cell, { w: S.thin, c: o.c || 'soft' });
}

// Cages as lists of [row, col] cells; thick borders where neighbouring cells are in different cages.
function cageBorders(P, x, y, n, cell, cages, o = {}) {
  const id = {};
  cages.forEach((cg, k) => cg.forEach(([r, c]) => { id[r + ',' + c] = k; }));
  const at = (r, c) => id[r + ',' + c];
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const me = at(r, c);
    if (c + 1 < n && at(r, c + 1) !== me) d += `M${x + (c + 1) * cell} ${y + r * cell}V${y + (r + 1) * cell}`;
    if (r + 1 < n && at(r + 1, c) !== me) d += `M${x + c * cell} ${y + (r + 1) * cell}H${x + (c + 1) * cell}`;
  }
  P.path(d, { w: o.w ?? 2.4, c: o.c || 'ink' });
  P.rect(x, y, n * cell, n * cell, { w: o.w ?? 2.4, c: o.c || 'ink' });
}

const KENKEN4 = [[[0, 0], [1, 0]], [[0, 1], [0, 2]], [[0, 3], [1, 3], [2, 3]], [[1, 1], [1, 2]], [[2, 0], [3, 0], [3, 1]], [[2, 1], [2, 2]], [[3, 2], [3, 3]]];
const KENKEN5 = [[[0, 0], [0, 1]], [[0, 2], [1, 2]], [[0, 3], [0, 4]], [[1, 0], [2, 0]], [[1, 1], [2, 1], [2, 2]], [[1, 3], [1, 4], [2, 4]], [[2, 3], [3, 3]], [[3, 0], [4, 0], [4, 1]], [[3, 1], [3, 2]], [[3, 4], [4, 4]], [[4, 2], [4, 3]]];

function puzzle(spec, P) {
  const kind = spec.kind || 'kenken';
  const f = PUZ[kind];
  if (!f) throw new Error('puzzle kind ' + kind);
  f(spec, P);
}

const PUZ = {
  kenken(spec, P, box) {
    const n = spec.n ?? 4;
    const cages = spec.cages ?? (n === 5 ? KENKEN5 : KENKEN4);
    const size = box?.size ?? (n === 5 ? 190 : 176), cell = size / n;
    const x = box?.x ?? 150 - size / 2, y = box?.y ?? 138 - size / 2;
    gridLines(P, x, y, n, n, cell);
    cageBorders(P, x, y, n, cell, cages, { w: box ? 1.8 : 2.4 });
    const ops = spec.ops ?? ['+', '×', '−', '÷'];
    if (!box) cages.forEach((cg, k) => {
      const [r, c] = cg.reduce((m, rc) => (rc[0] < m[0] || (rc[0] === m[0] && rc[1] < m[1]) ? rc : m));
      P.text(x + c * cell + 7, y + r * cell + 17, ops[k % ops.length], { anchor: 'start', size: 14, italic: false, c: k === (spec.hi ?? 2) ? 'accent' : 'soft' });
    });
    if (spec.hi !== undefined && !box) {
      const cg = cages[spec.hi];
      for (const [r, c] of cg) P.rect(x + c * cell + 3, y + r * cell + 3, cell - 6, cell - 6, { fill: true, c: 'accent', o: 0.1, rx: 3 });
    }
  },
  killer(spec, P) {
    // a killer-sudoku corner: dashed cages inside a 6x6 window of a 9x9 grid, a few shaded
    const n = 6, size = 192, cell = size / n, x = 150 - size / 2, y = 138 - size / 2;
    gridLines(P, x, y, n, n, cell);
    P.path(`M${x + 3 * cell} ${y}V${y + size}M${x} ${y + 3 * cell}H${x + size}`, { w: 2.2, c: 'ink' });
    P.rect(x, y, size, size, { w: 2.2, c: 'ink' });
    const R = rng(spec.seed ?? 'killer');
    const cages = spec.cages ?? [[[0, 0], [0, 1], [1, 0]], [[0, 2], [0, 3]], [[1, 1], [1, 2], [2, 2]], [[0, 4], [0, 5], [1, 5]], [[2, 0], [3, 0]], [[3, 1], [3, 2], [4, 2]], [[1, 3], [2, 3], [2, 4]], [[4, 0], [5, 0], [5, 1]], [[3, 4], [3, 5], [4, 5]], [[5, 3], [5, 4]]];
    cages.forEach((cg, k) => {
      const tint = k % 3 === 0 ? 'accent' : null;
      for (const [r, c] of cg) {
        if (tint) P.rect(x + c * cell + 4, y + r * cell + 4, cell - 8, cell - 8, { fill: true, c: 'accent', o: 0.12, rx: 2 });
      }
      const set = new Set(cg.map(([r, c]) => r + ',' + c));
      let d = '';
      const i = 5;
      for (const [r, c] of cg) {
        const L = x + c * cell + i, Rr = x + (c + 1) * cell - i, T = y + r * cell + i, B = y + (r + 1) * cell - i;
        if (!set.has(r + ',' + (c - 1))) d += `M${L} ${T}V${B}`;
        if (!set.has(r + ',' + (c + 1))) d += `M${Rr} ${T}V${B}`;
        if (!set.has(r - 1 + ',' + c)) d += `M${L} ${T}H${Rr}`;
        if (!set.has(r + 1 + ',' + c)) d += `M${L} ${B}H${Rr}`;
      }
      P.path(d, { w: 1.1, c: k % 3 === 0 ? 'accent' : 'ink', dash: '2.5 2.5' });
      R();
    });
  },
  kakuro(spec, P) {
    // black clue cells with a diagonal, white cells to fill
    const n = 6, size = 186, cell = size / n, x = 150 - size / 2, y = 138 - size / 2;
    const black = spec.black ?? ['0,0', '0,1', '0,4', '1,0', '0,5', '2,3', '3,2', '4,0', '5,0', '4,5', '5,5', '5,4', '3,0'];
    const clue = new Set(spec.clues ?? ['0,1', '1,0', '0,4', '0,5', '2,3', '3,2', '4,5', '3,0']);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      const X = x + c * cell, Yy = y + r * cell;
      if (black.includes(r + ',' + c)) {
        P.rect(X, Yy, cell, cell, { fill: true, c: 'ink', o: 0.86 });
        if (clue.has(r + ',' + c)) P.line(X + 2, Yy + 2, X + cell - 2, Yy + cell - 2, { w: 1.2, c: 'paper' });
      }
    }
    gridLines(P, x, y, n, n, cell, { c: 'ink' });
  },
  logicgrid(spec, P, box) {
    // Einstein-style grid: a staircase of k x k blocks, with a few crosses and one circle (no real answer)
    const k = spec.k ?? 5, cell = box?.cell ?? 13;
    const blocks = spec.blocks ?? 3;
    const W = cell * k * blocks;
    const x = box?.x ?? 150 - W / 2 + 5, y = box?.y ?? 138 - W / 2 + 5;
    const R = rng(spec.seed ?? 'grid');
    for (let bi = 0; bi < blocks; bi++) for (let bj = 0; bj < blocks - bi; bj++) {
      const X = x + bj * k * cell, Yy = y + bi * k * cell;
      gridLines(P, X, Yy, k, k, cell);
      P.rect(X, Yy, k * cell, k * cell, { w: S.line, c: 'ink' });
      if (spec.marks !== false) {
        const circ = Math.floor(R() * k), circR = Math.floor(R() * k);
        const filled = spec.filled ? 1 : 0.18;
        for (let r = 0; r < k; r++) for (let c = 0; c < k; c++) {
          const cx = X + c * cell + cell / 2, cy = Yy + r * cell + cell / 2;
          if (spec.filled && r === (circR + c) % k) P.dot(cx, cy, { r: 2.8, c: 'accent', free: true });
          else if (spec.filled ? true : (R() < filled && !(r === circR && c === circ))) {
            const q = cell * 0.2;
            P.path(`M${cx - q} ${cy - q}L${cx + q} ${cy + q}M${cx - q} ${cy + q}L${cx + q} ${cy - q}`, { w: 1, c: 'soft' });
          }
        }
        if (!spec.filled && bi === 0 && bj === 0) P.circle(X + circ * cell + cell / 2, Yy + circR * cell + cell / 2, cell * 0.3, { c: 'accent', w: 1.4 });
      }
    }
    if (!box) {
      // header ticks: the category labels, as short strokes
      for (let j = 0; j < blocks; j++) P.line(x + j * k * cell + 4, y - 9, x + (j + 1) * k * cell - 4, y - 9, { w: 2.2, c: j === 0 ? 'accent' : 'soft' });
      for (let i = 0; i < blocks; i++) P.line(x - 9, y + i * k * cell + 4, x - 9, y + (i + 1) * k * cell - 4, { w: 2.2, c: i === 0 ? 'accent' : 'soft' });
    }
  },
  hooks(spec, P) {
    // Jane Street "Hooks": an n x n grid cut into nested L-shaped hooks, a few cells shaded
    const n = spec.n ?? 7, size = 189, cell = size / n, x = 150 - size / 2, y = 138 - size / 2;
    gridLines(P, x, y, n, n, cell);
    const R = rng(spec.seed ?? 'hooks');
    // corners: alternate so hooks nest toward one cell
    let r0 = 0, c0 = 0, r1 = n - 1, c1 = n - 1;
    let d = '';
    const shaded = [];
    for (let k = 0; k < n; k++) {
      const corner = spec.corners ? spec.corners[k] : Math.floor(R() * 4);
      // the hook is row/col at one corner of the current square [r0..r1]x[c0..c1]
      const top = corner < 2, lefty = corner % 2 === 0;
      const hr = top ? r0 : r1, hc = lefty ? c0 : c1;
      // border separating the hook from the rest
      const nr0 = top ? r0 + 1 : r0, nr1 = top ? r1 : r1 - 1, nc0 = lefty ? c0 + 1 : c0, nc1 = lefty ? c1 : c1 - 1;
      if (k < n - 1) {
        const yy = top ? y + nr0 * cell : y + (nr1 + 1) * cell;
        const xx = lefty ? x + nc0 * cell : x + (nc1 + 1) * cell;
        d += `M${x + nc0 * cell} ${yy}H${x + (nc1 + 1) * cell}M${xx} ${y + nr0 * cell}V${y + (nr1 + 1) * cell}`;
      }
      if (R() < 0.5) shaded.push([hr, Math.min(c1, Math.max(c0, Math.floor(c0 + R() * (c1 - c0 + 1))))]);
      r0 = nr0; r1 = nr1; c0 = nc0; c1 = nc1;
    }
    for (const [r, c] of spec.shaded ?? shaded) P.rect(x + c * cell + 2, y + r * cell + 2, cell - 4, cell - 4, { fill: true, c: 'ink', o: 0.82 });
    P.path(d, { w: 2.2, c: 'ink' });
    P.rect(x, y, size, size, { w: 2.2, c: 'ink' });
    if (spec.hi) { const [r, c] = spec.hi; P.rect(x + c * cell + 2, y + r * cell + 2, cell - 4, cell - 4, { fill: true, c: 'accent', o: 0.85 }); }
  },
  knights(spec, P, box) {
    // islanders: knights (solid) and knaves (hollow) are not told apart; each says something (a speech bubble)
    const k = spec.k ?? 3;
    const bx = box?.x ?? 150, by = box?.y ?? 150, sc = box?.s ?? 1;
    const gap = 72 * sc;
    for (let i = 0; i < k; i++) {
      const x = bx + (i - (k - 1) / 2) * gap, y = by + 40 * sc;
      P.circle(x, y - 22 * sc, 11 * sc, { c: 'ink', w: S.line });
      P.path(`M${x - 20 * sc} ${y + 30 * sc}Q${x - 20 * sc} ${y - 4 * sc} ${x} ${y - 4 * sc}Q${x + 20 * sc} ${y - 4 * sc} ${x + 20 * sc} ${y + 30 * sc}`, { c: 'ink', bbox: [x - 20 * sc, y - 4 * sc, x + 20 * sc, y + 30 * sc] });
      if (i !== (spec.silent ?? -1)) {
        const qx = x + 4 * sc, qy = y - 74 * sc, w = 46 * sc, h = 30 * sc;
        const c = i === (spec.hi ?? 1) ? 'accent' : 'soft';
        P.path(`M${qx - w / 2 + 8 * sc} ${qy}H${qx + w / 2 - 8 * sc}Q${qx + w / 2} ${qy} ${qx + w / 2} ${qy + 8 * sc}V${qy + h - 8 * sc}Q${qx + w / 2} ${qy + h} ${qx + w / 2 - 8 * sc} ${qy + h}H${qx - 2 * sc}L${x - 6 * sc} ${qy + h + 9 * sc}L${qx - 10 * sc} ${qy + h}H${qx - w / 2 + 8 * sc}Q${qx - w / 2} ${qy + h} ${qx - w / 2} ${qy + h - 8 * sc}V${qy + 8 * sc}Q${qx - w / 2} ${qy} ${qx - w / 2 + 8 * sc} ${qy}Z`, { c, w: S.line, bbox: [qx - w / 2, qy, qx + w / 2, qy + h + 9 * sc] });
        if (!box) P.text(qx, qy + h * 0.72, ['?', '¬', '∨'][i % 3], { size: 16, c, italic: false });
      }
    }
  },
  caskets(spec, P, box) {
    const bx = box?.x ?? 150, by = box?.y ?? 150, sc = box?.s ?? 1;
    for (let i = 0; i < 3; i++) {
      const x = bx + (i - 1) * 66 * sc, y = by;
      const w = 48 * sc, h = 30 * sc;
      P.rect(x - w / 2, y - h / 2, w, h, { rx: 3 * sc, c: 'ink', w: S.line });
      P.path(`M${x - w / 2} ${y - h / 2}Q${x} ${y - h / 2 - 20 * sc} ${x + w / 2} ${y - h / 2}`, { c: 'ink', bbox: [x - w / 2, y - h / 2 - 12 * sc, x + w / 2, y] });
      P.dot(x, y - 2 * sc, { r: 2.6 * sc, c: i === (spec.hi ?? 0) ? 'warm' : 'ink', free: true });
    }
  },
  mosaic(spec, P) {
    // a chooser: four small puzzles in a 2 x 2 arrangement
    const cell = 100;
    P.rect(46, 34, cell, cell, { w: 0, c: 'paper', fill: true });
    PUZ.kenken({ n: 4 }, P, { x: 50, y: 40, size: 90 });
    PUZ.logicgrid({ k: 3, blocks: 2, seed: spec.seed }, P, { x: 160, y: 40, cell: 15 });
    PUZ.knights({ k: 2, hi: 0 }, P, { x: 95, y: 188, s: 0.62 });
    PUZ.caskets({ hi: 2 }, P, { x: 205, y: 206, s: 0.6 });
  },
  answers(spec, P) {
    PUZ.logicgrid({ ...spec, filled: true }, P);
  },
};

// ---------------------------------------------------------------------------------------------------------
// lean: proofs, terms, frames.

function lean(spec, P) {
  const kind = spec.kind || 'proof';
  if (kind === 'kripke') return kripke(spec, P);
  if (kind === 'lattice') return lattice(spec, P);
  if (kind === 'kernel') return kernel(spec, P);
  return proofTree(spec, P);
}

// A proof tree: the goal at the root (under a turnstile), premises above inference bars; closed leaves are ringed.
function proofTree(spec, P) {
  const closed = spec.closed ?? 3;
  const bar = (x, y, w) => P.line(x - w / 2, y, x + w / 2, y, { w: S.line, c: 'ink' });
  const leaves = [[78, 78], [128, 78], [178, 78], [228, 78]];
  leaves.forEach(([x, y], i) => { P.dot(x, y, { c: i < closed ? 'accent' : 'ink', hollow: i >= closed }); if (i < closed) P.circle(x, y, S.ring, { c: 'accent' }); });
  bar(103, 108, 86); bar(203, 108, 86);
  P.dot(103, 136); P.dot(203, 136);
  bar(153, 166, 160);
  P.dot(170, 198, { r: 7 });
  P.text(138, 209, '⊢', { size: 30, c: 'ink', italic: false });
}

// Kripke frame: worlds and accessibility; with `s5` every world sees every world. A filled dot in a world marks
// where the proposition holds; with `all` it holds everywhere (a box: necessarily).
function kripke(spec, P) {
  const n = spec.worlds ?? 3;
  const R = 70, cx = 150, cy = 140;
  const pts = Array.from({ length: n }, (_, i) => { const a = -Math.PI / 2 + i * 2 * Math.PI / n; return [cx + R * Math.cos(a), cy + R * Math.sin(a) + 10]; });
  const edges = spec.edges ?? (spec.s5 ? pts.flatMap((_, i) => pts.map((__, j) => [i, j]).filter(([a, b]) => a < b)) : [[0, 1], [1, 2]]);
  for (const [i, j] of edges) {
    const both = spec.s5 || (spec.sym ?? false);
    P.arrow(pts[i], pts[j], { bend: 0.12, c: 'ink', w: S.thin, ta: 25, tb: 27 });
    if (both) P.arrow(pts[j], pts[i], { bend: 0.12, c: 'ink', w: S.thin, ta: 25, tb: 27 });
  }
  pts.forEach(([x, y], i) => {
    P.circle(x, y, 19, { c: 'ink', w: S.line });
    const holds = spec.all || (spec.holds ?? [0]).includes(i);
    if (holds) P.dot(x, y, { r: 6, c: 'accent', free: true });
    // reflexive loop
    if (spec.refl !== false) {
      const a = Math.atan2(y - cy - 10, x - cx), lx = x + 26 * Math.cos(a), ly = y + 26 * Math.sin(a);
      P.path(`M${r2(x + 19 * Math.cos(a - 0.5))} ${r2(y + 19 * Math.sin(a - 0.5))}A10 10 0 1 1 ${r2(x + 19 * Math.cos(a + 0.5))} ${r2(y + 19 * Math.sin(a + 0.5))}`, { w: S.thin, c: 'ink', bbox: [lx - 10, ly - 10, lx + 10, ly + 10] });
    }
  });
  if (spec.box !== false) P.rect(cx - 9, cy + 1, 18, 18, { c: 'accent', w: S.line });
}

// Hasse diagram of the standard normal modal logics, K at the bottom and S5 at the top (inclusions only).
function lattice(spec, P) {
  const N = { K: [150, 232], KD: [108, 190], K4: [192, 172], KT: [108, 140], S4: [168, 96], B: [76, 96], S5: [122, 50] };
  const E = [['K', 'KD'], ['K', 'K4'], ['KD', 'KT'], ['KT', 'S4'], ['K4', 'S4'], ['KT', 'B'], ['S4', 'S5'], ['B', 'S5']];
  for (const [a, b] of E) {
    const [ax, ay] = N[a], [bx, by] = N[b];
    const [ux, uy] = unit(bx - ax, by - ay);
    P.line(ax + ux * 10, ay + uy * 10, bx - ux * 10, by - uy * 10, { w: S.thin, c: 'soft' });
  }
  for (const [k, [x, y]] of Object.entries(N)) P.dot(x, y, { c: k === (spec.hi ?? 'S5') ? 'accent' : 'ink' });
  // a small frame beside it: one world that sees itself
  P.circle(230, 70, 15, { c: 'ink', w: S.line });
  P.dot(230, 70, { r: 4.5, c: 'accent', free: true });
  P.circle(249, 51, 8, { c: 'soft', w: S.thin });
}

// The kernel: many inputs (tactics, elaboration) funnel into one small checker.
function kernel(spec, P) {
  const R = rng(spec.seed ?? 'kernel');
  const n = spec.n ?? 9;
  const kx = 150, ky = 196, kw = 34;
  for (let i = 0; i < n; i++) {
    const x = 50 + 200 * i / (n - 1), y = 52 + R() * 26;
    P.dot(x, y, { r: 3.4 + R() * 2.4, c: 'ink', free: true });
    P.path(`M${x} ${y + 9}C${x} ${y + 70} ${kx + (x - kx) * 0.15} ${ky - 70} ${kx + (x - kx) * 0.15} ${ky - kw / 2 - 6}`, { w: S.thin, c: 'soft' });
  }
  P.rect(kx - kw / 2, ky - kw / 2, kw, kw, { rx: 4, c: 'accent', w: 2 });
  P.dot(kx, ky, { r: 5, c: 'accent', free: true });
  P.line(kx, ky + kw / 2 + 4, kx, ky + kw / 2 + 26, { w: S.thin, c: 'ink' });
  P.head(kx, ky + kw / 2 + 28, 0, 1, 'ink', S.thin);
}

// ---------------------------------------------------------------------------------------------------------
// notes: single pictures for mathematics notes.

// Nontrivial zeros of zeta, first ordinates (true values).
const ZETA = [14.1347, 21.0220, 25.0109, 30.4249, 32.9351, 37.5862, 40.9187, 43.3271, 48.0052, 49.7738];

function notes(spec, P) {
  const kind = spec.kind || 'riemann';
  if (kind === 'riemann') {
    // the critical strip 0 < Re s < 1 with the critical line Re s = 1/2; zeros at their true heights
    const n = spec.zeros ?? 7;
    const tMax = ZETA[n - 1] * 1.08;
    const w = spec.trivial ? 40 : 64, x0 = spec.trivial ? 186 : 118, yb = 232, yt = 34;
    const Yt = (t) => yb - (yb - yt) * t / tMax;
    P.rect(x0, yt, w, yb - yt, { fill: true, c: 'accent', o: 0.08 });
    P.line(x0, yt, x0, yb, { w: S.thin, c: 'soft' });
    P.line(x0 + w, yt, x0 + w, yb, { w: S.thin, c: 'soft' });
    P.line(x0 + w / 2, yt - 4, x0 + w / 2, yb, { w: S.thin, c: 'accent', dash: '4 4' });
    const axL = spec.trivial ? x0 - 4.4 * w : x0 - 40;
    P.line(axL, yb, x0 + w + 40, yb, { w: S.thin, c: 'ink' });
    const zr = Math.min(4.8, (Yt(ZETA[0]) - Yt(ZETA[Math.min(n - 1, 4)])) / 4 / 2.6);
    for (let i = 0; i < n; i++) P.dot(x0 + w / 2, Yt(ZETA[i]), { r: Math.max(3.4, zr), c: 'ink' });
    // trivial zeros at -2, -4 (same horizontal unit as the strip)
    if (spec.trivial) for (const k of [2, 4]) P.dot(x0 - k * w, yb, { r: 4.2, c: 'warm', free: true });
    return;
  }
  if (kind === 'cauchy') {
    // a linear solution (a line through 0) and a wild one, whose graph is dense in the plane
    const R = rng(spec.seed ?? 'cauchy');
    const x0 = 46, x1 = 254, y0 = 36, y1 = 236, cx = 150, cy = 136;
    P.line(x0, cy, x1, cy, { w: S.thin, c: 'soft' });
    P.line(cx, y0, cx, y1, { w: S.thin, c: 'soft' });
    const m = spec.slope ?? 0.62;
    const pts = spec.points ?? 150;
    for (let i = 0; i < pts; i++) {
      const x = x0 + R() * (x1 - x0), y = y0 + R() * (y1 - y0);
      P.dot(x, y, { r: 1.5 + R() * 0.7, c: 'ink', free: true, o: 0.55 });
    }
    P.line(x0 + 4, cy + (x0 + 4 - cx) * -m, x1 - 4, cy + (x1 - 4 - cx) * -m, { w: S.line, c: 'accent' });
    P.dot(cx, cy, { r: 4.4, c: 'accent', free: true });
    return;
  }
  if (kind === 'frame') {
    // collinear points never leave their line; one point off the line names a frame
    const A = [70, 196], B = [214, 112];
    const [ux, uy] = unit(B[0] - A[0], B[1] - A[1]);
    P.line(A[0] - ux * 40, A[1] - uy * 40, B[0] + ux * 40, B[1] + uy * 40, { w: S.thin, c: 'soft' });
    for (const t of [0.22, 0.38, 0.55, 0.7, 0.86]) P.dot(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, { r: 2.6, c: 'soft', free: true });
    const C = spec.C ?? [112, 64];
    P.path(`M${A[0]} ${A[1]}L${B[0]} ${B[1]}L${C[0]} ${C[1]}Z`, { w: S.thin, c: 'accent', o: 0.6, bbox: [A[0], C[1], B[0], A[1]] });
    P.dot(...A); P.dot(...B); P.dot(...C, { c: 'accent' });
    return;
  }
  if (kind === 'normalise') {
    // the reduction graph of a term: every path goes down and ends, and all of them end in one normal form
    const n = spec.n ?? 4, top = 42, h = 186, cx = 150, w = 42;
    const node = (i, j) => [cx + (j - i) * w / 2 * 1.25, top + (i + j) * h / (2 * n)];
    const path = spec.path ?? [0, 1, 0, 0, 1, 1, 1, 0];
    let pi = 0, pj = 0; const on = new Set(['0,0']);
    for (const s of path) { if (s) pj++; else pi++; if (pi > n) pi = n; if (pj > n) pj = n; on.add(pi + ',' + pj); }
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      const [x, y] = node(i, j);
      for (const [a, b] of [[i + 1, j], [i, j + 1]]) if (a <= n && b <= n) {
        const [x2, y2] = node(a, b), [ux, uy] = unit(x2 - x, y2 - y);
        const hot = on.has(i + ',' + j) && on.has(a + ',' + b);
        P.line(x + ux * 8, y + uy * 8, x2 - ux * 8, y2 - uy * 8, { w: hot ? S.line : S.thin, c: hot ? 'accent' : 'soft' });
      }
    }
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      const [x, y] = node(i, j);
      const last = i === n && j === n, first = i === 0 && j === 0;
      P.dot(x, y, { r: last || first ? 6.5 : 3.6, c: last ? 'accent' : 'ink', free: true });
    }
    const [lx, ly] = node(n, n); P.circle(lx, ly, S.ring, { c: 'accent' });
    return;
  }
  throw new Error('notes kind ' + kind);
}

// ---------------------------------------------------------------------------------------------------------
// cards, sealed, plain.

const SUIT = {
  // unit-size suit shapes centred at 0,0 (about 2 units tall), scaled by s
  spade: 'M0 -1C0.5 -0.45 1 -0.15 1 0.25C1 0.62 0.62 0.8 0.32 0.62C0.2 0.55 0.1 0.45 0.06 0.4L0.2 1H-0.2L-0.06 0.4C-0.1 0.45 -0.2 0.55 -0.32 0.62C-0.62 0.8 -1 0.62 -1 0.25C-1 -0.15 -0.5 -0.45 0 -1Z',
  heart: 'M0 1C-0.55 0.5 -1 0.1 -1 -0.35C-1 -0.75 -0.7 -0.95 -0.45 -0.95C-0.2 -0.95 -0.05 -0.75 0 -0.6C0.05 -0.75 0.2 -0.95 0.45 -0.95C0.7 -0.95 1 -0.75 1 -0.35C1 0.1 0.55 0.5 0 1Z',
  diamond: 'M0 -1L0.72 0L0 1L-0.72 0Z',
  club: 'M0 -1.02A0.4 0.4 0 1 0 0 -0.22A0.4 0.4 0 1 0 0 -1.02ZM-0.5 -0.48A0.4 0.4 0 1 0 -0.5 0.32A0.4 0.4 0 1 0 -0.5 -0.48ZM0.5 -0.48A0.4 0.4 0 1 0 0.5 0.32A0.4 0.4 0 1 0 0.5 -0.48ZM-0.1 -0.2H0.1L0.24 1H-0.24Z',
};
function suit(P, kind, x, y, s, c) {
  P.out.push(el('path', { d: SUIT[kind], transform: `translate(${r2(x)} ${r2(y)}) scale(${r2(s)})`, ...paint(c, 'fill', P.pal) }));
}

function cards(spec, P) {
  // a fanned hand: the outer cards show only their corner pips, the front card its suit large
  const list = spec.cards ?? [['spade', 'ink'], ['heart', 'warm'], ['club', 'ink']];
  const w = 92, h = 128, cx = 150, cy = 146;
  const mid = (list.length - 1) / 2;
  const order = list.map((_, i) => i).sort((i, j) => Math.abs(j - mid) - Math.abs(i - mid));
  for (const i of order) {
    const [k, c] = list[i];
    const sub = ctx(P.pal);
    sub.rect(-w / 2, -h / 2, w, h, { fill: true, c: 'paper', rx: 9 });
    sub.rect(-w / 2, -h / 2, w, h, { c: 'ink', rx: 9, w: S.line });
    suit(sub, k, -w / 2 + 15, -h / 2 + 18, 7, c);
    suit(sub, k, w / 2 - 15, h / 2 - 18, 7, c);
    if (i === Math.round(mid)) suit(sub, k, 0, 2, 20, c);
    P.out.push(el('g', { transform: `translate(${cx + (i - mid) * 50} ${cy + Math.abs(i - mid) * 10}) rotate(${(i - mid) * 14})` }, sub.out));
  }
}

function sealed(spec, P) {
  // a closed envelope: nothing to see here
  const w = 168, h = 112, x = 150 - w / 2, y = 140 - h / 2;
  P.rect(x, y, w, h, { c: 'ink', rx: 4, w: S.line });
  P.path(`M${x + 2} ${y + 3}L150 ${y + h * 0.58}L${x + w - 2} ${y + 3}`, { c: 'ink', w: S.line, bbox: [x, y, x + w, y + h] });
  P.dot(150, y + h * 0.58, { r: 5.5, c: 'accent', free: true });
}

function plain(spec, P) {
  // the generic fallback: a short row of dots on a line, one ringed
  const R = rng(spec.seed ?? 'plain');
  const n = spec.n ?? 5;
  const y = 150;
  P.line(60, y + 26, 240, y + 26, { w: S.thin, c: 'soft' });
  const hi = Math.floor(R() * n);
  for (let i = 0; i < n; i++) {
    const x = 78 + 144 * i / (n - 1);
    const k = 1 + Math.floor(R() * 3);
    for (let j = 0; j < k; j++) P.dot(x, y - j * 28, { c: i === hi && j === k - 1 ? 'accent' : 'ink' });
    if (i === hi) P.circle(x, y - (k - 1) * 28, S.ring, { c: 'accent' });
  }
}

const FAMILIES = { towers, random, puzzle, lean, notes, cards, sealed, plain };

// ---------------------------------------------------------------------------------------------------------
// Public API

function build(cover, opts = {}) {
  const spec = cover && FAMILIES[cover.art] ? cover : { art: 'plain', seed: 'x' };
  const pal = { ...PALETTE.light, ...(opts.palette || {}) };
  const P = ctx(pal);
  FAMILIES[spec.art](spec, P);
  const attrs = { xmlns: NS, viewBox: '0 0 300 400', class: 'cv' + (opts.className ? ' ' + opts.className : ''), 'aria-hidden': 'true', focusable: 'false', width: opts.width, height: opts.height, preserveAspectRatio: opts.preserveAspectRatio };
  return { root: el('svg', attrs, P.out), geo: P.geo };
}

export function coverSVG(cover, opts = {}) { return toString(build(cover, opts).root); }

export function coverNode(cover, opts = {}) {
  const doc = opts.document || globalThis.document;
  return toNode(build(cover, opts).root, doc);
}

// Problems a reviewer would see: art outside y 20..250 / x 10..290, an arrow passing through a dot.
export function coverLint(cover) {
  const { geo } = build(cover);
  const out = [];
  for (const [x0, y0, x1, y1] of geo.boxes) {
    if (y0 < 18 || y1 > 252 || x0 < 8 || x1 > 292) { out.push(`out of bounds: ${[x0, y0, x1, y1].map(Math.round).join(',')}`); break; }
  }
  for (const c of geo.curves) for (const [dx, dy, r] of geo.dots) {
    if (c.ends.some(([ex, ey]) => Math.hypot(ex - dx, ey - dy) < 1)) continue;
    if (c.pts.some(([px, py]) => Math.hypot(px - dx, py - dy) < r + 2.5)) { out.push(`arrow crosses dot at ${Math.round(dx)},${Math.round(dy)}`); break; }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// defaultCover: a deterministic cover for a document with no hand-written spec.

const has = (s, ...words) => words.some((w) => s.includes(w));

export function defaultCover(doc = {}) {
  const id = String(doc.id ?? doc.title ?? 'doc');
  const R = rng(id);
  const pick = (a) => a[Math.floor(R() * a.length)];
  const tags = (doc.tags || []).map((t) => String(t).toLowerCase());
  const text = [doc.title, doc.project, doc.section, ...tags].filter(Boolean).join(' ').toLowerCase();
  const section = doc.section || (/^acm$/i.test(doc.project || '') ? 'acm' : /^lean$/i.test(doc.project || '') ? 'lean' : 'others');

  if (has(text, 'spoiler') || tags.includes('sealed')) return { art: 'sealed' };

  if (section === 'acm' || has(text, 'abelian', 'p-group', 'ulm', 'back-and-forth', 'back and forth')) {
    const b = [4, 3, 1].map((n) => Math.max(1, n + Math.floor(R() * 2) - (R() < 0.3 ? 1 : 0)));
    const a = [b[0], b[1], Math.max(1, b[2] + 1), ...(R() < 0.5 ? [1] : [])];
    b.sort((x, y) => x - y); a.sort((x, y) => y - x);
    const spec = { art: 'towers', b, a };
    const tb = b.length - 1, ta = 0;
    const lvl = Math.min(b[tb], a[ta]) - 1;
    spec.ring = [`b${tb}.${lvl}`, `a${ta}.${lvl}`];
    spec.arrows = [{ from: `b${tb}.${lvl}`, to: `a${ta}.${lvl}`, ringFrom: true, ringTo: true, bend: 0.35 }];
    if (has(text, 'divisible', 'non-reduced', 'nonreduced', 'reduced')) { spec.a = [...spec.a, 'inf']; spec.b = ['inf', ...spec.b]; spec.ring = [`b${tb + 1}.${lvl}`, `a${ta}.${lvl}`]; spec.arrows[0].from = `b${tb + 1}.${lvl}`; }
    else if (has(text, 'height')) spec.line = lvl;
    else if (has(text, 'necessary', 'invariant', 'count')) { spec.band = 1; delete spec.arrows; spec.ring = undefined; }
    else if (has(text, 'long', 'length')) spec.gaps = [2];
    else if (has(text, 'kernel', 'exact', 'layer')) { spec.band = 0; }
    return spec;
  }
  if (has(text, 'random', 'omega', 'left-c.e', 'chaitin', 'martin-l')) return { art: 'random', kind: pick(['omega', 'leftce', 'sigma3']), seed: id };
  if (has(text, 'Σ', 'sigma', 'complete', 'witness', 'computab')) return { art: 'random', kind: 'sigma3', seed: id };
  if (section === 'lean' || has(text, 'lean', 'proof assistant', 'type theory')) {
    if (has(text, 'kernel')) return { art: 'lean', kind: 'kernel', seed: id };
    if (has(text, 'modal', 'ontolog', 'necessary being', 'kripke')) return { art: 'lean', kind: 'kripke', s5: true, all: has(text, 'necessary') };
    return { art: 'lean', kind: 'proof', closed: 1 + Math.floor(R() * 3) };
  }
  if (has(text, 'puzzle', 'kenken', 'sudoku', 'kakuro', 'knight', 'knave', 'riddle', 'jane street', 'hooks', 'logic grid')) {
    if (has(text, 'answer')) return { art: 'puzzle', kind: 'answers', seed: id };
    if (has(text, 'kenken', 'calcudoku')) return { art: 'puzzle', kind: 'kenken', n: R() < 0.5 ? 4 : 5, hi: Math.floor(R() * 5) };
    if (has(text, 'killer', 'sudoku')) return { art: 'puzzle', kind: 'killer', seed: id };
    if (has(text, 'kakuro')) return { art: 'puzzle', kind: 'kakuro' };
    if (has(text, 'knight', 'knave', 'smullyan', 'liar')) return { art: 'puzzle', kind: 'knights', hi: Math.floor(R() * 3) };
    if (has(text, 'jane street', 'hooks', 'grid')) return { art: 'puzzle', kind: 'hooks', seed: id };
    if (has(text, 'riddle', 'einstein', 'zebra', 'logic')) return { art: 'puzzle', kind: 'logicgrid', seed: id };
    return { art: 'puzzle', kind: pick(['kenken', 'logicgrid', 'hooks', 'mosaic']), seed: id };
  }
  if (has(text, 'riemann', 'zeta')) return { art: 'notes', kind: 'riemann', zeros: 5 + Math.floor(R() * 4) };
  if (has(text, 'cauchy', 'hamel', 'additive', 'homomorphism', 'axiom of choice')) return { art: 'notes', kind: 'cauchy', seed: id };
  if (has(text, 'projective', 'collinear', 'triangle', 'frame')) return { art: 'notes', kind: 'frame' };
  if (has(text, 'normalis', 'normaliz', 'strong normal', 'reduction', 'lambda', 'type system')) return { art: 'notes', kind: 'normalise' };
  if (has(text, 'card', 'hi-lo-jack', 'hilojack', 'poker', 'bridge')) return { art: 'cards' };
  return { art: 'plain', seed: id, n: 4 + Math.floor(R() * 3) };
}
