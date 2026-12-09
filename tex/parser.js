// Shelf TeX parser: source -> AST (pure, no DOM). See README.md for the language.
//
// Pipeline: Lexer (lexer.js) -> expander (user macros, \csname, \let, user environments; inside Parser.next())
// -> recursive-descent parser producing "items" -> toBlocks() groups inline items into paragraphs.
// Math is kept as token arrays (so \ref/\eqref inside math can be resolved after numbering) and serialized for
// KaTeX at render time.
import { Lexer, detok, OPAQUE_ENVS } from './lexer.js';

const MAX_EXPANSIONS = 200000;

// Bodies using these are TeX programming we do not emulate: such a macro is "complex" (see README).
const COMPLEX_CS = new Set(['edef', 'xdef', 'gdef', 'ifx', 'ifnum', 'ifdim', 'ifcase', 'ifdefined', 'if', 'ifthenelse',
  'else', 'fi', 'foreach', 'sbox', 'savebox', 'usebox', 'setbox', 'hbox', 'vbox', 'advance', 'the', 'number',
  'romannumeral', 'futurelet', 'afterassignment', 'noexpand', 'unexpanded', 'detokenize', 'string', 'meaning',
  'loop', 'repeat', 'expandafter', 'csname', 'endcsname', 'begingroup', 'endgroup', 'aftergroup', 'global',
  'catcode', 'uppercase', 'lowercase', 'newsavebox', 'settowidth', 'setlength', 'addtolength', 'unskip',
  'penalty', 'hskip', 'vskip', 'parfillskip', 'leftskip', 'rightskip']);
// \csname...\endcsname alone is fine (we emulate it); these count as complex only with the others.
const CSNAME_OK = new Set(['csname', 'endcsname']);

export const MATH_ENVS = new Set(['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline',
  'multline*', 'eqnarray', 'eqnarray*', 'flalign', 'flalign*', 'alignat', 'alignat*', 'displaymath', 'math',
  'dmath', 'dmath*']);
const NUMBERED_MATH = new Set(['equation', 'align', 'gather', 'multline', 'eqnarray', 'flalign', 'alignat', 'dmath']);

export const LIST_ENVS = new Set(['itemize', 'enumerate', 'description', 'compactitem', 'compactenum',
  'compactdesc', 'inparaenum', 'asparaenum', 'asparaitem', 'inparaitem', 'list']);
const TRANSPARENT_ENVS = new Set(['document', 'samepage', 'sloppypar', 'otherlanguage', 'otherlanguage*',
  'spacing', 'singlespace', 'onehalfspace', 'doublespace', 'adjustbox', 'landscape', 'raggedright', 'center*',
  'NoHyper', 'refsection', 'filecontents', 'filecontents*', 'frame', 'linenumbers', 'Spacing']);
const BLOCK_ENVS = { center: 'center', flushleft: 'left', flushright: 'right', quote: 'quote', quotation: 'quote',
  verse: 'verse', abstract: 'abstract', titlepage: 'titlepage', minipage: 'minipage', multicols: 'multicols',
  'multicols*': 'multicols', subfigure: 'minipage', wrapfigure: 'figure', figure: 'figure', 'figure*': 'figure',
  table: 'table', 'table*': 'table', wraptable: 'table', boxed: 'boxed', framed: 'boxed', mdframed: 'boxed',
  tcolorbox: 'boxed', shaded: 'boxed' };
const SIZE_ENVS = new Set(['tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE',
  'huge', 'Huge']);
export const TABULAR_ENVS = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'longtable*',
  'supertabular', 'tabu', 'xtabular']);

// Old-style and declaration switches -> style
const SWITCHES = {
  it: 'it', itshape: 'it', em: 'em', sl: 'it', slshape: 'it', bf: 'bf', bfseries: 'bf', tt: 'tt',
  ttfamily: 'tt', sc: 'sc', scshape: 'sc', rm: 'rm', rmfamily: 'rm', sf: 'sf', sffamily: 'sf', upshape: 'up',
  mdseries: 'md', normalfont: 'normal', boldmath: 'boldmath', unboldmath: 'unboldmath',
  tiny: 'size-tiny', scriptsize: 'size-scriptsize', footnotesize: 'size-footnotesize', small: 'size-small',
  normalsize: 'size-normal', large: 'size-large', Large: 'size-Large', LARGE: 'size-LARGE', huge: 'size-huge',
  Huge: 'size-Huge',
};
const TEXT_STYLE_CMDS = {
  emph: 'em', textit: 'it', textsl: 'it', textbf: 'bf', texttt: 'tt', textsc: 'sc', textrm: 'rm', textsf: 'sf',
  textup: 'up', textmd: 'md', textnormal: 'normal', underline: 'ul', uline: 'ul', uuline: 'ul', sout: 'strike',
  st: 'strike', textsuperscript: 'sup', textsubscript: 'sub', mbox: 'nowrap', hbox: 'nowrap', text: 'none',
  textls: 'none', hl: 'mark', textmu: 'none', fbox: 'fbox', framebox: 'fbox', ensuremath: 'none', mathrm: 'rm',
  textbfit: 'bf', NoCaseChange: 'none', MakeUppercase: 'upper', MakeLowercase: 'lower', MakeTextUppercase: 'upper',
  textlf: 'none', textoverline: 'none',
};

// Characters / symbols in text mode
const TEXT_SYMBOLS = {
  '%': '%', '&': '&', '$': '$', '#': '#', '_': '_', '{': '{', '}': '}', ' ': ' ', ',': ' ', ';': ' ',
  ':': ' ', '!': '', '/': '', '-': '­', '@': '', '>': ' ', '<': '', textbackslash: '\\',
  textasciitilde: '~', textasciicircum: '^', textbar: '|', textless: '<', textgreater: '>', textbullet: '•',
  textperiodcentered: '·', textendash: '–', textemdash: '—', textquoteleft: '‘',
  textquoteright: '’', textquotedblleft: '“', textquotedblright: '”', textquotedbl: '"',
  textregistered: '®', texttrademark: '™', textcopyright: '©', copyright: '©', dag: '†',
  ddag: '‡', textdagger: '†', textdaggerdbl: '‡', S: '§', P: '¶', textsection: '§',
  textparagraph: '¶', pounds: '£', textsterling: '£', euro: '€', texteuro: '€',
  dots: '…', ldots: '…', textellipsis: '…', cdots: '⋯', checkmark: '✓',
  ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', aa: 'å',
  AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ', textdegree: '°', degree: '°',
  textmu: 'µ', textonehalf: '½', textquarter: '¼', guillemotleft: '«', guillemotright: '»',
  guillemetleft: '«', guillemetright: '»', quad: ' ', qquad: '  ', enspace: ' ',
  enskip: ' ', thinspace: ' ', negthinspace: '', nobreakspace: ' ', textvisiblespace: '␣',
  textunderscore: '_', textdollar: '$', textpercent: '%', LaTeX: 'LaTeX', TeX: 'TeX', LaTeXe: 'LaTeX2ε',
  BibTeX: 'BibTeX', textasteriskcentered: '*', slash: '/', textslash: '/', textminus: '−', times: '×',
  textrightarrow: '→', textleftarrow: '←', ldots: '…', textnumero: '№', ' ': ' ', '\n': ' ',
  textbraceleft: '{', textbraceright: '}', lq: '‘', rq: '’', hyphen: '-', textcent: '¢',
  thinspace: ' ', nobreakdash: '', textcircled: '', ' ': ' ', '\\%': '%', 'dash': '—',
};
const ACCENTS = { "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄',
  '.': '̇', u: '̆', v: '̌', H: '̋', c: '̧', d: '̣', b: '̱', k: '̨',
  r: '̊', t: '͡' };

// Commands that are accepted and ignored, with how many mandatory args to skip ('o' = optional arg allowed first).
const IGNORE = {
  documentclass: 'om', usepackage: 'om', RequirePackage: 'om', pagestyle: 'm', thispagestyle: 'm',
  usetikzlibrary: 'm', tikzset: 'm', pgfplotsset: 'm', hypersetup: 'm', geometry: 'm', graphicspath: 'm',
  urlstyle: 'm', externaldocument: 'om', bibliographystyle: 'm', setlength: 'mm', addtolength: 'mm',
  newlength: 'm', settowidth: 'mm', setlist: 'om', newcolumntype: 'mom', makeatletter: '', makeatother: '',
  listfiles: '', raggedbottom: '', flushbottom: '', sloppy: '', fussy: '', frenchspacing: '',
  nonfrenchspacing: '', onehalfspacing: '', doublespacing: '', singlespacing: '', linespread: 'm',
  allowdisplaybreaks: 'o', FloatBarrier: '', newpage: '', clearpage: '', cleardoublepage: '', pagebreak: 'o',
  nopagebreak: 'o', linebreak: 'o', nolinebreak: 'o', allowbreak: '', protect: '', relax: '', null: '',
  indent: '', hfill: '', hfil: '', hss: '', vfill: '', vfil: '', index: 'm', glossary: 'm', nocite: 'm',
  phantomsection: '', addcontentsline: 'mmm', enlargethispage: 'm', Needspace: 'm', needspace: 'm',
  'Needspace*': 'm', strut: '', mathstrut: '', smash: 'om', listoffigures: '', listoftables: '',
  centering: '', raggedright: '', raggedleft: '', RaggedRight: '', RaggedLeft: '', justifying: '',
  selectlanguage: 'm', captionsetup: 'om', tcbset: 'm', DeclareGraphicsExtensions: 'm', pdfoutput: '',
  newcounter: 'mo', stepcounter: 'm', refstepcounter: 'm', columnbreak: '', break: '', hyphenation: 'm',
  frontmatter: '', mainmatter: '', backmatter: '', bibliographystyle: 'm', sisetup: 'm', label: 'm',
  noindent: '', theoremstyle: 'm', numberwithin: 'omm', crefname: 'mmm', Crefname: 'mmm', newtheoremstyle: 'mmmmmmmmm',
  definecolor: 'omm', colorlet: 'omm', declaretheorem: 'om', setcounter: 'mm', addtocounter: 'mm',
  restylefloat: 'm', floatstyle: 'm', newfloat: 'mmmo', microtypesetup: 'm', setmainfont: 'om',
  setsansfont: 'om', setmonofont: 'om', interfootnotelinepenalty: 'd', hangindent: 'd', hangafter: 'd', leftskip: 'd', rightskip: 'd', lineskip: 'd',
  medmuskip: 'd', thickmuskip: 'd', thinmuskip: 'd', jot: 'd', mathsurround: 'd', footnotesep: 'd', skip: 'd', widowpenalty: 'd', clubpenalty: 'd',
  mathtoolsset: 'm', addbibresource: 'om', DeclareFieldFormat: 'omm', AtBeginDocument: 'm', AtEndDocument: 'm',
  pretocmd: 'mmmm', apptocmd: 'mmmm', patchcmd: 'mmmmm', nobreak: '', unskip: '', ignorespaces: '',
  topfraction: '', bottomfraction: '', textfraction: '', floatpagefraction: '', fboxsep: 'd', fboxrule: 'd',
  arraystretch: '', tabcolsep: 'd', parindent: 'd', parskip: 'd', columnsep: 'd', multicolsep: 'd', premulticols: '',
  abovedisplayskip: 'd', belowdisplayskip: 'd', abovedisplayshortskip: 'd', belowdisplayshortskip: 'd',
  textwidth: '', linewidth: '', textheight: '', baselineskip: 'd', baselinestretch: '', itemsep: 'd', topsep: 'd',
  parsep: 'd', partopsep: 'd', leftmargin: 'd', labelsep: 'd', labelwidth: 'd', ignorespacesafterend: '',
  normalcolor: '', leavevmode: '', vskip: 'd', hskip: 'd', kern: 'd', penalty: 'd', looseness: 'd', tolerance: 'd',
  emergencystretch: 'd', hbadness: 'd', vbadness: 'd', hfuzz: 'd', vfuzz: 'd', displaywidowpenalty: 'd',
  maketitlehookd: '', boldsymbol: '', cr: '', crcr: '', noalign: 'm', tableofcontentsx: '', xspace: '',
  sffamilyx: '', '/': '', nolinkurlx: '',
};

const THEOREM_STYLES = {
  plain: { head: 'bf', body: 'it', punct: '.' },
  definition: { head: 'bf', body: 'up', punct: '.' },
  remark: { head: 'it', body: 'up', punct: '.' },
};

class ArraySource {
  constructor(tokens) { this.toks = tokens; this.i = 0; }
  next() { return this.i < this.toks.length ? this.toks[this.i++] : null; }
}

export class Parser {
  constructor(src, opts = {}) {
    this.lexer = new Lexer(src);
    this.sources = [this.lexer];
    this.pending = []; // push-back stack (top = last), per source level
    this.pendingStack = [this.pending];
    this.macros = new Map(); // name -> {nargs, opt (tokens|null), body (tokens), complex}
    this.alias = new Map(); // \let\a\b for builtins
    this.userEnvs = new Map();
    this.theorems = new Map();
    this.theoremStyles = { ...THEOREM_STYLES };
    this.currentStyle = 'plain';
    this.counterWithin = {}; // \numberwithin{equation}{section}
    this.colors = new Map();
    this.urlCmds = new Set(['url', 'nolinkurl', 'path']);
    this.expansions = 0;
    this.warnings = new Map();
    this.envStack = [];
    this.title = null; this.author = null; this.date = null;
    this.mathCount = 0;
    this.inMathCollect = 0;
    this.sawDocument = false;
    this.opts = opts;
  }

  warn(kind, name) {
    const k = kind + '\u0000' + name;
    const w = this.warnings.get(k);
    if (w) w.count++; else this.warnings.set(k, { kind, name, count: 1 });
  }

  // ---------- token sources ----------
  rawNext() {
    if (this.pending.length) return this.pending.pop();
    return this.sources[this.sources.length - 1].next();
  }
  unread(tok) { if (tok) this.pending.push(tok); }
  unreadAll(tokens) { for (let i = tokens.length - 1; i >= 0; i--) this.pending.push(tokens[i]); }
  rawPeek() { const t = this.rawNext(); this.unread(t); return t; }
  withTokens(tokens, fn) {
    this.sources.push(new ArraySource(tokens));
    this.pendingStack.push(this.pending = []);
    try { return fn(); } finally {
      this.sources.pop(); this.pendingStack.pop(); this.pending = this.pendingStack[this.pendingStack.length - 1];
    }
  }

  // Next token with user macros expanded.
  next() {
    for (;;) {
      const t = this.rawNext();
      if (!t || t.t !== 'cs') return t;
      const name = t.v;
      if (name === 'csname') { this.unreadAll(this.csnameTokens()); continue; }
      if (name === 'expandafter') { if (this.expandAfter()) continue; return t; }
      if ((name === 'begin' || name === 'end') && this.userEnvs.size) {
        const r = this.expandUserEnv(name);
        if (r) continue;
        return t;
      }
      const m = this.macros.get(name);
      if (!m || m.complex) return m && m.complex ? { t: 'cs', v: name, complexMacro: m } : t;
      if (++this.expansions > MAX_EXPANSIONS) {
        if (this.expansions === MAX_EXPANSIONS + 1) this.warn('parse-error', 'macro expansion limit (recursive macro?)');
        return { t: 'text', v: '' };
      }
      const args = this.readMacroArgs(m);
      this.unreadAll(substitute(m.body, args));
    }
  }
  peek() { const t = this.next(); this.unread(t); return t; }

  readMacroArgs(m) {
    const args = [];
    let n = m.nargs;
    if (m.opt) { const o = this.readOptRaw(); args.push(o === null ? m.opt : o); n--; }
    for (let i = 0; i < n; i++) args.push(this.readArgRaw() || []);
    return args;
  }

  csnameTokens() {
    let name = '';
    for (;;) {
      const t = this.next();
      if (!t) break;
      if (t.t === 'cs' && t.v === 'endcsname') break;
      if (t.t === 'cs') name += t.v; else if (t.t === 'text') name += t.v; else if (t.t === 'sp') name += ' ';
    }
    if (this.macros.has(name) || BUILTIN_NAMES.has(name)) return [{ t: 'cs', v: name }];
    return []; // undefined \csname is \relax
  }

  // \expandafter\def\csname name\endcsname{...}  and  \expandafter\foo\expandafter{\bar}
  expandAfter() {
    const a = this.rawNext();
    const b = this.rawNext();
    if (!a || !b) { this.unread(b); this.unread(a); return false; }
    if (b.t === 'cs' && b.v === 'csname') { const toks = this.csnameTokensRaw(); this.unreadAll(toks); this.unread(a); return true; }
    if (b.t === 'cs' && this.macros.has(b.v) && !this.macros.get(b.v).complex) {
      this.unread(b); const e = this.next(); this.unread(e); this.unread(a); return true;
    }
    this.unread(b); this.unread(a); return true;
  }
  // For \expandafter\def\csname X\endcsname: produce the cs token even if it is not defined yet.
  csnameTokensRaw() {
    let name = '';
    for (;;) {
      const t = this.next();
      if (!t || (t.t === 'cs' && t.v === 'endcsname')) break;
      if (t.t === 'cs' || t.t === 'text') name += t.v; else if (t.t === 'sp') name += ' ';
    }
    return [{ t: 'cs', v: name }];
  }

  expandUserEnv(which) {
    const toks = [];
    let t = this.rawNext();
    while (t && t.t === 'sp') { toks.push(t); t = this.rawNext(); }
    if (!t || t.t !== 'bg') { this.unread(t); this.unreadAll(toks); return false; }
    const arg = this.readGroupRaw();
    const name = detok(arg).trim();
    const env = this.userEnvs.get(name);
    if (!env || env.complex) { this.unreadAll([{ t: 'bg' }, ...arg, { t: 'eg' }]); return false; }
    if (++this.expansions > MAX_EXPANSIONS) return false;
    if (which === 'begin') {
      const args = this.readMacroArgs(env);
      this.unreadAll(substitute(env.begin, args));
    } else this.unreadAll(env.end);
    return true;
  }

  // ---------- raw argument readers ----------
  readGroupRaw() { // after a consumed '{'
    const out = []; let depth = 1;
    for (;;) {
      const t = this.rawNext();
      if (!t) break;
      if (t.t === 'bg') depth++;
      else if (t.t === 'eg' && --depth === 0) break;
      out.push(t);
    }
    return out;
  }
  skipSpaces() { let t; while ((t = this.rawNext()) && t.t === 'sp'); this.unread(t); }
  readArgRaw() { // mandatory argument: a group or a single token
    this.skipSpaces();
    const t = this.rawNext();
    if (!t) return null;
    if (t.t === 'bg') return this.readGroupRaw();
    if (t.t === 'text' && t.v.length > 1) { this.unread({ t: 'text', v: t.v.slice(1) }); return [{ t: 'text', v: t.v[0] }]; }
    if (t.t === 'eg') { this.unread(t); return null; }
    return [t];
  }
  readOptRaw() { // optional [arg] or null
    const save = [];
    let t = this.rawNext();
    while (t && t.t === 'sp') { save.push(t); t = this.rawNext(); }
    if (!t || t.t !== 'text' || t.v !== '[') { this.unread(t); this.unreadAll(save); return null; }
    const out = []; let depth = 0;
    for (;;) {
      t = this.rawNext();
      if (!t) break;
      if (t.t === 'bg') depth++;
      else if (t.t === 'eg') depth--;
      else if (depth === 0 && t.t === 'text' && t.v === ']') break;
      out.push(t);
    }
    return out;
  }
  readStar() {
    const t = this.rawNext();
    if (t && t.t === 'text' && t.v === '*') return true;
    this.unread(t); return false;
  }
  readCsArg() { // \newcommand{\foo} or \newcommand\foo
    this.skipSpaces();
    const t = this.rawNext();
    if (!t) return null;
    if (t.t === 'cs') return t.v;
    if (t.t === 'bg') { const g = this.readGroupRaw(); const c = g.find((x) => x.t === 'cs'); return c ? c.v : detok(g).trim(); }
    this.unread(t); return null;
  }
  argText(tokens) { return tokens ? detok(tokens).trim() : ''; }
  skipArgs(spec) { for (const c of spec) { if (c === 'o') this.readOptRaw(); else if (c === 'm') this.readArgRaw(); else if (c === 's') this.readStar(); else if (c === 'd') this.skipDimen(); } }
  // \parindent=1em, \hangafter 1, \skip=2pt plus 1pt: drop the assignment
  skipDimen() {
    let t = this.rawNext();
    while (t && t.t === 'sp') t = this.rawNext();
    if (t && t.t === 'text' && t.v === '=') { t = this.rawNext(); while (t && t.t === 'sp') t = this.rawNext(); }
    if (!t || t.t !== 'text') { if (t && t.t === 'cs' && /^(textwidth|linewidth|parindent|baselineskip|z@)$/.test(t.v)) return; this.unread(t); return; }
    const m = /^=?-?[\d.]+(pt|em|ex|mm|cm|in|bp|sp|pc|mu|fil+)?/.exec(t.v);
    if (!m) { this.unread(t); return; }
    const rest = t.v.slice(m[0].length);
    if (rest) this.unread({ t: 'text', v: rest });
    else if (!m[1]) { const u = this.rawNext(); if (u && u.t === 'cs' && /^(textwidth|linewidth|baselineskip|parindent)$/.test(u.v)) return; this.unread(u); }
  }

  // ---------- definitions ----------
  defineMacro(name, nargs, opt, body, { provide = false, renew = false } = {}) {
    if (!name) return;
    if (provide && (this.macros.has(name) || BUILTIN_NAMES.has(name))) return;
    const complex = isComplex(body);
    if (BUILTINS_OVER_USER.has(name)) { this.macros.delete(name); return; } // our phone rendering of the owner's \lean etc. wins
    if (complex && BUILTIN_NAMES.has(name)) { this.warn('macro-ignored', '\\' + name); this.macros.delete(name); return; }
    if (name.includes('@')) { if (complex) return; }
    this.macros.set(name, { nargs, opt, body, complex });
    void renew;
  }
  doNewcommand(kind) {
    this.readStar();
    const name = this.readCsArg();
    const n = this.readOptRaw();
    const opt = this.readOptRaw();
    const body = this.readArgRaw() || [];
    this.defineMacro(name, n ? parseInt(detok(n), 10) || 0 : 0, opt, body, { provide: kind === 'providecommand', renew: kind === 'renewcommand' });
  }
  doDef() {
    const t = this.rawNext();
    if (!t || t.t !== 'cs') { this.unread(t); return; }
    const params = [];
    let u;
    while ((u = this.rawNext()) && u.t !== 'bg') params.push(u);
    if (!u) return;
    const body = this.readGroupRaw();
    const simple = params.every((p) => p.t === 'param');
    if (!simple) { if (!t.v.includes('@')) this.warn('macro-ignored', '\\' + t.v); return; }
    this.defineMacro(t.v, params.length, null, body);
  }
  doLet() {
    const a = this.rawNext();
    let b = this.rawNext();
    while (b && (b.t === 'sp' || (b.t === 'text' && b.v === '='))) b = this.rawNext();
    if (!a || a.t !== 'cs' || !b) return;
    if (b.t !== 'cs') { this.defineMacro(a.v, 0, null, [b]); return; }
    if (this.macros.has(b.v)) this.macros.set(a.v, this.macros.get(b.v));
    else { this.macros.delete(a.v); this.alias.set(a.v, this.alias.get(b.v) || b.v); }
  }
  doNewenvironment(kind) {
    this.readStar();
    const name = this.argText(this.readArgRaw());
    const n = this.readOptRaw();
    const opt = this.readOptRaw();
    const begin = this.readArgRaw() || [];
    const end = this.readArgRaw() || [];
    if (kind === 'provideenvironment' && this.userEnvs.has(name)) return;
    const complex = isComplex(begin) || isComplex(end);
    if (complex) { this.warn('macro-ignored', 'environment ' + name); return; }
    this.userEnvs.set(name, { nargs: n ? parseInt(detok(n), 10) || 0 : 0, opt, begin, end, complex });
  }
  doNewtheorem() {
    const star = this.readStar();
    const name = this.argText(this.readArgRaw());
    const shared = this.readOptRaw();
    const titleToks = this.readArgRaw() || [];
    const within = this.readOptRaw();
    const style = this.currentStyle;
    const th = { name, titleTokens: titleToks, title: plainText(titleToks), style, numbered: !star };
    if (!star) {
      if (shared) th.counter = this.argText(shared);
      else { th.counter = name; th.within = within ? this.argText(within) : null; }
    }
    this.theorems.set(name, th);
  }
  doNewtheoremstyle() {
    const name = this.argText(this.readArgRaw());
    const a = []; for (let i = 0; i < 8; i++) a.push(detok(this.readArgRaw() || []));
    const body = /\\(itshape|slshape|it|sl|em)\b/.test(a[2]) ? 'it' : 'up';
    const head = /\\(bfseries|bf)\b/.test(a[4]) ? 'bf' : /\\(itshape|it)\b/.test(a[4]) ? 'it' : /\\scshape/.test(a[4]) ? 'sc' : 'bf';
    this.theoremStyles[name] = { head, body, punct: a[5].trim() || '' };
  }
  doDeclareMathOperator() {
    const star = this.readStar();
    const name = this.readCsArg();
    const body = this.readArgRaw() || [];
    this.defineMacro(name, 0, null, [{ t: 'cs', v: 'operatorname' }, ...(star ? [{ t: 'text', v: '*' }] : []), { t: 'bg' }, ...body, { t: 'eg' }]);
  }
  doDefinecolor() {
    this.readOptRaw();
    const name = this.argText(this.readArgRaw());
    const model = this.argText(this.readArgRaw());
    const spec = this.argText(this.readArgRaw());
    this.colors.set(name, { model, spec });
  }
  doColorlet() {
    this.readOptRaw();
    const name = this.argText(this.readArgRaw());
    this.readOptRaw();
    const spec = this.argText(this.readArgRaw());
    this.colors.set(name, { model: 'xcolor', spec });
  }

  // ---------- main parse ----------
  parseDocument() {
    const items = this.parseSeq({ kind: 'top' });
    let body = items;
    if (this.sawDocument) body = items.slice(this.bodyStart);
    return body;
  }

  parseTokens(tokens, frameKind = 'arg') {
    return this.withTokens(tokens, () => this.parseSeq({ kind: frameKind }));
  }

  // Parse a sequence of items until the frame ends. frame.kind: top | group | env | arg
  parseSeq(frame) {
    const items = [];
    for (;;) {
      const t = this.next();
      if (!t) return items;
      switch (t.t) {
        case 'text': items.push({ type: 'text', v: t.v }); break;
        case 'sp': items.push({ type: 'sp' }); break;
        case 'par': items.push({ type: 'par' }); break;
        case 'tilde': items.push({ type: 'text', v: ' ' }); break;
        case 'bg': {
          const children = this.parseSeq({ kind: 'group' });
          items.push({ type: 'group', children });
          break;
        }
        case 'eg':
          if (frame.kind === 'group') return items;
          break; // stray }
        case 'math': {
          const n = this.rawNext();
          if (n && n.t === 'math') items.push(this.displayMath('$$'));
          else { this.unread(n); items.push(this.inlineMath('$')); }
          break;
        }
        case 'amp': break;
        case 'param': break;
        case 'sup': items.push({ type: 'text', v: '^' }); break;
        case 'sub': items.push({ type: 'text', v: '_' }); break;
        case 'verb': items.push({ type: 'code', v: t.v }); break;
        case 'raw': items.push(this.rawEnv(t)); break;
        case 'cs': {
          if (t.v === 'end') {
            const name = this.envNameRaw();
            if (frame.kind === 'env' && frame.env === name) return items;
            const open = this.envStack.lastIndexOf(name);
            if (open >= 0 && frame.kind !== 'top' && frame.kind !== 'arg') {
              // implicitly close the current group/env
              this.unreadAll([{ t: 'cs', v: 'end' }, { t: 'bg' }, { t: 'text', v: name }, { t: 'eg' }]);
              if (frame.kind === 'env') this.warn('parse-error', 'unclosed environment ' + frame.env);
              return items;
            }
            if (name === 'document') { this.stopAll = true; return items; }
            this.warn('parse-error', 'stray \\end{' + name + '}');
            break;
          }
          const r = this.command(t, frame, items);
          if (r === STOP) return items;
          if (r) { if (Array.isArray(r)) items.push(...r); else items.push(r); }
          if (this.stopAll) return items;
          break;
        }
      }
      if (this.stopAll) return items;
    }
  }

  envNameRaw() {
    const a = this.readArgRaw();
    return a ? detok(a).replace(/\s+/g, '') : '';
  }

  // Parse the rest of the current frame under a switch (\bf, \color{..}, \small ...).
  switchRest(frame, style) {
    // A switch extends to the end of the enclosing group or environment.
    const children = this.parseSeq(frame);
    this.endedBySwitch = true;
    return { items: [{ type: 'group', style, children }] };
  }

  command(t, frame, items) {
    let name = t.v;
    if (t.complexMacro) return this.complexMacro(name, t.complexMacro);
    if (this.alias.has(name)) name = this.alias.get(name);
    const h = HANDLERS[name];
    if (h) return h.call(this, frame, items, name);
    if (name in SWITCHES) {
      const style = SWITCHES[name];
      const children = this.parseSeq(frame);
      items.push(...segmentWrap({ style }, children));
      return STOP;
    }
    if (name in TEXT_STYLE_CMDS) {
      const a = this.readArgRaw();
      return { type: 'group', style: TEXT_STYLE_CMDS[name], children: a ? this.parseTokens(a) : [] };
    }
    if (name in ACCENTS) return this.accent(name);
    if (name in TEXT_SYMBOLS) return { type: 'text', v: TEXT_SYMBOLS[name] };
    if (name in IGNORE) {
      this.skipArgs(IGNORE[name]);
      if (name === 'noindent') return { type: 'noindent' };
      if (name === 'centering' || name === 'raggedleft' || name === 'raggedright') return { type: 'align', v: name };
      return null;
    }
    if (this.urlCmds.has(name)) return this.url(name);
    if (this.theorems.has(name)) return null; // \lemma used as a command: nothing sensible
    return this.unknown(name);
  }

  unknown(name) {
    if (name.includes('@')) return null; // internals leaking out of a preamble
    this.warn('unknown-command', '\\' + name);
    // swallow an optional argument right after, render mandatory brace arguments
    const t = this.rawNext();
    if (t && t.t === 'text' && t.v === '[') { this.unread(t); this.readOptRaw(); } else this.unread(t);
    const children = [];
    for (;;) {
      const u = this.rawNext();
      if (u && u.t === 'bg') { const g = this.readGroupRaw(); if (children.length) children.push({ type: 'sp' }); children.push(...this.parseTokens(g)); }
      else { this.unread(u); break; }
    }
    return { type: 'unknown', name, children };
  }

  complexMacro(name, m) {
    // A user macro written in TeX programming we do not emulate: show its arguments as plain text.
    this.warn('complex-macro', '\\' + name);
    const args = this.readMacroArgs(m);
    const children = [];
    for (const a of args) { if (a && a.length) { if (children.length) children.push({ type: 'sp' }); children.push(...this.parseTokens(a)); } }
    return { type: 'unknown', name, children };
  }

  accent(name) {
    const a = this.readArgRaw();
    let base = a ? plainText(a) : '';
    if (base === 'ı' || base === '\\i') base = 'i';
    if (!base) base = ' ';
    return { type: 'text', v: (base[0] + ACCENTS[name]).normalize('NFC') + base.slice(1) };
  }

  url(name) {
    const a = this.readArgRaw() || [];
    const v = rawText(a);
    if (name === 'url') return { type: 'link', href: v, children: [{ type: 'group', style: 'url', children: [{ type: 'text', v, verbatim: true }] }] };
    return { type: 'group', style: 'tt', children: [{ type: 'text', v, verbatim: true }] };
  }

  rawEnv(t) {
    if (OPAQUE_ENVS.has(t.env)) {
      this.warn('unsupported-environment', t.env);
      return { type: 'opaque', env: t.env };
    }
    if (t.env === 'comment') return null;
    return { type: 'pre', v: t.v };
  }

  // ---------- math ----------
  collectMath(isEnd, inline = false) {
    const toks = [];
    let depth = 0;
    this.inMathCollect++;
    try {
      for (;;) {
        const t = this.next();
        if (!t) { this.warn('parse-error', 'unterminated math'); return toks; }
        if (inline && t.t === 'par') { this.unread(t); this.warn('parse-error', 'missing $ (math ended at paragraph break)'); return toks; }
        if (t.t === 'bg') depth++;
        else if (t.t === 'eg') depth--;
        if (depth <= 0 && isEnd(t)) return toks;
        toks.push(t);
      }
    } finally { this.inMathCollect--; }
  }
  inlineMath(kind) {
    let toks;
    if (kind === '$') toks = this.collectMath((t) => t.t === 'math', true);
    else toks = this.collectMath((t) => t.t === 'cs' && t.v === ')', true);
    this.mathCount++;
    return { type: 'math', toks: this.mathLabels(toks).toks };
  }
  displayMath(kind) {
    let toks;
    if (kind === '$$') toks = this.collectMath((t) => { if (t.t !== 'math') return false; const n = this.rawNext(); if (n && n.t !== 'math') this.unread(n); return true; });
    else toks = this.collectMath((t) => t.t === 'cs' && t.v === ']');
    return this.makeDisplay('equation*', toks);
  }
  mathEnv(env) {
    // collect until \end{env}, counting nested \begin{env}
    let nest = 0;
    const toks = this.collectMath((t) => {
      if (t.t !== 'cs' || (t.v !== 'end' && t.v !== 'begin')) return false;
      const a = this.rawNext();
      if (!a || a.t !== 'bg') { this.unread(a); return false; }
      const g = this.readGroupRaw();
      const name = detok(g).replace(/\s+/g, '');
      const back = [{ t: 'bg' }, ...g, { t: 'eg' }];
      if (name === env) {
        if (t.v === 'begin') { nest++; this.unreadAll(back); return false; }
        if (nest === 0) return true;
        nest--;
      }
      this.unreadAll(back);
      return false;
    });
    if (env === 'math') { this.mathCount++; return { type: 'math', toks: this.mathLabels(toks).toks }; }
    let alignatArg = null;
    if (env.startsWith('alignat')) {
      // leading {n}
      let i = 0; while (toks[i] && toks[i].t === 'sp') i++;
      if (toks[i] && toks[i].t === 'bg') { const j = toks.findIndex((x, k) => k > i && x.t === 'eg'); alignatArg = toks.slice(i + 1, j); toks.splice(0, j + 1); }
    }
    const d = this.makeDisplay(env, toks);
    d.alignatArg = alignatArg ? detok(alignatArg) : null;
    return d;
  }
  // Pull \label, \tag, \nonumber/\notag and \qedhere out of a math token list.
  mathLabels(toks) {
    const out = []; const labels = []; let tag = null; let tagStar = false; let nonumber = false; let qedhere = false;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === 'cs' && (t.v === 'label' || t.v === 'tag')) {
        let j = i + 1; let star = false;
        while (toks[j] && toks[j].t === 'sp') j++;
        if (t.v === 'tag' && toks[j] && toks[j].t === 'text' && toks[j].v === '*') { star = true; j++; }
        if (toks[j] && toks[j].t === 'bg') {
          let depth = 1, k = j + 1;
          for (; k < toks.length; k++) { if (toks[k].t === 'bg') depth++; else if (toks[k].t === 'eg' && --depth === 0) break; }
          const arg = toks.slice(j + 1, k);
          if (t.v === 'label') labels.push(rawText(arg).trim()); else { tag = arg; tagStar = star; }
          i = k; continue;
        }
      }
      if (t.t === 'cs' && (t.v === 'nonumber' || t.v === 'notag')) { nonumber = true; continue; }
      if (t.t === 'cs' && t.v === 'qedhere') { qedhere = true; continue; }
      out.push(t);
    }
    return { toks: out, labels, tag, tagStar, nonumber, qedhere };
  }
  makeDisplay(env, toks) {
    const base = env.replace(/\*$/, '');
    const numbered = NUMBERED_MATH.has(base) && !env.endsWith('*');
    const multiRow = /^(align|gather|eqnarray|flalign|alignat)/.test(base);
    const rowsToks = multiRow ? splitRows(toks) : [toks];
    const rows = rowsToks.map((r) => {
      const m = this.mathLabels(r);
      return { toks: m.toks, labels: m.labels, tag: m.tag, tagStar: m.tagStar, numbered: numbered && !m.nonumber, qedhere: m.qedhere };
    });
    if (base === 'multline' || !multiRow) {
      // one number for the whole display (multline: on the last line)
      const all = rows[0];
      if (base === 'multline') {
        const merged = this.mathLabels(toks);
        return this.finishDisplay({ type: 'display', env: base, rows: [{ toks: merged.toks, labels: merged.labels, tag: merged.tag, tagStar: merged.tagStar, numbered: numbered && !merged.nonumber, qedhere: merged.qedhere }] });
      }
      return this.finishDisplay({ type: 'display', env: base, rows: [all] });
    }
    // drop a trailing empty row (a final \\)
    while (rows.length > 1 && !rows[rows.length - 1].toks.some((x) => x.t !== 'sp')) {
      const last = rows.pop(); rows[rows.length - 1].labels.push(...last.labels);
    }
    return this.finishDisplay({ type: 'display', env: base, rows });
  }
  finishDisplay(d) {
    this.mathCount++;
    if (d.rows.some((r) => r.toks.some((x) => x.t === 'raw'))) {
      const raw = d.rows.flatMap((r) => r.toks).find((x) => x.t === 'raw');
      this.warn('unsupported-environment', raw.env);
      return { type: 'opaque', env: raw.env, labels: d.rows.flatMap((r) => r.labels) };
    }
    return d;
  }

  // ---------- environments ----------
  beginEnv(frame, items) {
    const name = this.envNameRaw();
    if (name === 'document') {
      this.sawDocument = true; this.bodyStart = items.length + 0; this.inBody = true;
      items.length = 0; this.bodyStart = 0; // drop preamble items
      for (const [k, w] of this.warnings) if (w.kind === 'unknown-command' || w.kind === 'unknown-environment' || w.kind === 'parse-error' || w.kind === 'unsupported-environment') this.warnings.delete(k);
      return null;
    }
    if (MATH_ENVS.has(name)) return this.mathEnv(name);
    this.envStack.push(name);
    try { return this.envBody(name, frame); } finally { this.envStack.pop(); }
  }
  body(name) { return this.parseSeq({ kind: 'env', env: name }); }

  envBody(name) {
    if (LIST_ENVS.has(name)) return this.list(name);
    if (this.theorems.has(name)) {
      const opt = this.readOptRaw();
      return { type: 'theorem', env: name, title: opt ? this.parseTokens(opt) : null, children: this.body(name) };
    }
    if (name === 'proof') {
      const opt = this.readOptRaw();
      return { type: 'proof', title: opt ? this.parseTokens(opt) : null, children: this.body(name) };
    }
    if (TABULAR_ENVS.has(name) || name === 'array' || name === 'tabularx') return this.tabular(name);
    if (name === 'thebibliography') { this.readArgRaw(); return { type: 'bib', children: this.body(name) }; }
    if (SIZE_ENVS.has(name)) return { type: 'group', style: SWITCHES[name], children: this.body(name), block: true };
    if (TRANSPARENT_ENVS.has(name)) { if (name === 'adjustbox' || name === 'otherlanguage' || name === 'spacing') this.readArgRaw(); return { type: 'group', children: this.body(name), block: true }; }
    if (name in BLOCK_ENVS) {
      const kind = BLOCK_ENVS[name];
      const node = { type: 'env', kind, name };
      if (kind === 'minipage') { this.readOptRaw(); this.readOptRaw(); this.readOptRaw(); node.width = this.argText(this.readArgRaw()); }
      if (name === 'subfigure') this.readOptRaw();
      if (kind === 'multicols') { this.readArgRaw(); this.readOptRaw(); }
      if (kind === 'figure' || kind === 'table') { if (name.startsWith('wrap')) { this.readOptRaw(); this.readArgRaw(); this.readOptRaw(); this.readArgRaw(); } else this.readOptRaw(); }
      if (kind === 'boxed') this.readOptRaw();
      node.children = this.body(name);
      return node;
    }
    if (name === 'enumerate*' || name === 'itemize*') return this.list(name.slice(0, -1), name);
    this.warn('unknown-environment', name);
    this.readOptRaw();
    return { type: 'env', kind: 'unknown', name, children: this.body(name) };
  }

  list(kind, envName = kind) {
    const opt = this.readOptRaw();
    let base = kind;
    if (/enum/.test(kind)) base = 'enumerate'; else if (/desc/.test(kind)) base = 'description'; else if (kind === 'list') { this.readArgRaw(); this.readArgRaw(); base = 'itemize'; } else base = 'itemize';
    const optText = opt ? detok(opt) : null;
    const children = hoistItems(this.parseSeq({ kind: 'env', env: envName }));
    const items = [];
    let cur = null;
    for (const c of children) {
      if (c.type === 'itemmark') { cur = { label: c.label, children: [] }; items.push(cur); }
      else if (cur) cur.children.push(c);
      else if (c.type === 'label' || c.type === 'setcounter') items.pre = (items.pre || []).concat(c);
    }
    return { type: 'list', kind: base, opt: optText, items, inline: /^inpara/.test(kind) };
  }

  tabular(name) {
    if (name === 'tabular*' || name === 'tabularx' || name === 'tabulary' || name === 'xtabular') this.readArgRaw();
    if (name === 'array' || name.startsWith('tabular') || name.startsWith('longtable')) this.readOptRaw();
    const spec = this.readArgRaw() || [];
    // body raw tokens up to \end{name}
    const toks = [];
    let nest = 0;
    for (;;) {
      const t = this.next(); // expanded: \newcommand{\row}[3]{#1 & #2 & #3 \\} must split into cells
      if (!t) break;
      if (t.t === 'cs' && (t.v === 'begin' || t.v === 'end')) {
        const a = this.rawNext();
        if (a && a.t === 'bg') {
          const g = this.readGroupRaw();
          const n = detok(g).replace(/\s+/g, '');
          if (n === name) { if (t.v === 'begin') nest++; else if (nest-- === 0) break; }
          toks.push(t, { t: 'bg' }, ...g, { t: 'eg' });
          continue;
        }
        this.unread(a);
      }
      toks.push(t);
    }
    const cols = parseColSpec(detok(spec));
    const rows = [];
    const rawRows = splitRows(toks, true);
    let head = null; // longtable \endhead
    for (const r of rawRows) {
      const row = { rules: [], cells: [], after: [] };
      let rt = r.slice();
      // leading rules
      for (;;) {
        let i = 0; while (rt[i] && (rt[i].t === 'sp' || rt[i].t === 'par')) i++;
        const x = rt[i];
        if (x && x.t === 'cs' && TABLE_ROW_COMMANDS.has(x.v)) {
          rt = rt.slice(i + 1);
          if (x.v === 'cline' || x.v === 'cmidrule' || x.v === 'specialrule' || x.v === 'hhline' || x.v === 'rowcolor' || x.v === 'addlinespace' || x.v === 'noalign') {
            // skip (..) [..] {..} args
            for (;;) {
              let k = 0; while (rt[k] && rt[k].t === 'sp') k++;
              const y = rt[k];
              if (y && y.t === 'text' && /^\(/.test(y.v)) { let m = k; while (rt[m] && !(rt[m].t === 'text' && rt[m].v.includes(')'))) m++; rt = rt.slice(m + 1); continue; }
              if (y && y.t === 'text' && y.v === '[') { let m = k; while (rt[m] && !(rt[m].t === 'text' && rt[m].v === ']')) m++; rt = rt.slice(m + 1); continue; }
              if (y && y.t === 'bg' && x.v !== 'addlinespace') { let m = k + 1, d = 1; for (; m < rt.length; m++) { if (rt[m].t === 'bg') d++; else if (rt[m].t === 'eg' && --d === 0) break; } rt = rt.slice(m + 1); if (x.v === 'specialrule') continue; break; }
              break;
            }
          }
          if (x.v === 'endhead' || x.v === 'endfirsthead') { head = rows.length; continue; }
          if (/rule|hline|cline|hhline|hdashline/.test(x.v)) row.rules.push(x.v);
          continue;
        }
        break;
      }
      const cells = splitCells(rt);
      if (cells.length === 1 && !cells[0].some((x) => x.t !== 'sp')) {
        // a rules-only row: attach rules to the previous row's bottom
        if (rows.length) rows[rows.length - 1].after.push(...row.rules); else if (row.rules.length) rows.pre = (rows.pre || []).concat(row.rules);
        continue;
      }
      for (const c of cells) row.cells.push(this.tableCell(c));
      rows.push(row);
    }
    if (rows.pre) { if (rows[0]) rows[0].rules.push(...rows.pre); }
    return { type: 'tabular', env: name, cols, rows, headRows: head };
  }
  tableCell(toks) {
    let i = 0; while (toks[i] && (toks[i].t === 'sp' || toks[i].t === 'par')) i++;
    const t = toks[i];
    if (t && t.t === 'cs' && (t.v === 'multicolumn' || t.v === 'multirow' || t.v === 'makecell')) {
      return this.withTokens(toks.slice(i + 1).concat(), () => {
        if (t.v === 'multicolumn') {
          const n = parseInt(this.argText(this.readArgRaw()), 10) || 1;
          const spec = parseColSpec(this.argText(this.readArgRaw()));
          const content = this.readArgRaw() || [];
          const rest = []; let r; while ((r = this.rawNext())) rest.push(r);
          return { span: n, align: spec[0] ? spec[0].align : 'c', children: this.parseTokens(content.concat(rest)) };
        }
        if (t.v === 'multirow') {
          this.readOptRaw(); const n = parseInt(this.argText(this.readArgRaw()), 10) || 1; this.readOptRaw(); this.readArgRaw(); this.readOptRaw();
          const content = this.readArgRaw() || [];
          return { rowspan: n, children: this.parseTokens(content) };
        }
        this.readOptRaw();
        const content = this.readArgRaw() || [];
        return { children: this.parseTokens(content) };
      });
    }
    return { children: this.parseTokens(toks) };
  }
}

const STOP = Symbol('stop');

// ---------- command handlers (this = Parser) ----------
const HANDLERS = {
  begin(frame, items) { return this.beginEnv(frame, items); },
  newcommand() { this.doNewcommand('newcommand'); return null; },
  renewcommand() { this.doNewcommand('renewcommand'); return null; },
  providecommand() { this.doNewcommand('providecommand'); return null; },
  DeclareRobustCommand() { this.doNewcommand('newcommand'); return null; },
  NewDocumentCommand() { const n = this.readCsArg(); const spec = this.argText(this.readArgRaw()); const body = this.readArgRaw() || []; const nargs = (spec.match(/[mO]/g) || []).length; this.defineMacro(n, nargs, null, body); return null; },
  def() { this.doDef(); return null; },
  gdef() { this.doDef(); return null; },
  edef() { this.doDef(); return null; },
  xdef() { this.doDef(); return null; },
  let() { this.doLet(); return null; },
  newenvironment() { this.doNewenvironment('newenvironment'); return null; },
  renewenvironment() { this.doNewenvironment('renewenvironment'); return null; },
  provideenvironment() { this.doNewenvironment('provideenvironment'); return null; },
  newtheorem() { this.doNewtheorem(); return null; },
  theoremstyle() { this.currentStyle = this.argText(this.readArgRaw()); return null; },
  newtheoremstyle() { this.doNewtheoremstyle(); return null; },
  DeclareMathOperator() { this.doDeclareMathOperator(); return null; },
  definecolor() { this.doDefinecolor(); return null; },
  colorlet() { this.doColorlet(); return null; },
  numberwithin() { this.readOptRaw(); const a = this.argText(this.readArgRaw()); const b = this.argText(this.readArgRaw()); this.counterWithin[a] = b; return null; },
  makeatletter() { this.lexer.atLetter = true; return null; },
  makeatother() { this.lexer.atLetter = false; return null; },
  DeclareUrlCommand() { const n = this.readCsArg(); this.readArgRaw(); if (n) this.urlCmds.add(n); return null; },
  title() { this.readOptRaw(); this.title = this.readArgRaw() || []; return null; },
  author() { this.readOptRaw(); this.author = this.readArgRaw() || []; return null; },
  date() { this.date = this.readArgRaw() || []; return null; },
  ensuremath() { const a = this.readArgRaw() || []; this.mathCount++; return { type: 'math', toks: a }; },
  thanks() { const a = this.readArgRaw() || []; return { type: 'footnote', thanks: true, children: this.parseTokens(a) }; },
  and() { return { type: 'and' }; },
  maketitle() { return { type: 'maketitle' }; },
  tableofcontents() { return { type: 'toc' }; },
  appendix() { return { type: 'appendix' }; },
  part(f, i) { return this.heading(0); },
  chapter() { return this.heading(0); },
  section() { return this.heading(1); },
  subsection() { return this.heading(2); },
  subsubsection() { return this.heading(3); },
  paragraph() { return this.heading(4); },
  subparagraph() { return this.heading(5); },
  addsec() { return this.heading(1, true); },
  label() { const a = this.readArgRaw(); return { type: 'label', key: rawText(a || []).trim() }; },
  ref(f, i, n) { return this.ref(n); }, eqref(f, i, n) { return this.ref(n); }, autoref(f, i, n) { return this.ref(n); },
  cref(f, i, n) { return this.ref(n); }, Cref(f, i, n) { return this.ref(n); }, pageref(f, i, n) { return this.ref(n); },
  nameref(f, i, n) { return this.ref(n); }, vref(f, i, n) { return this.ref(n); }, autopageref(f, i, n) { return this.ref(n); },
  cpageref(f, i, n) { return this.ref(n); }, Autoref(f, i, n) { return this.ref('autoref'); }, crefrange(f, i, n) { const a = this.readStar(); void a; const x = rawText(this.readArgRaw() || []).trim(); const y = rawText(this.readArgRaw() || []).trim(); return { type: 'ref', kind: 'cref', keys: [x, y], range: true }; },
  cite(f, i, n) { return this.cite(n); }, citep(f, i, n) { return this.cite(n); }, citet(f, i, n) { return this.cite(n); },
  citealp(f, i, n) { return this.cite(n); }, citealt(f, i, n) { return this.cite(n); }, citeauthor(f, i, n) { return this.cite(n); },
  citeyear(f, i, n) { return this.cite(n); }, Cite(f, i, n) { return this.cite(n); }, parencite(f, i, n) { return this.cite(n); },
  textcite(f, i, n) { return this.cite(n); }, autocite(f, i, n) { return this.cite(n); }, Citet(f, i, n) { return this.cite(n); },
  Citep(f, i, n) { return this.cite(n); }, citeyearpar(f, i, n) { return this.cite(n); }, footcite(f, i, n) { return this.cite(n); },
  bibitem() { const lab = this.readOptRaw(); const key = rawText(this.readArgRaw() || []).trim(); return { type: 'bibitem', key, label: lab ? this.parseTokens(lab) : null, labelText: lab ? plainText(lab) : null }; },
  newblock() { return { type: 'sp' }; },
  bibliography() { const a = this.argText(this.readArgRaw()); this.warn('bibliography-not-inlined', a); return { type: 'missing-bib', name: a }; },
  printbibliography() { this.readOptRaw(); this.warn('bibliography-not-inlined', 'printbibliography'); return { type: 'missing-bib', name: '' }; },
  footnote() { const o = this.readOptRaw(); const a = this.readArgRaw() || []; return { type: 'footnote', mark: o ? plainText(o) : null, children: this.parseTokens(a) }; },
  footnotemark() { const o = this.readOptRaw(); return { type: 'footnotemark', mark: o ? plainText(o) : null }; },
  footnotetext() { const o = this.readOptRaw(); const a = this.readArgRaw() || []; return { type: 'footnote', textOnly: true, mark: o ? plainText(o) : null, children: this.parseTokens(a) }; },
  caption() { const o = this.readOptRaw(); void o; const a = this.readArgRaw() || []; return { type: 'caption', children: this.parseTokens(a) }; },
  'caption*'() { const a = this.readArgRaw() || []; return { type: 'caption', star: true, children: this.parseTokens(a) }; },
  captionof() { const star = this.readStar(); const kind = this.argText(this.readArgRaw()); this.readOptRaw(); const a = this.readArgRaw() || []; return { type: 'caption', of: kind, star, children: this.parseTokens(a) }; },
  href() { const u = rawText(this.readArgRaw() || []).trim(); const a = this.readArgRaw() || []; return { type: 'link', href: u, children: this.parseTokens(a) }; },
  hyperref() { const o = this.readOptRaw(); const a = this.readArgRaw() || []; return o ? { type: 'ref', kind: 'hyperref', keys: [rawText(o).trim()], children: this.parseTokens(a) } : { type: 'group', children: this.parseTokens(a) }; },
  hyperlink() { this.readArgRaw(); const a = this.readArgRaw() || []; return { type: 'group', children: this.parseTokens(a) }; },
  hypertarget() { this.readArgRaw(); const a = this.readArgRaw() || []; return { type: 'group', children: this.parseTokens(a) }; },
  texorpdfstring() { const a = this.readArgRaw() || []; this.readArgRaw(); return { type: 'group', children: this.parseTokens(a) }; },
  includegraphics() { this.readStar(); const o = this.readOptRaw(); const k = rawText(this.readArgRaw() || []).trim(); return { type: 'img', key: k, opts: o ? detok(o) : '' }; },
  shelfasset() { const o = this.readOptRaw(); const k = rawText(this.readArgRaw() || []).trim(); const inline = !!o && /inline/.test(detok(o)); return { type: 'img', key: k, asset: true, inline, opts: o ? detok(o) : '' }; },
  input() { const a = this.argText(this.readArgRaw()); this.warn('input-not-inlined', a); return null; },
  include() { const a = this.argText(this.readArgRaw()); this.warn('input-not-inlined', a); return null; },
  item() { const o = this.readOptRaw(); return { type: 'itemmark', label: o ? this.parseTokens(o) : null }; },
  '\\'() { this.readStar(); this.readOptRaw(); return { type: 'linebreak' }; },
  newline() { return { type: 'linebreak' }; },
  tabularnewline() { return { type: 'linebreak' }; },
  par() { return { type: 'par' }; },
  '('() { return this.inlineMath('\\('); },
  '['() { return this.displayMath('\\['); },
  ')'() { return null; }, ']'() { return null; },
  qed() { return { type: 'qed' }; },
  qedhere() { return { type: 'qedhere' }; },
  qedsymbol() { return { type: 'text', v: '∎' }; },
  square() { return { type: 'text', v: '□' }; },
  Box() { return { type: 'text', v: '□' }; },
  blacksquare() { return { type: 'text', v: '■' }; },
  today() { return { type: 'today' }; },
  vspace() { this.readStar(); return { type: 'vspace', v: lengthEm(this.argText(this.readArgRaw())) }; },
  addvspace() { return { type: 'vspace', v: lengthEm(this.argText(this.readArgRaw())) }; },
  smallskip() { return { type: 'vspace', v: 0.3 }; },
  medskip() { return { type: 'vspace', v: 0.6 }; },
  bigskip() { return { type: 'vspace', v: 1.2 }; },
  hspace() { this.readStar(); return { type: 'hspace', v: lengthEm(this.argText(this.readArgRaw())) }; },
  rule() { this.readOptRaw(); const w = this.argText(this.readArgRaw()); const h = this.argText(this.readArgRaw()); return { type: 'rule', w, h, full: /\\(textwidth|linewidth|columnwidth|hsize)/.test(w) }; },
  hrule() { return { type: 'rule', full: true }; },
  hrulefill() { return { type: 'hrulefill' }; },
  dotfill() { return { type: 'text', v: ' … ' }; },
  color() { const o = this.readOptRaw(); const c = this.argText(this.readArgRaw()); return this.colorSwitch(o ? { model: this.argText(o), spec: c } : c); },
  textcolor() { const o = this.readOptRaw(); const c = this.argText(this.readArgRaw()); const a = this.readArgRaw() || []; return { type: 'group', color: o ? { model: this.argText(o), spec: c } : c, children: this.parseTokens(a) }; },
  colorbox() { const o = this.readOptRaw(); const c = this.argText(this.readArgRaw()); const a = this.readArgRaw() || []; return { type: 'group', bg: o ? { model: this.argText(o), spec: c } : c, children: this.parseTokens(a) }; },
  fcolorbox() { this.readOptRaw(); this.readArgRaw(); const c = this.argText(this.readArgRaw()); const a = this.readArgRaw() || []; return { type: 'group', bg: c, style: 'fbox', children: this.parseTokens(a) }; },
  makebox() { this.readOptRaw(); this.readOptRaw(); const a = this.readArgRaw() || []; return { type: 'group', style: 'nowrap', children: this.parseTokens(a) }; },
  parbox() { this.readOptRaw(); this.readOptRaw(); this.readOptRaw(); this.readArgRaw(); const a = this.readArgRaw() || []; return { type: 'group', block: true, children: this.parseTokens(a) }; },
  raisebox() { this.readArgRaw(); this.readOptRaw(); this.readOptRaw(); const a = this.readArgRaw() || []; return { type: 'group', children: this.parseTokens(a) }; },
  scalebox() { this.readArgRaw(); this.readOptRaw(); const a = this.readArgRaw() || []; return { type: 'group', children: this.parseTokens(a) }; },
  resizebox() { this.readStar(); this.readArgRaw(); this.readArgRaw(); const a = this.readArgRaw() || []; return { type: 'group', children: this.parseTokens(a) }; },
  phantom() { const a = this.readArgRaw() || []; return { type: 'group', style: 'phantom', children: this.parseTokens(a) }; },
  hphantom() { const a = this.readArgRaw() || []; return { type: 'group', style: 'phantom', children: this.parseTokens(a) }; },
  vphantom() { this.readArgRaw(); return null; },
  setcounter() { const c = this.argText(this.readArgRaw()); const v = parseInt(this.argText(this.readArgRaw()), 10); return Number.isFinite(v) ? { type: 'setcounter', name: c, value: v } : null; },
  addtocounter() { const c = this.argText(this.readArgRaw()); const v = parseInt(this.argText(this.readArgRaw()), 10); return Number.isFinite(v) ? { type: 'setcounter', name: c, value: v, add: true } : null; },
  // the owner's own macros (ontological paper) whose TeX we do not emulate; see README "built-ins for the corpus"
  lean() { const a = this.readArgRaw() || []; return { type: 'leantag', names: leanNames(rawText(a)) }; },
  nolean() { const o = this.readOptRaw(); return { type: 'leantag', text: o ? plainText(o) : 'not formalized' }; },
  lname() { const a = this.readArgRaw() || []; return { type: 'group', style: 'tt', children: [{ type: 'text', v: leanNames(rawText(a)).join(', '), verbatim: true }] }; },
  lfile() { const a = this.readArgRaw() || []; return { type: 'group', style: 'tt', children: [{ type: 'text', v: rawText(a), verbatim: true }] }; },
  leanname() { const a = this.readArgRaw() || []; return { type: 'group', style: 'tt', children: [{ type: 'text', v: rawText(a), verbatim: true }] }; },
};

Parser.prototype.heading = function (level, forceStar) {
  const star = this.readStar() || !!forceStar;
  const short = this.readOptRaw();
  const a = this.readArgRaw() || [];
  return { type: 'heading', level, star, title: this.parseTokens(a), short: short ? this.parseTokens(short) : null };
};
Parser.prototype.ref = function (kind) {
  const star = this.readStar();
  void star;
  const keys = rawText(this.readArgRaw() || []).split(',').map((s) => s.trim()).filter(Boolean);
  return { type: 'ref', kind, keys };
};
Parser.prototype.cite = function (kind) {
  this.readStar();
  const o1 = this.readOptRaw();
  const o2 = this.readOptRaw();
  const keys = rawText(this.readArgRaw() || []).split(',').map((s) => s.trim()).filter(Boolean);
  // \cite[post]{k}; natbib \citep[pre][post]{k}
  const pre = o2 ? (o1 && o1.length ? this.parseTokens(o1) : null) : null;
  const post = o2 ? (o2.length ? this.parseTokens(o2) : null) : (o1 && o1.length ? this.parseTokens(o1) : null);
  return { type: 'cite', kind, keys, pre, post };
};
Parser.prototype.colorSwitch = function (color) {
  // \color{x}: applies to the rest of the enclosing group; we cannot see the frame from here, so the caller wraps.
  return { type: 'colorswitch', color };
};

export const BUILTIN_NAMES = new Set([...Object.keys(HANDLERS), ...Object.keys(SWITCHES), ...Object.keys(TEXT_STYLE_CMDS),
  ...Object.keys(ACCENTS), ...Object.keys(TEXT_SYMBOLS), ...Object.keys(IGNORE), 'url', 'nolinkurl', 'path', 'end']);
// Built-ins that win over the user's own definition (definitions written in TeX programming we do not emulate).
const BUILTINS_OVER_USER = new Set(['lean', 'nolean', 'lname', 'lfile', 'leanname']);

// Commands a table row may start with (rules, longtable heads, ...): handled by the tabular parser.
export const TABLE_ROW_COMMANDS = new Set(['hline', 'toprule', 'midrule', 'bottomrule', 'cline', 'cmidrule', 'addlinespace',
  'specialrule', 'hhline', 'rowcolor', 'endhead', 'endfirsthead', 'endfoot', 'endlastfoot', 'morecmidrules', 'noalign', 'cr',
  'hdashline', 'newpage', 'clearpage', 'pagebreak', 'nopagebreak', 'relax', 'centering', 'small', 'footnotesize']);
// Commands handled only in a particular place, so they are not in `commands`: table rows (above), table cells
// (\multicolumn \multirow \makecell), column specs (>{\centering\arraybackslash}), and counter formats in
// enumerate/enumitem labels and \renewcommand{\theenumi} (\roman* ...).
export const CONTEXT_COMMANDS = [...TABLE_ROW_COMMANDS, 'multicolumn', 'multirow', 'makecell', 'arraybackslash',
  'tabularnewline', 'arabic', 'alph', 'Alph', 'roman', 'Roman', 'fnsymbol'];

// Environments KaTeX 0.19 typesets inside math (we pass them through): a bundler must not lower them there.
export const KATEX_ENVS = ['array', 'darray', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'matrix*',
  'pmatrix*', 'bmatrix*', 'Bmatrix*', 'vmatrix*', 'Vmatrix*', 'smallmatrix', 'subarray', 'cases', 'dcases', 'rcases',
  'drcases', 'aligned', 'split', 'gathered', 'alignedat', 'CD'];

export function supportedLists() {
  const commands = [...BUILTIN_NAMES].filter((n) => /^[A-Za-z]+\*?$/.test(n) && !(n in IGNORE && n.length < 2)).sort();
  return {
    commands,
    ignoredCommands: Object.keys(IGNORE).filter((n) => /^[A-Za-z]+$/.test(n)).sort(),
    environments: [...new Set([...LIST_ENVS, ...TRANSPARENT_ENVS, ...Object.keys(BLOCK_ENVS), ...SIZE_ENVS,
      ...TABULAR_ENVS, 'array', 'proof', 'thebibliography', 'verbatim', 'verbatim*', 'Verbatim', 'lstlisting',
      'minted', 'alltt', 'comment', 'enumerate*', 'itemize*', '<any \\newtheorem environment>',
      '<any \\newenvironment environment>'])].sort(),
    mathEnvironments: [...MATH_ENVS].sort(),
    contextCommands: [...new Set(CONTEXT_COMMANDS)].sort(),
    katexEnvironments: [...KATEX_ENVS].sort(),
  };
}

// ---------- helpers ----------
// \begin{itemize}\small \item ...: the switch group swallowed the \items; lift them out (the switch is lost).
function hoistItems(children) {
  const out = [];
  for (const c of children) {
    if (c.type === 'group' && c.children.some((x) => x.type === 'itemmark' || (x.type === 'group' && x.children.some((y) => y.type === 'itemmark')))) out.push(...hoistItems(c.children));
    else out.push(c);
  }
  return out;
}
function substitute(body, args) {
  const out = [];
  for (const t of body) {
    if (t.t === 'param') {
      if (t.v === '#') out.push({ t: 'param', v: '#' });
      else { const a = args[parseInt(t.v, 10) - 1]; if (a) out.push(...a); }
    } else out.push(t);
  }
  return out;
}
function isComplex(tokens) {
  let csname = false;
  for (const t of tokens) {
    if (t.t !== 'cs') continue;
    if (t.v.includes('@')) return true;
    if (CSNAME_OK.has(t.v)) { csname = true; continue; }
    if (COMPLEX_CS.has(t.v)) return true;
  }
  void csname;
  return false;
}
// Plain text of a token list (for titles of theorems in \newtheorem, labels, etc.)
export function plainText(tokens) {
  let s = '';
  for (const t of tokens) {
    if (t.t === 'text') s += t.v; else if (t.t === 'sp') s += ' '; else if (t.t === 'tilde') s += ' ';
    else if (t.t === 'cs') { if (t.v in TEXT_SYMBOLS) s += TEXT_SYMBOLS[t.v]; else if (t.v === 'i') s += 'i'; }
  }
  return s.replace(/\s+/g, ' ').trim();
}
// Raw text of an argument such as a label key or URL (control symbols like \% \# \_ \& become the character).
function rawText(tokens) {
  let s = '';
  for (const t of tokens) {
    if (t.t === 'text') s += t.v; else if (t.t === 'sp') s += ' '; else if (t.t === 'tilde') s += '~';
    else if (t.t === 'sub') s += '_'; else if (t.t === 'sup') s += '^'; else if (t.t === 'amp') s += '&';
    else if (t.t === 'param') s += '#' + t.v; else if (t.t === 'math') s += '$';
    else if (t.t === 'bg') s += '{'; else if (t.t === 'eg') s += '}';
    else if (t.t === 'cs') s += t.v.length === 1 ? t.v : '\\' + t.v;
  }
  return s;
}
function leanNames(s) {
  return s.split(',').map((x) => x.trim().replace(/^Ontological\./, '')).filter(Boolean);
}
// Split a token list at top-level \\ (and \cr) into rows. Skips \\* and \\[len].
export function splitRows(toks, keepEmpty = false) {
  const rows = []; let cur = []; let depth = 0; let env = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === 'bg') depth++; else if (t.t === 'eg') depth--;
    else if (t.t === 'cs' && t.v === 'begin') env++; else if (t.t === 'cs' && t.v === 'end') env--;
    if (depth === 0 && env === 0 && t.t === 'cs' && (t.v === '\\' || t.v === 'cr' || t.v === 'tabularnewline')) {
      rows.push(cur); cur = [];
      let j = i + 1;
      while (toks[j] && toks[j].t === 'sp') j++;
      if (toks[j] && toks[j].t === 'text' && toks[j].v === '*') j++;
      while (toks[j] && toks[j].t === 'sp') j++;
      if (toks[j] && toks[j].t === 'text' && toks[j].v === '[') { while (toks[j] && !(toks[j].t === 'text' && toks[j].v === ']')) j++; j++; } else j = i + 1;
      i = j - 1;
      continue;
    }
    cur.push(t);
  }
  if (cur.some((x) => x.t !== 'sp') || keepEmpty === false || !rows.length) rows.push(cur);
  return rows;
}
function splitCells(toks) {
  const cells = []; let cur = []; let depth = 0; let env = 0;
  for (const t of toks) {
    if (t.t === 'bg') depth++; else if (t.t === 'eg') depth--;
    else if (t.t === 'cs' && t.v === 'begin') env++; else if (t.t === 'cs' && t.v === 'end') env--;
    if (depth === 0 && env === 0 && t.t === 'amp') { cells.push(cur); cur = []; continue; }
    cur.push(t);
  }
  cells.push(cur);
  return cells;
}
export function parseColSpec(spec) {
  const cols = [];
  let s = spec.replace(/\s+/g, '');
  // expand *{n}{spec}
  for (let guard = 0; guard < 10 && /\*\{(\d+)\}/.test(s); guard++) {
    s = s.replace(/\*\{(\d+)\}\{((?:[^{}]|\{[^{}]*\})*)\}/, (m, n, x) => x.repeat(Math.min(parseInt(n, 10), 50)));
  }
  let i = 0; let borderLeft = false;
  const skipGroup = () => { if (s[i] !== '{') return ''; let d = 0, j = i; for (; j < s.length; j++) { if (s[j] === '{') d++; else if (s[j] === '}' && --d === 0) break; } const g = s.slice(i + 1, j); i = j + 1; return g; };
  while (i < s.length) {
    const c = s[i++];
    if (c === '|') { if (cols.length) cols[cols.length - 1].borderRight = true; else borderLeft = true; continue; }
    if (c === '@' || c === '!' || c === '>' || c === '<') { skipGroup(); continue; }
    if (c === 'l' || c === 'c' || c === 'r') { cols.push({ align: c }); continue; }
    if (c === 'p' || c === 'm' || c === 'b') { const w = skipGroup(); cols.push({ align: 'l', wrap: true, width: w }); continue; }
    if (c === 'X' || c === 'L' || c === 'C' || c === 'R' || c === 'J' || c === 'Y') { cols.push({ align: { C: 'c', R: 'r' }[c] || 'l', wrap: true }); continue; }
    if (c === 'S' || c === 'D') { if (s[i] === '[') { i = s.indexOf(']', i) + 1 || s.length; } cols.push({ align: 'c' }); continue; }
    if (c === '{') { i--; skipGroup(); continue; }
  }
  if (cols[0] && borderLeft) cols[0].borderLeft = true;
  return cols;
}
function lengthEm(s) {
  const m = /^(-?[\d.]+)\s*(pt|em|ex|mm|cm|in|bp|pc|mu)?/.exec(s.trim());
  if (!m) return /skip/.test(s) ? (/big/.test(s) ? 1.2 : /med/.test(s) ? 0.6 : 0.3) : 0;
  const v = parseFloat(m[1]);
  const u = { pt: 1 / 10, em: 1, ex: 0.45, mm: 0.284, cm: 2.84, in: 7.2, bp: 0.1, pc: 1.2, mu: 1 / 18 }[m[2] || 'pt'];
  return Math.round(v * u * 100) / 100;
}

// ---------- paragraphs ----------
const INLINE = new Set(['text', 'sp', 'math', 'group', 'unknown', 'linebreak', 'label', 'ref', 'cite', 'footnote',
  'footnotemark', 'link', 'code', 'img', 'qed', 'qedhere', 'today', 'hspace', 'and', 'leantag', 'hrulefill',
  'colorswitch', 'noindent', 'align', 'setcounter', 'bibitem', 'itemmark', 'rule']);

function hasBlock(items) {
  for (const it of items) {
    if (it.type === 'par') return true;
    if (!INLINE.has(it.type)) return true;
    if (it.type === 'group' && (it.block || hasBlock(it.children))) return true;
    if (it.type === 'unknown' && hasBlock(it.children)) return true;
    if (it.type === 'rule' && it.full) return true;
    if (it.type === 'img' && it.asset && !it.inline) return true;
  }
  return false;
}

// \color{x} inside a sequence: wrap the rest of that sequence.
function applyColorSwitches(items) {
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.type === 'colorswitch') {
      const rest = items.splice(i + 1);
      items.splice(i, 1, ...segmentWrap({ color: it.color }, applyColorSwitches(rest)));
      break;
    }
    if (it.children && it.type !== 'display') applyColorSwitches(it.children);
    if (it.title && Array.isArray(it.title)) applyColorSwitches(it.title);
    if (it.items) for (const li of it.items) { applyColorSwitches(li.children); if (li.label) applyColorSwitches(li.label); }
    if (it.rows && it.type === 'tabular') for (const r of it.rows) for (const c of r.cells) applyColorSwitches(c.children);
  }
  return items;
}

// Wrap items in a styled group, one group per paragraph, so text before the switch stays in its paragraph.
function segmentWrap(props, children) {
  const out = []; let seg = [];
  const push = () => { if (seg.length) out.push({ type: 'group', ...props, children: seg }); seg = []; };
  for (const c of children) { if (c.type === 'par') { push(); out.push(c); } else seg.push(c); }
  push();
  return out;
}

// Group inline runs into paragraphs; groups that contain blocks become block-level divs.
export function toBlocks(items) {
  const blocks = [];
  let cur = null;
  let noindentNext = false;
  let afterBlock = false;
  const flush = () => {
    if (!cur) return;
    trimInline(cur.children);
    if (cur.children.some(visibleInline)) blocks.push(cur);
    else if (cur.children.length) blocks.push({ type: 'marks', children: cur.children });
    cur = null;
  };
  const inline = (it) => {
    if (!cur) { cur = { type: 'p', children: [], noindent: noindentNext, cont: afterBlock }; noindentNext = false; }
    if (it.type === 'noindent') { if (!cur.children.some(visibleInline)) cur.noindent = true; return; }
    cur.children.push(it);
  };
  for (const it of items) {
    if (it.type === 'par') { flush(); afterBlock = false; continue; }
    if (it.type === 'noindent' && !cur) { noindentNext = true; continue; }
    const isGroupBlock = (it.type === 'group' || it.type === 'unknown') && (it.block || hasBlock(it.children));
    if (INLINE.has(it.type) && !isGroupBlock && !(it.type === 'rule' && it.full) && !(it.type === 'img' && it.asset && !it.inline)) {
      if (it.type === 'sp' && !cur) continue;
      inline(it); continue;
    }
    flush();
    if (isGroupBlock) blocks.push({ type: 'div', style: it.style, color: it.color, bg: it.bg, name: it.name, unknown: it.type === 'unknown', children: toBlocks(it.children) });
    else blocks.push(blockify(it));
    afterBlock = it.type === 'display' || it.type === 'list' || it.type === 'opaque';
  }
  flush();
  // \paragraph{X} is run-in: it starts the next paragraph
  for (let i = 0; i < blocks.length - 1; i++) {
    const b = blocks[i];
    if (b.type === 'heading' && b.level >= 4 && blocks[i + 1].type === 'p') { blocks[i + 1].runin = b; blocks.splice(i, 1); }
  }
  return blocks;
}
function blockify(it) {
  if (it.type === 'env' || it.type === 'theorem' || it.type === 'proof' || it.type === 'bib') it.children = toBlocks(it.children);
  if (it.type === 'list') for (const li of it.items) li.children = toBlocks(li.children);
  return it;
}
function visibleInline(it) {
  if (it.type === 'sp') return false;
  if (it.type === 'text') return /\S/.test(it.v) && it.v !== '­';
  if (it.type === 'label' || it.type === 'setcounter' || it.type === 'align') return false;
  if (it.type === 'group' || it.type === 'unknown') return it.children.some(visibleInline) || it.style === 'phantom';
  return true;
}
function trimInline(ch) {
  while (ch.length && (ch[0].type === 'sp' || ch[0].type === 'linebreak')) ch.shift();
  while (ch.length && (ch[ch.length - 1].type === 'sp' || ch[ch.length - 1].type === 'linebreak')) ch.pop();
}

// ---------- public ----------
export function parseShelfTex(source, opts = {}) {
  const p = new Parser(String(source || ''), opts);
  let items;
  try { items = p.parseDocument(); } catch (e) {
    p.warn('parse-error', String(e && e.message || e));
    items = [{ type: 'text', v: '' }];
  }
  applyColorSwitches(items);
  const blocks = toBlocks(items);
  p.stopAll = false;
  const parseTitle = (toks) => (toks ? p.parseTokens(toks) : null);
  const title = parseTitle(p.title); const author = parseTitle(p.author); const date = parseTitle(p.date);
  for (const x of [title, author, date]) if (x) applyColorSwitches(x);
  return {
    type: 'document',
    blocks,
    title, author, date,
    titleText: p.title ? plainText(p.title) : '',
    theorems: Object.fromEntries([...p.theorems].map(([k, v]) => [k, { title: v.title, counter: v.counter || null, within: v.within || null, style: p.theoremStyles[v.style] || THEOREM_STYLES.plain, numbered: v.numbered }])),
    counterWithin: { ...p.counterWithin },
    colors: Object.fromEntries(p.colors),
    macros: p.macros,
    mathCount: p.mathCount,
    warnings: [...p.warnings.values()],
  };
}
