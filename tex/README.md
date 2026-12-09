# Shelf TeX

Renders the owner's LaTeX on the phone as reflowing HTML, with math typeset by vendored KaTeX
(`app/vendor/katex`, 0.19.1, MIT; re-vendor with `test/tex/vendor-katex.sh`). No TeX engine, no build step,
plain ES modules (Safari 16+). What it accepts was derived from the owner's documents: see
[`test/tex/SURVEY.md`](../../test/tex/SURVEY.md) for every command/environment in the corpus with counts.

## API (`shelftex.js`)

```js
import { renderShelfTex, parseShelfTex, listUnsupported } from './tex/shelftex.js';
// CSS: <link rel="stylesheet" href="tex/shelftex.css"> (it @imports ../vendor/katex/katex.min.css)

const view = renderShelfTex(bundle, container, {
  scale: 1,          // text size; same as view.setScale()
  night: false,      // same as view.setNight(); a .night ancestor also works
  position: saved,   // a value from view.getPosition(): restore the reading position
  lazy: 'auto',      // 'auto': typeset math near `position` synchronously (≤250 ms), the rest in idle time
                     // true: small synchronous budget; false: typeset everything synchronously
  scroller: el,      // the element that scrolls (default: nearest scrolling ancestor, else the page)
  topInset: 0,       // px, or () => px: height of a bar overlaying the scroller's top; getPosition/setPosition and
                     // the current heading are measured from that line instead of the scroller's top edge
  idPrefix: 'stx-',  // prefix of every id the renderer creates
  backButton: true,  // floating "↩ Back" after following a reference
  debug: false,      // outline unknown commands/environments
  onNavigate: (id) => {},
});
view.headings   // [{id, level, number, title}]  level 1 section, 2 subsection, 3 subsubsection, 4 \paragraph
view.title      // plain-text \title (or bundle.meta.title)
view.warnings   // live array [{kind, name, count}]; complete once view.ready resolves
view.ready      // Promise<view>: all math typeset
view.stats      // {formulas, buildMs, mathMs, totalMs, syncMath}
view.getPosition()  // {block, offset, heading, fraction}: block index + fraction inside it (stable across zoom,
                    // rotation and reloads); heading = id of the heading above; fraction = whole-scroll fraction
view.setPosition(p) // accepts any of those (block+offset preferred, then heading, then fraction)
view.setScale(1.3)  // sets --stx-scale on the root and keeps the reading position
view.setNight(true)
view.scrollToId(id) // pushes the back stack
view.destroy()      // removes DOM, observers, blob: URLs
```

`bundle` is the shelf-tex JSON object or a raw LaTeX string. `parseShelfTex(source)` returns the AST
(pure, runs under node); `listUnsupported(source)` returns parse-time warnings without a DOM.

Warning kinds: `unknown-command`, `unknown-environment`, `unsupported-environment` (tikz etc. without an asset),
`complex-macro` (a user macro written in TeX programming: its arguments are shown), `macro-ignored` (a
redefinition of a built-in we keep, e.g. `\renewcommand{\section}{\@startsection…}`), `unresolved-ref`,
`unresolved-cite`, `missing-asset`, `math-error` (KaTeX rejected a formula; it is shown as source),
`input-not-inlined`, `bibliography-not-inlined`, `parse-error`, `unknown-color`.

Theming: everything is under `.stx` (the `<article>` created inside `container`). One variable,
`--stx-scale`, sizes text and math together; colors are `--stx-*` variables with a `.stx.night` /
`.night .stx` variant. `--stx-scroll-margin` keeps targets clear of a sticky app header.

## Bundle format (contract with `bin/shelf`)

```json
{ "format": "shelf-tex", "version": 1,
  "main": "full LaTeX incl. preamble; \\input inlined; comments stripped; \\bibliography replaced by the .bbl",
  "assets": { "<key>": { "mime": "image/svg+xml|image/png|image/jpeg", "data": "<base64>", "width": 0, "height": 0 } },
  "meta": { "title": "…", "source": "…", "generated": "ISO time" } }
```

- `\includegraphics[width=0.6\textwidth]{fig/a.pdf}` looks up `assets["fig/a.pdf"]` (the key is the argument as
  written). `width=x\textwidth|\linewidth`, `scale=` and absolute widths become a percentage of the column (≤100%).
- `\shelfasset{key}` (block, centered) and `\shelfasset[inline]{key}`: images the bundler made from environments
  listed in `supported.json` → `needAsset` (tikzpicture, tikzcd, …).
- Without assets (raw .tex): missing images and tikz pictures render as a small labelled placeholder.
- Images become `blob:` URLs (CSP `img-src blob:` is already allowed). Comments are stripped again anyway.

## The language

Handled (full machine-readable list: `supported.json`, generated from the parser by `test/tex/gen-supported.mjs`):

- **Preamble**: `\documentclass`, `\usepackage` and layout settings skipped; `\title \author \date \thanks`;
  `\newcommand \renewcommand \providecommand \DeclareRobustCommand \def` (plain `#1…#9` parameters), optional
  first argument with default, `\let`, `\DeclareMathOperator(*)`, `\newenvironment` (with arguments),
  `\expandafter\def\csname…\endcsname` and `\csname…\endcsname`, `\newtheorem` (shared counters `[theorem]`,
  `[section]` numbering, starred), `\theoremstyle` plain/definition/remark and `\newtheoremstyle` (body font),
  `\numberwithin`, `\definecolor`/`\colorlet`, `\setcounter`/`\addtocounter`, `\appendix`.
  User macros are expanded by our expander in text *and* math (KaTeX gets expanded source).
- **Structure**: `\maketitle`, `abstract`, `\part…\subparagraph` (starred, short titles; `\paragraph` is run-in),
  `\tableofcontents` (linked), footnotes (numbered; tap → preview sheet; also listed as Notes at the end),
  `\label \ref \eqref \autoref \cref \Cref \pageref \nameref`, `\cite \citep \citet …` with optional
  pre/post notes (numeric or natbib author-year labels from the .bbl), `thebibliography`, `\href \url`.
  Tapping a reference to a theorem/equation/figure/table/item/footnote/citation opens a preview sheet with
  "Go there"; section links jump directly; "↩ Back" returns. `\pageref` has no pages: it shows "Theorem 2.3".
- **Text**: paragraphs, `\emph \textit \textbf \texttt \textsc \textsf \textrm \textup \underline …`,
  `{\it …} {\bf …} \em` and size switches, quotes/dashes/`~`, `\\`, `\par`, spacing commands (approximate),
  accents, special characters, `\today`, `\color \textcolor \colorbox` (named, dvipsnames, `red!50!black`,
  `\definecolor` HTML/rgb/RGB/gray/cmyk; a lighter twin is computed for night mode), `center flushleft
  flushright quote quotation verse`, `verbatim \verb` (and lstlisting/minted as plain code), lists (nested;
  `\item[label]`; enumerate-package `[(a)]` and enumitem `label=(\roman*), ref=…, start=, resume`),
  `tabular tabularx longtable` (l c r p m b X, `|`, `\hline`, booktabs, `\multicolumn`, `\multirow`; rows
  produced by macros are expanded first), `figure table` with `\caption` (numbered) and `\centering`,
  `minipage` (stacked), `multicols` (one column), theorem environments with `[Name]`, `proof` with optional
  title, QED and `\qedhere`.
- **Math**: `$…$ \(…\) $$…$$ \[…\]`, `equation(*) align(*) gather(*) multline(*) eqnarray(*) flalign(*)
  alignat(*)`, anything KaTeX knows inside. We number equations ourselves (per row of align/gather,
  `\nonumber \notag \tag \tag*`, `\numberwithin`) and pass `\tag{…}` to KaTeX, so `\eqref` always agrees.
  `\ref`/`\eqref`/`\cite` inside math are resolved. `array`/`tabular` column specs with `>{…} @{…} p{…}` are
  rewritten for KaTeX. Shims for what KaTeX lacks are in `katex-shims.js`. Wide displays scroll inside their
  own box (with edge shadows); the equation number moves after the formula when it does not fit.

How unknowns degrade (never fatal): an unknown `\foo[opt]{a}{b}` renders `a b` and is counted; an unknown
environment renders its body; tikz-like environments without an asset become a placeholder; a user macro written
in TeX programming (`\ifdim`, `\edef`, `\@for` …) shows its arguments; `$` left open stops at the paragraph end;
stray `}`/`\end{x}` are skipped; unclosed environments are closed at the enclosing `\end`; macro recursion is cut
off after 200 000 expansions. Built-ins for the corpus: `\lean{…}`, `\nolean`, `\lname`, `\lfile` from the
ontological paper (rendered as a right-aligned `[Lean: …]` tag) win over their TeX definitions.

Security: DOM is built with `createElement`/`textContent` only; styles go through the CSSOM; links only for
`http(s):`/`mailto:`; KaTeX `trust` allows only `\href`/`\url` with those schemes.

CSP: works under the app's CSP unchanged. KaTeX's `katex.render()` sets styles through the CSSOM, which
`style-src 'self'` allows; `renderToString()` + `innerHTML` does not work (every `style=""` is blocked). The one
`setAttribute('style')` inside KaTeX (the SVG of `\vec`, `\oiint`) is routed to the CSSOM by `katex-csp.js`.
Proof: `node test/tex/csp.mjs`.

## Files to precache (service worker)

`tex/shelftex.js tex/parser.js tex/lexer.js tex/number.js tex/render.js tex/colors.js tex/katex-shims.js
tex/mathfix.js tex/katex-csp.js tex/shelftex.css vendor/katex/katex.mjs vendor/katex/katex.min.css` and the 20
`vendor/katex/fonts/*.woff2` (296 KB). `supported.json` is for the bundler, not the app.

## Tests

```bash
node test/tex/unit.mjs          # parser, numbering, shims, supported.json freshness (no browser)
node test/tex/numbering.mjs     # our section/theorem/equation/figure numbers vs pdftotext of the PDFs
node test/tex/browser.mjs [id] [--shots]   # every corpus doc at 390 px in Chrome under the app CSP
node test/tex/interact.mjs      # previews, back, footnotes, lazy math, position restore, link safety
node test/tex/csp.mjs           # KaTeX under the CSP, three ways
node test/tex/survey.mjs        # rewrite SURVEY.md
node test/tex/gen-supported.mjs # rewrite supported.json from the parser tables
node test/tex/serve.mjs         # demo: http://127.0.0.1:4792/test/tex/demo.html (corpus picker, open .tex/.json)
```

Browser tests use Playwright from `require('playwright')` or a local runtime (see `test/tex/pw.mjs`), with
Playwright's Chromium if downloaded, else the installed Google Chrome. Screenshots go to `test/tex/out/`
(git-ignored). The corpus is read in place, read-only; missing files are skipped.
