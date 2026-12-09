/* Shelf service worker.
 * Precaches the app shell so the installed app opens with no network. Documents (PDFs and TeX bundles) are cached by
 * the page itself (Cache "shelf-pdfs-v1"), and GitHub API calls are never touched here, so the token never enters
 * this cache. The TeX reader (tex/ + vendor/katex/) is precached too, so a TeX document opens offline even if it is
 * the first one opened; the page itself loads it only on demand. Bump VERSION on every deploy. */
const VERSION = 'shelf-app-v3';
const PREFIX = 'shelf-app-';
const ASSETS = [
  './', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs',
  'icons/icon.svg', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png',
  // Shelf TeX: shelftex.js and everything it imports, its stylesheet (which @imports katex.min.css) and KaTeX's fonts
  'tex/shelftex.js', 'tex/parser.js', 'tex/lexer.js', 'tex/number.js', 'tex/render.js', 'tex/katex-shims.js',
  'tex/colors.js', 'tex/mathfix.js', 'tex/katex-csp.js', 'tex/shelftex.css',
  'vendor/katex/katex.mjs', 'vendor/katex/katex.min.css',
  'vendor/katex/fonts/KaTeX_AMS-Regular.woff2', 'vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff2', 'vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff2',
  'vendor/katex/fonts/KaTeX_Fraktur-Bold.woff2', 'vendor/katex/fonts/KaTeX_Fraktur-Regular.woff2', 'vendor/katex/fonts/KaTeX_Main-Bold.woff2',
  'vendor/katex/fonts/KaTeX_Main-BoldItalic.woff2', 'vendor/katex/fonts/KaTeX_Main-Italic.woff2', 'vendor/katex/fonts/KaTeX_Main-Regular.woff2',
  'vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2', 'vendor/katex/fonts/KaTeX_Math-Italic.woff2', 'vendor/katex/fonts/KaTeX_SansSerif-Bold.woff2',
  'vendor/katex/fonts/KaTeX_SansSerif-Italic.woff2', 'vendor/katex/fonts/KaTeX_SansSerif-Regular.woff2', 'vendor/katex/fonts/KaTeX_Script-Regular.woff2',
  'vendor/katex/fonts/KaTeX_Size1-Regular.woff2', 'vendor/katex/fonts/KaTeX_Size2-Regular.woff2', 'vendor/katex/fonts/KaTeX_Size3-Regular.woff2',
  'vendor/katex/fonts/KaTeX_Size4-Regular.woff2', 'vendor/katex/fonts/KaTeX_Typewriter-Regular.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(ASSETS.map((a) => new Request(a, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith(PREFIX) && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // GitHub API goes straight to network
  if (!url.pathname.startsWith(new URL('./', self.location).pathname)) return;
  // Local-test store folder and manifest: always network.
  if (url.pathname.includes('/store/')) return;
  // Network first with a short timeout (so a deploy shows up at once and a weak subway signal doesn't hang),
  // falling back to the cached copy. Vendored code (pdf.js, KaTeX and its fonts) never changes within a version, so it
  // is cache-first.
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const isVendor = url.pathname.includes('/vendor/');
    const hit = await cache.match(req, { ignoreSearch: true }) ||
      (req.mode === 'navigate' ? await cache.match('index.html') : undefined);
    if (hit && isVendor) return hit;
    try {
      const res = await Promise.race([
        fetch(req),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), hit ? 3000 : 30000)),
      ]);
      if (res.ok && (isVendor || ASSETS.some((a) => url.pathname.endsWith('/' + a.replace('./', ''))))) {
        cache.put(req.mode === 'navigate' ? 'index.html' : req, res.clone());
      }
      return res;
    } catch (err) {
      if (hit) return hit;
      throw err;
    }
  })());
});
