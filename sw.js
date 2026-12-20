/* Shelf service worker.
 *
 * Precaches the app shell, one cache per VERSION, so the installed app opens with no network. Documents (PDFs, TeX and
 * Lean bundles) are kept by store.js in Cache "shelf-pdfs-v1", and GitHub API calls are never touched here, so neither
 * documents nor the token enter this cache.
 *
 * One version at a time per page: every file a page loads comes from the cache of the version that page started with,
 * so an old app.js never meets a new module it lazily imports (tex/, lean/, the pdf.js worker) after a deploy. Pages
 * open when a new version activates stay pinned to the old cache, which is deleted once they are gone; pages started
 * afterwards get the new version. A deploy shows up on the next start of the app after the new worker installed.
 *
 * Install fetches each file on its own, with retries, so one weak moment does not fail everything. REQUIRED files must
 * all arrive (else this version does not install and the previous one keeps working); OPTIONAL ones may be missing
 * and are then fetched on first use. Every file the app imports or links must be listed: test/load-sw.test.mjs
 * checks. Bump VERSION on every deploy. */
const VERSION = 'shelf-app-v5';
const PREFIX = 'shelf-app-';
const PINS = 'shelf-sw-pins'; // { clientId: cacheName } for pages that started under an older version
const REQUIRED = [
  'index.html', 'styles.css', 'app.js', 'store.js', 'covers.js', 'manifest.webmanifest',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs',
];
const OPTIONAL = [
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
  // Shelf Lean (Verso-style explanations)
  'lean/shelflean.js', 'lean/sanitize.js', 'lean/shelflean.css',
];
const ASSETS = [...REQUIRED, ...OPTIONAL];
const SCOPE = new URL('./', self.location).pathname;
const url = (a) => new URL(a, self.location).href;
const ASSET_URLS = new Set(ASSETS.map(url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (name) => Number(name.slice(PREFIX.length).replace(/\D+/g, '')) || 0;

async function fetchAsset(a, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(new Request(a, { cache: 'reload' }));
      if (res.ok) return res;
      if (res.status === 404) return null; // not deployed (yet): no point retrying
    } catch { /* weak signal: retry */ }
    await sleep(600 * 2 ** i);
  }
  return null;
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    const missing = [];
    const queue = [...ASSETS];
    const worker = async () => {
      for (let a; (a = queue.shift());) {
        if (await cache.match(a)) continue; // a retried install keeps what arrived the first time
        const res = await fetchAsset(a);
        if (res) await cache.put(a, res); else missing.push(a);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    if (missing.some((a) => REQUIRED.includes(a))) {
      throw new Error('Shelf: not installed, missing ' + missing.join(', ')); // the previous version stays in charge
    }
    await pinOpenPages(); // before skipWaiting: the moment this version takes over, open pages must already be pinned
    await self.skipWaiting();
  })());
});

// ---- pins: which pages still run an older version

let pinsP = null;
function readPins() {
  pinsP ||= caches.open(PINS).then((c) => c.match('pins')).then((r) => (r ? r.json() : {})).catch(() => ({}));
  return pinsP;
}
async function writePins(pins) {
  pinsP = Promise.resolve(pins);
  try { await (await caches.open(PINS)).put('pins', new Response(JSON.stringify(pins), { headers: { 'Content-Type': 'application/json' } })); } catch { /* ignore */ }
}
// Forget pages that are gone; delete every older version no page uses any more.
async function tidy() {
  const pins = { ...(await readPins()) };
  const live = new Set((await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).map((c) => c.id));
  for (const id of Object.keys(pins)) if (!live.has(id)) delete pins[id];
  const used = new Set(Object.values(pins));
  for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== VERSION && !used.has(k)) await caches.delete(k);
  await writePins(pins);
}

// Pages open right now started under an older version: keep serving them from it.
async function pinOpenPages() {
  const pins = { ...(await readPins()) };
  const older = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== VERSION).sort((a, b) => num(b) - num(a));
  if (older.length) for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) pins[c.id] ||= older[0];
  await writePins(pins);
}

// Chrome hands fetches to a worker that is still activating (pages it took over with skipWaiting): they wait for this.
let activating = null;
self.addEventListener('activate', (e) => {
  activating = (async () => {
    await pinOpenPages();
    await tidy();
    await self.clients.claim();
  })().catch(() => {});
  e.waitUntil(activating);
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin || !u.pathname.startsWith(SCOPE)) return; // GitHub API goes straight to network
  if (u.pathname.includes('/store/') || u.pathname.includes('/__')) return; // local test store, test pages
  const nav = req.mode === 'navigate';
  if (nav) e.waitUntil(tidy());
  e.respondWith((async () => {
    if (activating) await activating;
    const pins = nav ? {} : await readPins();
    const name = (e.clientId && pins[e.clientId]) || VERSION;
    const cache = await caches.open(name);
    const key = nav ? url('index.html') : req;
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
    // not precached (an optional file that failed to install, pdf.js standard fonts, an un-listed file): network
    try {
      const res = await fetch(req);
      const clean = u.origin + u.pathname;
      if (res.ok && name === VERSION && (ASSET_URLS.has(clean) || u.pathname.includes('/vendor/'))) await cache.put(clean, res.clone());
      return res;
    } catch (err) {
      for (const k of await caches.keys()) { // offline and not in this version: any version is better than nothing
        if (!k.startsWith(PREFIX)) continue;
        const any = await (await caches.open(k)).match(key, { ignoreSearch: true });
        if (any) return any;
      }
      throw err;
    }
  })());
});
