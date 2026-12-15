# Shelf Lean

Lean presentations on the phone: prose with elaborated, highlighted Lean code. Tap a name for its type and
docstring; tap a tactic (or the ⊢ at the end of a line) for the proof state after it, and walk the proof with
Previous / Next. Messages (`#eval`, `#check`, errors, warnings) sit under the line they belong to; `sorry` is
marked. Plain ES modules, no build step, works under the app's CSP.

The Mac side (`bin/shelflean_bundle.py`) runs real Lean: [Verso](https://github.com/leanprover/verso) for
presentations, SubVerso's extractor for plain modules. The phone never sees HTML: the bundle is a JSON tree that
the renderer turns into DOM through an allow-list (`sanitize.js`).

## Making a Lean explanation

```bash
python3 bin/shelflean_bundle.py new TOPIC --title "Plain title"   # -> lean-template/Drafts/TOPIC.lean (git-ignored)
# write it: Verso markup (Markdown-like) with ```lean blocks; short sentences; no sorry
python3 bin/shelflean_bundle.py build lean-template/Drafts/TOPIC.lean -o OUT.shelf.json
```

- The build copies the document into the template project (`lean-template/.shelf-docs/`, git-ignored), runs
  `lake build` there (Lean v4.37.0, Verso v4.37.0), then `ShelfLean.exportDoc` writes Verso's own JSON of the
  document, which the script packs. A first build after a change takes 10-20 s.
- Every ```` ```lean ```` block is elaborated. An unexpected error fails the build; a block meant to fail is
  written ```` ```lean +error ````. `sorry` builds but is reported (`check: 1 sorry`).
- Useful markup: `# Section`, `_emphasis_`, `*bold*`, `` `code` ``, `` {lean}`term` `` (inline, with hovers),
  `` $`x^2` `` (maths, KaTeX on the phone), `[text](https://…)`, ` * item`. Header block `%%% authors := [...] %%%`.
- `set_option pp.fieldNotation false` before `#doc` prints `S n` rather than `n.S` in proof states.
- Verso docs are tied to the template's toolchain and cannot import Mathlib (there is no Mathlib for it here, and
  none should be built). For code that needs Mathlib or another existing project, use the module route:

```bash
python3 bin/shelflean_bundle.py build PROJECT/Lib/Some/Module.lean -o OUT.shelf.json
python3 bin/shelflean_bundle.py build EXPLAIN.lean --project PROJECT   # a file outside the project
```

  Module docs `/-! … -/` (Markdown) become prose, declaration docstrings become prose above their code, the rest is
  code with hovers and proof states. It needs the project already built; it reads that project's `.lake`
  (LEAN_PATH, read-only) and re-elaborates only the one file with the project's own toolchain, using
  `subverso-extract-mod` built once per toolchain under `~/.cache/shelf-lean/subverso/<toolchain>/` (about 1 min,
  210 MB each). Works for toolchains v4.25 and later (SubVerso's module-system branch). An explanation that needs
  Mathlib is therefore written as a plain `.lean` file with `/-! … -/` prose between the code, placed outside the
  project and built with `--project`.

`build_bundle(path, title=None, project=None) -> (bundle, report)` and `bundle_bytes(bundle)` are the API for
`bin/shelf`; the report has `stats` (tokens, tactics, errors, warnings, infos, sorry), `proofs`, `steps`, `bytes`,
`problems` and `lean_messages`.

## Bundle format (`shelf-lean`, version 1)

```jsonc
{ "format": "shelf-lean", "version": 1,
  "meta": { "title", "kind": "verso"|"module", "toolchain": "4.37.0", "verso": "v4.37.0", "subverso": "c0ab2360a335",
            "built": "ISO time", "source": "File.lean", "module"?: "Lib.Some.Module", "authors"?: ["…"] },
  "body":   [Block],
  "hovers": [{ "k": "const"|"var"|"term"|"kw"|"opt", "n"?: "Nat.add", "sig"?: "Nat.add : Nat → Nat → Nat", "doc"?: [Block] }],
  "goals":  [[Goal]] }          // a proof state = the goals after one tactic; [] = no goals left
```

- **Block**: `{t:"h", n:1-4, c:[Inline]}`, `{t:"p", c}`, `{t:"ul"|"ol", start?, c:[[Block]]}`,
  `{t:"dl", c:[{term:[Inline], desc:[Block]}]}`, `{t:"quote"|"doc", c:[Block]}` (`doc` = a docstring),
  `{t:"pre", s}`, `{t:"math", s}` (display), `{t:"lean", c:[Code]}`, `{t:"out", sev, s}`, `{t:"hr"}`.
- **Inline**: a string, `{t:"em"|"b"|"fn", c}`, `{t:"code", s}`, `{t:"math", s, d?}`, `{t:"a", href, c}` (https or
  `#anchor` only), `{t:"lean", c:[Code]}`.
- **Code**: a string, a token `{k, s, h?, def?}` (`k` ∈ `kw c v s n t l o doc cm op p m sorry ""`; `h` indexes
  `hovers`; `def` marks a definition site), a tactic `{t:"tac", g, p, o, l, c}` (`g` indexes `goals`; `p` is the
  proof it belongs to; `o` its step number in that proof, ordered by where its state applies, inner tactic first, so
  `rw [a, b]` steps through `a`, `b`, then the whole; `l` a short label: `""` for the start, `case S`, or the
  tactic text), a message span `{t:"msg", m:[{sev, c:[string | {t:"code", c} | {t:"goal", g:Goal}]}], c}`.
- **Goal**: `{name?, hyps:[{n:["x","y"], t:[Code]}], c:[Code]}`.

Sizes: the example presentation is 41 KB; a 73-line Mathlib module with 9 proofs is 132 KB.

## API (`shelflean.js`)

```js
import { renderShelfLean } from './lean/shelflean.js';   // CSS: lean/shelflean.css (@imports the vendored KaTeX CSS)
const view = renderShelfLean(bundle, container, {
  scale: 1, night: false, position: saved, scroller: el, topInset: () => px,   // as for renderShelfTex
  idPrefix: 'sll-', header: true /* title, byline, Lean/Verso versions */, math: true,
});
view.ready view.title view.headings view.warnings view.stats       // headings: [{id, level, number: '', title}]
view.getPosition() view.setPosition(p) view.setScale(s) view.setNight(on) view.scrollToId(id) view.destroy()
view.openStep(n) view.openHover(i) view.closeSheet() view.steps
```

`bundle` is the parsed JSON (or its text). Anything that is not a shelf-lean version 1 bundle throws `TypeError`;
anything inside it that is not on the allow-list is dropped and listed in `view.warnings` (kind `sanitized`).
Positions are `{block, offset, heading, fraction}`, as for TeX.

Taps: tokens with a hover and tactic spans are `role="button"`, line-end markers are `<button>`, the sheet is
`role="dialog"`: all match the app's `INTERACTIVE` selector, so they never toggle the reader bars, and a tap on
prose still does. Keyboard: arrows step through a proof, Escape closes the sheet.

Security: `sanitize.js` copies the bundle into a fresh object holding only known node types and fields, caps string
lengths, nesting depth (48) and node count, checks every table index, and keeps links only if they are
`https:` or in-document anchors. The renderer then builds DOM with `createElement`/`textContent` only; class names
come from fixed tables; attributes are limited to class, id, role, aria-label, type, href, rel, target, lang,
start, disabled and numeric `data-*`; styles go through the CSSOM. KaTeX runs with `trust: false`, through
`tex/katex-csp.js`.

## Files to precache (service worker)

`lean/shelflean.js lean/sanitize.js lean/shelflean.css`, plus what TeX already precaches for maths:
`tex/katex-csp.js vendor/katex/katex.mjs vendor/katex/katex.min.css` and the KaTeX fonts. Load the module and
stylesheet on first use, as `loadTex()` does.

## Tests

```bash
node test/lean/unit.mjs                 # sanitiser vs a hostile bundle; renderer over a fake DOM (allow-list checks)
node test/lean/browser.mjs              # Chrome, app CSP, 390x844: taps, stepping, INTERACTIVE, hostile bundle, KaTeX
node test/lean/shots.mjs [names…]       # screenshots light/night -> test/lean/out/ (bundles from fixtures or $SHELF_LEAN_BUNDLES)
python3 test/lean/test_bundle.py        # bundler units; SHELF_LEAN_INTEGRATION=1 also builds the example with Verso
node test/lean/serve.mjs                # demo: http://127.0.0.1:4813/test/lean/demo.html?b=when-is-it-rfl
```

## Limits

- SubVerso records no state for some tactic heads (for example `induction n with` itself): the walk goes from the
  start to `case O`, `case S`, and so on. Combinators (`<;>`) show the state after the whole combination.
- Proof states and hovers are pretty-printed on the Mac at Lean's default width; the phone wraps them with a hanging
  indent rather than re-flowing the terms.
- Verso documents use the template's Lean (v4.37.0) only; Mathlib code goes through the module route.
- Inline images in Verso documents become `[image: alt]`; other Verso extensions show their contents as plain blocks
  (listed in the build report as `unknown_nodes`).
