// KaTeX under a strict CSP (style-src 'self', no 'unsafe-inline').
// katex.render() builds DOM and sets almost all styles through the CSSOM (Object.assign(node.style, ...)), which CSP
// allows. The one exception in KaTeX 0.19 is the SVG for \vec and \oiint/\oiiint, which it styles with
// setAttribute('style', ...): CSP blocks that (the arrow collapses to 0 px). While KaTeX renders, route
// setAttribute('style', v) to the CSSOM (style.cssText = v), which CSP permits. Nothing else is touched.
export function renderKatexCsp(katex, src, el, options) {
  const proto = Element.prototype;
  const orig = proto.setAttribute;
  proto.setAttribute = function (name, value) {
    if (name === 'style') { this.style.cssText = value; return undefined; }
    return orig.call(this, name, value);
  };
  try { katex.render(src, el, options); } finally { proto.setAttribute = orig; }
}
