// Shelf TeX lexer: LaTeX source -> tokens, pulled one at a time (so \makeatletter can change what a letter is).
//
// Token kinds (t):
//   cs       control sequence, v = name ('section', '\\', ',', ...)
//   text     run of ordinary characters (never contains whitespace or [ ] * which are single-char text tokens)
//   sp       whitespace without a blank line          par   blank line (paragraph break)
//   bg / eg  { and }                                   math  $
//   amp      &                                         param #n (v = digit, or '#' for ##)
//   sup / sub  ^ and _                                 tilde ~
//   verb     \verb|...| (v = content)
//   raw      a raw environment, lexed without interpretation: v = body, env = name
//            (verbatim-like environments, and "opaque" ones such as tikzpicture that the phone cannot draw)
// Comments (% to end of line) are skipped, together with the newline and the next line's leading blanks.

export const VERBATIM_ENVS = new Set(['verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted', 'alltt', 'comment']);
export const OPAQUE_ENVS = new Set(['tikzpicture', 'tikzcd', 'pgfpicture', 'circuitikz', 'forest', 'picture',
  'pspicture', 'asy', 'asydef', 'xy', 'dot2tex', 'tikz-cd', 'axis', 'quantikz', 'mdframed*']);

const SPECIAL = new Set(['\\', '{', '}', '$', '&', '#', '^', '_', '~', '%', '[', ']', '*']);
const isWS = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const isLetter = (c, at) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (at && c === '@');

export class Lexer {
  constructor(src) {
    this.s = src.replace(/\r\n?/g, '\n');
    this.i = 0;
    this.atLetter = false;
  }
  eof() { return this.i >= this.s.length; }

  next() {
    const s = this.s;
    for (;;) {
      if (this.i >= s.length) return null;
      const c = s[this.i];
      if (c === '%') { this.skipComment(); continue; }
      if (isWS(c)) return this.whitespace();
      if (c === '\\') return this.controlSeq();
      this.i++;
      switch (c) {
        case '{': return { t: 'bg' };
        case '}': return { t: 'eg' };
        case '$': return { t: 'math' };
        case '&': return { t: 'amp' };
        case '^': return { t: 'sup' };
        case '_': return { t: 'sub' };
        case '~': return { t: 'tilde' };
        case '#': {
          const d = s[this.i];
          if (d && /[1-9#]/.test(d)) { this.i++; return { t: 'param', v: d }; }
          return { t: 'text', v: '#' };
        }
        case '[': case ']': case '*': return { t: 'text', v: c };
      }
      // ordinary text run
      let j = this.i;
      while (j < s.length && !SPECIAL.has(s[j]) && !isWS(s[j])) j++;
      const v = s.slice(this.i - 1, j);
      this.i = j;
      return { t: 'text', v };
    }
  }

  skipComment() {
    const s = this.s;
    let j = s.indexOf('\n', this.i);
    if (j < 0) { this.i = s.length; return; }
    j++;
    while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++;
    this.i = j;
  }

  whitespace() {
    const s = this.s;
    let nl = 0;
    while (this.i < s.length) {
      const c = s[this.i];
      if (c === '\n') { nl++; this.i++; }
      else if (isWS(c)) this.i++;
      else if (c === '%') this.skipComment(); // eats its own newline: "a\n%c\nb" stays one paragraph
      else break;
    }
    return nl >= 2 ? { t: 'par' } : { t: 'sp' };
  }

  controlSeq() {
    const s = this.s;
    this.i++; // backslash
    if (this.i >= s.length) return { t: 'text', v: '\\' };
    const c = s[this.i];
    if (!isLetter(c, this.atLetter)) {
      this.i++;
      // a control symbol; "\ " and "\<newline>" are control spaces
      if (c === '\n' || c === '\t') return { t: 'cs', v: ' ' };
      return { t: 'cs', v: c };
    }
    let j = this.i;
    while (j < s.length && isLetter(s[j], this.atLetter)) j++;
    const name = s.slice(this.i, j);
    this.i = j;
    // skip blanks after a control word (and at most one newline, like TeX)
    let k = this.i, nl = 0;
    while (k < s.length && (s[k] === ' ' || s[k] === '\t' || (s[k] === '\n' && nl === 0))) { if (s[k] === '\n') nl++; k++; }
    if (!(s[k] === '\n' && nl === 1)) this.i = k; // a blank line right after stays a paragraph break
    else this.i = k - 1;
    if (name === 'verb') return this.verb();
    if (name === 'begin') return this.maybeRaw() || { t: 'cs', v: 'begin' };
    return { t: 'cs', v: name };
  }

  verb() {
    const s = this.s;
    let star = false;
    if (s[this.i] === '*') { star = true; this.i++; }
    const d = s[this.i];
    if (!d) return { t: 'text', v: '' };
    const end = s.indexOf(d, this.i + 1);
    const stop = end < 0 ? s.indexOf('\n', this.i + 1) : end;
    const v = s.slice(this.i + 1, stop < 0 ? s.length : stop);
    this.i = stop < 0 ? s.length : stop + 1;
    return { t: 'verb', v, star };
  }

  // After \begin: if the environment is verbatim-like or opaque, swallow it whole.
  maybeRaw() {
    const s = this.s;
    const m = /^\s*\{([^}]*)\}/.exec(s.slice(this.i, this.i + 64));
    if (!m) return null;
    const env = m[1].trim();
    if (!VERBATIM_ENVS.has(env) && !OPAQUE_ENVS.has(env)) return null;
    let start = this.i + m[0].length;
    if (env === 'minted') { const a = /^\s*(\[[^\]]*\])?\s*\{[^}]*\}/.exec(s.slice(start)); if (a) start += a[0].length; }
    if (env === 'lstlisting' || env === 'Verbatim') { const a = /^\s*\[[^\]]*\]/.exec(s.slice(start)); if (a) start += a[0].length; }
    // find the matching \end{env}, allowing nesting of the same opaque environment
    const endTag = '\\end{' + env + '}', beginTag = '\\begin{' + env + '}';
    let depth = 1, k = start, endAt = -1;
    while (depth > 0) {
      const e = s.indexOf(endTag, k);
      if (e < 0) break;
      const b = VERBATIM_ENVS.has(env) ? -1 : s.indexOf(beginTag, k);
      if (b >= 0 && b < e) { depth++; k = b + beginTag.length; continue; }
      depth--; k = e + endTag.length;
      if (depth === 0) endAt = e;
    }
    let body;
    if (endAt < 0) { body = s.slice(start); this.i = s.length; }
    else { body = s.slice(start, endAt); this.i = endAt + endTag.length; }
    if (VERBATIM_ENVS.has(env)) body = body.replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, '');
    return { t: 'raw', env, v: body };
  }
}

// Serialize tokens back to TeX source (used for math handed to KaTeX and for debugging).
export function detok(tokens) {
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const k = tokens[i];
    switch (k.t) {
      case 'cs': {
        out += '\\' + k.v;
        if (/^[A-Za-z@]+$/.test(k.v)) {
          const n = tokens[i + 1];
          if (n && n.t === 'text' && /^[A-Za-z@]/.test(n.v)) out += ' ';
        }
        break;
      }
      case 'text': out += k.v; break;
      case 'sp': out += ' '; break;
      case 'par': out += '\n\n'; break;
      case 'bg': out += '{'; break;
      case 'eg': out += '}'; break;
      case 'math': out += '$'; break;
      case 'amp': out += '&'; break;
      case 'param': out += '#' + k.v; break;
      case 'sup': out += '^'; break;
      case 'sub': out += '_'; break;
      case 'tilde': out += '~'; break;
      case 'verb': out += '\\verb|' + k.v + '|'; break;
      case 'raw': out += '\\begin{' + k.env + '}' + k.v + '\\end{' + k.env + '}'; break;
    }
  }
  return out;
}
