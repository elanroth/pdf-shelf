// Rewrite LaTeX constructs inside math that KaTeX does not accept into equivalents it does.
// Currently: array/tabular column specs with >{..} <{..} @{..} !{..} p{..} m{..} b{..} *{n}{..}
// (KaTeX takes only l c r | :). >{x} and <{x} are pasted into each cell of the column; @{x}/!{x} become
// their own column holding x in every row.

function group(s, i) { // s[i] === '{' -> [content, indexAfter]
  let d = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === '{') d++;
    else if (s[j] === '}' && --d === 0) return [s.slice(i + 1, j), j + 1];
  }
  return [s.slice(i + 1), s.length];
}

function parseSpec(spec) {
  for (let g = 0; g < 10 && /\*\s*\{/.test(spec); g++) {
    const i = spec.search(/\*\s*\{/);
    const [n, a] = group(spec, spec.indexOf('{', i));
    const [body, b] = group(spec, a);
    spec = spec.slice(0, i) + body.repeat(Math.min(parseInt(n, 10) || 1, 30)) + spec.slice(b);
  }
  const cols = []; // {kind:'col', align, pre, post} | {kind:'sep', text} | {kind:'bar', v}
  let pre = '';
  for (let i = 0; i < spec.length;) {
    const c = spec[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '|' || c === ':') { cols.push({ kind: 'bar', v: c }); i++; continue; }
    if (c === '>') { const [x, j] = group(spec, spec.indexOf('{', i)); pre += x + ' '; i = j; continue; }
    if (c === '<') { const [x, j] = group(spec, spec.indexOf('{', i)); for (let k = cols.length - 1; k >= 0; k--) if (cols[k].kind === 'col') { cols[k].post += ' ' + x; break; } i = j; continue; }
    if (c === '@' || c === '!') { const [x, j] = group(spec, spec.indexOf('{', i)); cols.push({ kind: 'sep', text: x }); i = j; continue; }
    if ('lcr'.includes(c)) { cols.push({ kind: 'col', align: c, pre, post: '' }); pre = ''; i++; continue; }
    if ('pmbX'.includes(c)) { let j = i + 1; if (spec[j] === '{') j = group(spec, j)[1]; cols.push({ kind: 'col', align: 'l', pre, post: '' }); pre = ''; i = j; continue; }
    i++;
  }
  return cols;
}

function splitTop(body, sepRe) {
  const out = []; let d = 0, env = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\') {
      if (body.startsWith('\\begin', i)) env++;
      else if (body.startsWith('\\end', i)) env--;
      else if (sepRe === '\\\\' && body[i + 1] === '\\' && d === 0 && env === 0) { out.push(body.slice(start, i)); i++; start = i + 1; continue; }
      i++; continue;
    }
    if (ch === '{') d++; else if (ch === '}') d--;
    else if (sepRe === '&' && ch === '&' && d === 0 && env === 0) { out.push(body.slice(start, i)); start = i + 1; }
  }
  out.push(body.slice(start));
  return out;
}

export function fixArrays(src) {
  if (!/\\begin\{(array|tabular)\}\s*\{[^}]*[>@<!pmb*]/.test(src)) return src;
  let out = ''; let i = 0;
  const re = /\\begin\{(array|tabular)\}\s*(\[[a-z]\])?\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const env = m[1];
    const [spec, afterSpec] = group(src, m.index + m[0].length - 1);
    if (!/[>@<!pmb*]/.test(spec)) continue;
    // find matching \end{env}
    let depth = 1, k = afterSpec, endAt = -1;
    const bt = '\\begin{' + env + '}', et = '\\end{' + env + '}';
    while (depth > 0) {
      const e = src.indexOf(et, k); if (e < 0) break;
      const b = src.indexOf(bt, k);
      if (b >= 0 && b < e) { depth++; k = b + bt.length; continue; }
      depth--; k = e + et.length; if (depth === 0) endAt = e;
    }
    if (endAt < 0) continue;
    const cols = parseSpec(spec);
    const body = fixArrays(src.slice(afterSpec, endAt));
    const rows = splitTop(body, '\\\\').map((r) => r.replace(/^\s*\[[^\]]*\]/, ''));
    if (rows.length && !rows[rows.length - 1].trim()) rows.pop();
    const newSpec = cols.map((c) => (c.kind === 'col' ? c.align : c.kind === 'sep' ? 'c' : c.v)).join('');
    const newRows = rows.map((r) => {
      const cells = splitTop(r, '&');
      const outCells = []; let ci = 0;
      for (const c of cols) {
        if (c.kind === 'sep') outCells.push(c.text);
        else if (c.kind === 'col') { const v = cells[ci++]; outCells.push(v === undefined ? '' : (c.pre + '{' + v + '}' + c.post)); }
      }
      while (ci < cells.length) outCells.push(cells[ci++]);
      return outCells.join(' & ');
    });
    const name = env === 'tabular' ? 'array' : env;
    out += src.slice(i, m.index) + '\\begin{' + name + '}{' + newSpec + '}' + newRows.join(' \\\\ ') + '\\end{' + name + '}';
    i = endAt + et.length;
    re.lastIndex = i;
  }
  return out + src.slice(i);
}
