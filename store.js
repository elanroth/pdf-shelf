// Shelf: where documents come from and where they are kept on the phone.
// No DOM in here except localStorage/caches/fetch/visibility; app.js owns the screen. Contract: DESIGN.md, "store.js".
//
// Loading, in short (why each piece exists is in test/load-store.test.mjs, which reproduces every failure):
// - A saved copy lives in Cache "shelf-pdfs-v1" under a key made from the file's sha256, so it is checked against its
//   own key before use; a damaged copy is deleted and fetched again. Each copy carries its doc id (X-Shelf-Id), so an
//   older version of a replaced doc can still be found, and is kept until the new version is saved.
// - Downloads retry on dropped connections (a stall timer, not a total timeout), check size and sha256, and on a
//   mismatch or 404 fetch a fresh list and follow the doc's new entry before giving up. Two callers share one download.
// - If the newest version cannot be fetched but an older one is saved, that one is returned with `.stale = true`.
// - "offline" only when navigator.onLine says so; a failed request while online is "network".

export const LS = {
  source: 'shelf.source', manifest: 'shelf.manifest', pos: 'shelf.pos', seen: 'shelf.seen',
  zoom: 'shelf.zoom', night: 'shelf.night', filter: 'shelf.filter', trim: 'shelf.trim', texScale: 'shelf.texScale',
};
const PDF_CACHE = 'shelf-pdfs-v1';
const SHA_IDS = 'shelf.shaIds'; // sha256 -> doc id, for copies saved by versions of the app that did not label them
export const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
// Never throws (a full or disabled localStorage must not break loading); returns whether it was written.
export const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

const DEFAULTS = {
  tries: 3,            // network attempts in a row without progress
  maxAttempts: 8,      // network attempts in all, progress or not
  backoffMs: [700, 2000, 5000],
  headMs: 20000,       // no response headers for this long: try again
  stallMs: 15000,      // no body bytes for this long: try again
  rateWaitMs: 12000,   // a foreground open waits out a rate limit this short instead of failing
  workers: 2,          // prefetchAll: downloads at a time (1 on a slow connection)
  pauseMs: 30000,      // prefetchAll: a network failure pauses the background queue this long (doubling)
};

const sleep = (ms, signal) => new Promise((res, rej) => {
  if (signal?.aborted) { rej(signal.reason || abortError()); return; }
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); res(); }, ms);
  const onAbort = () => { clearTimeout(t); rej(signal.reason || abortError()); };
  signal?.addEventListener('abort', onAbort, { once: true });
});
const abortError = (msg = 'aborted') => new DOMException(msg, 'AbortError');
const isAbort = (e) => e?.name === 'AbortError';
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

// ---------------------------------------------------------------- source

// kind: 'setup'|'offline'|'network'|'auth'|'rate'|'missing'|'stale'|'other'; extra: status, retryAt (ms), cause
export class SourceError extends Error {
  constructor(msg, kind, extra = {}) { super(msg); this.kind = kind; Object.assign(this, extra); }
}

export function getSource() { return load(LS.source, null); }

function encPath(p) { return p.split('/').map(encodeURIComponent).join('/'); }

let rateUntil = 0; // GitHub said to wait until then (ms epoch)

const offlineError = (cause) => new SourceError('The phone is offline.', 'offline', { cause });
const netError = (cause, status) => online()
  ? new SourceError('The connection to the shelf kept failing. Try again in a moment.', 'network', { cause, status })
  : offlineError(cause);
const rateText = (until) => {
  const min = Math.max(1, Math.ceil((until - Date.now()) / 60000));
  return `GitHub is limiting requests for now. Try again in ${min === 1 ? 'a minute' : `about ${min} minutes`}.`;
};
const rateError = () => new SourceError(rateText(rateUntil), 'rate', { retryAt: rateUntil });

// One request, no retries. Returns an ok Response (body unread) or throws a SourceError.
async function request(path, { signal } = {}) {
  const src = getSource();
  if (!src) throw new SourceError('Shelf is not connected yet. Open Settings to connect it.', 'setup');
  if (rateUntil > Date.now()) throw rateError();
  let res;
  try {
    if (src.kind === 'github') {
      const api = /^https?:\/\//.test(src.api || '') ? src.api.replace(/\/+$/, '') : 'https://api.github.com'; // api: tests only
      const url = `${api}/repos/${encodeURIComponent(src.owner)}/${encodeURIComponent(src.repo)}` +
        `/contents/${encPath(path)}?ref=${encodeURIComponent(src.branch || 'main')}`;
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${src.token}`, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' },
        // GitHub sends max-age=60: a re-sent file at the same path would come back old from the HTTP cache.
        // Documents are kept in our own cache anyway, so the HTTP cache is never wanted here.
        cache: 'no-store', referrerPolicy: 'no-referrer', signal,
      });
    } else {
      const base = new URL(src.base || './', location.href);
      res = await fetch(new URL(encPath(path), base), { cache: 'no-store', signal });
    }
  } catch (e) {
    if (signal?.aborted) throw signal.reason || abortError();
    throw netError(e); // TypeError: dropped connection, DNS, captive portal, CORS-less error page, iOS waking up
  }
  if (res.ok) return res;
  const status = res.status;
  if (status === 401) throw new SourceError('GitHub did not accept the token; it has probably expired. Make a new one and paste it in Settings.', 'auth', { status });
  if (status === 403 || status === 429) {
    const h = (k) => res.headers.get(k);
    let body = '';
    try { body = await res.text(); } catch { /* ignore */ }
    const after = Number(h('retry-after'));
    const reset = Number(h('x-ratelimit-reset'));
    if (h('x-ratelimit-remaining') === '0' || after > 0 || status === 429 || /rate limit/i.test(body)) {
      rateUntil = Math.max(rateUntil, after > 0 ? Date.now() + after * 1000
        : h('x-ratelimit-remaining') === '0' && reset > 0 ? reset * 1000 : Date.now() + 60000);
      throw rateError();
    }
    throw new SourceError('The token is not allowed to read the shelf repository. Check the token and repository in Settings.', 'auth', { status });
  }
  if (status === 404) throw new SourceError(path === 'manifest.json'
    ? 'The shelf was not found. Check owner, repository and branch in Settings, and that the token covers that repository.'
    : 'This document is no longer on the shelf. Refresh the list.', 'missing', { status });
  if (status >= 500 || status === 408) throw netError(null, status);
  throw new SourceError(`The shelf answered with an unexpected error (${status}). Try again later.`, 'other', { status });
}

// Fetch one file's bytes with a stall timer (reset by every chunk), so a slow but moving download is never cut off
// while a dead one is. Throws SourceError (network errors carry `.progress`, the bytes that did arrive).
async function fetchOnce(path, { signal, onProgress, expected, headMs, stallMs }) {
  const ctrl = new AbortController();
  const outer = () => ctrl.abort(signal.reason || abortError());
  if (signal) { if (signal.aborted) throw signal.reason || abortError(); signal.addEventListener('abort', outer, { once: true }); }
  // a flag, not abort(reason): Safari before 15.4 drops the reason
  let timer = null, stalled = false;
  const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; ctrl.abort(); }, ms); };
  let got = 0;
  try {
    arm(headMs);
    let res;
    try { res = await request(path, { signal: ctrl.signal }); } catch (e) {
      if (stalled && !signal?.aborted) throw netError(e, 'stall');
      if (signal?.aborted) throw signal.reason || abortError();
      throw e;
    }
    const total = expected || Number(res.headers.get('content-length')) || 0;
    arm(stallMs);
    try {
      if (!res.body || typeof res.body.getReader !== 'function') return await res.arrayBuffer();
      const reader = res.body.getReader();
      const chunks = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        arm(stallMs);
        chunks.push(value);
        got += value.byteLength;
        if (onProgress) try { onProgress(got, total); } catch { /* the caller's problem */ }
      }
      const out = new Uint8Array(got);
      let at = 0;
      for (const ch of chunks) { out.set(ch, at); at += ch.byteLength; }
      return out.buffer;
    } catch (e) {
      if (signal?.aborted) throw signal.reason || abortError();
      const err = netError(e, stalled ? 'stall' : 'body');
      err.progress = got;
      throw err;
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', outer);
  }
}

// Retries network failures with backoff; the run of failures resets while bytes are flowing.
async function fetchBytes(path, o) {
  let run = 0, all = 0;
  for (;;) {
    try { return await fetchOnce(path, o); } catch (e) {
      if (isAbort(e) || o.signal?.aborted) throw e;
      if (e instanceof SourceError && e.kind === 'rate' && !o.background && e.retryAt - Date.now() <= o.rateWaitMs && all < o.maxAttempts) {
        all++;
        await sleep(Math.max(0, e.retryAt - Date.now()) + 50, o.signal);
        continue;
      }
      if (!(e instanceof SourceError) || e.kind !== 'network') throw e;
      all++;
      run = (e.progress || 0) >= 65536 ? 1 : run + 1;
      if (run >= o.tries || all >= o.maxAttempts) throw e;
      await sleep(o.backoffMs[Math.min(run, o.backoffMs.length) - 1], o.signal);
      if (!online()) throw offlineError(e);
    }
  }
}

// ---------------------------------------------------------------- manifest

const DEFAULT_SECTIONS = [{ id: 'acm', title: 'ACM' }, { id: 'lean', title: 'Lean' }, { id: 'others', title: 'Others' }];

export function cachedManifest() { return load(LS.manifest, null); }

export async function fetchManifest(opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const old = cachedManifest();
  const buf = await fetchBytes('manifest.json', o);
  let m;
  try { m = JSON.parse(new TextDecoder().decode(buf)); } catch {
    throw new SourceError('The list came back garbled. If this Wi-Fi has a sign-in page, sign in first, then refresh.', 'network');
  }
  if (!m || typeof m !== 'object' || !Array.isArray(m.docs)) throw new SourceError('The list on the shelf is not in the expected format.', 'other');
  // Before the old list is replaced: remember which doc each saved copy belongs to (copies from older app versions
  // are labelled only by sha256, and the old list is the only place a replaced doc's old sha256 is written down).
  rememberIds(old?.docs);
  rememberIds(m.docs);
  save(LS.manifest, m);
  return m;
}

const byRecency = (a, b) => b.date.localeCompare(a.date) || b.added.localeCompare(a.added);

export function normalizeManifest(m) {
  const sections = Array.isArray(m?.sections) && m.sections.length
    ? m.sections.filter((s) => s && s.id).map((s) => ({ id: String(s.id), title: String(s.title || s.id) })) : DEFAULT_SECTIONS;
  const ids = new Set(sections.map((s) => s.id));
  const sectionOf = (d) => {
    const s = d.section ? String(d.section) : String(d.project || '').toLowerCase();
    return ids.has(s) ? s : sections.some((x) => x.id === 'others') ? 'others' : sections[sections.length - 1].id;
  };
  const list = Array.isArray(m?.docs) ? m.docs : [];
  const docs = list.filter((d) => d && d.id && d.path).map((d) => ({
    id: String(d.id), path: String(d.path), title: String(d.title || d.path.split('/').pop()),
    date: String(d.date || d.added || '').slice(0, 10), added: String(d.added || d.date || ''),
    project: String(d.project || ''), tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
    pages: Number(d.pages) || null, size: Number(d.size) || null, sha256: String(d.sha256 || d.id),
    note: d.note ? String(d.note) : '', kind: d.kind === 'tex' || d.kind === 'lean' ? d.kind : 'pdf',
    section: sectionOf(d), summary: d.summary ? String(d.summary) : '', group: d.group ? String(d.group) : '',
    part: d.part ? String(d.part) : '', archived: d.archived === true, random: d.random !== false, listed: d.listed !== false,
    cover: d.cover && typeof d.cover === 'object' ? d.cover : null,
  })).sort(byRecency);
  const groups = (Array.isArray(m?.groups) ? m.groups : []).filter((g) => g && g.id).map((g) => ({
    id: String(g.id), title: String(g.title || g.id), summary: g.summary ? String(g.summary) : '',
    cover: g.cover && typeof g.cover === 'object' ? g.cover : null,
  }));
  return { sections, groups, docs };
}

// ---------------------------------------------------------------- documents kept on the phone

const HEX64 = /^[0-9a-f]{64}$/;
// A doc as store.js needs it, from a raw manifest entry or a normalized one.
const entryOf = (d) => ({
  id: String(d.id), path: String(d.path), size: Number(d.size) || null, sha256: String(d.sha256 || d.id),
  kind: d.kind === 'tex' || d.kind === 'lean' ? d.kind : 'pdf', archived: d.archived === true,
  date: String(d.date || d.added || '').slice(0, 10), added: String(d.added || d.date || ''),
});
const BASE = new URL('./', import.meta.url);
const cacheKey = (e) => new URL(e.kind === 'pdf' ? `__pdf/${e.sha256}.pdf` : `__${e.kind}/${e.sha256}.shelf.json`, BASE).href;
const KEY_RE = /\/__(pdf|tex|lean)\/([^/]+?)\.(?:pdf|shelf\.json)$/;

let shaIds = null;
let indexP = null; // see readIndex
const dropIndex = () => { indexP = null; };
function rememberIds(docs) {
  if (!Array.isArray(docs)) return;
  shaIds ||= load(SHA_IDS, {}) || {};
  let changed = false;
  for (const d of docs) {
    if (!d || !d.id) continue;
    const sha = String(d.sha256 || d.id);
    if (shaIds[sha] !== String(d.id)) { delete shaIds[sha]; shaIds[sha] = String(d.id); changed = true; }
  }
  const keys = Object.keys(shaIds);
  if (keys.length > 2000) { for (const k of keys.slice(0, keys.length - 2000)) delete shaIds[k]; changed = true; }
  if (changed) { save(SHA_IDS, shaIds); dropIndex(); }
}
rememberIds(cachedManifest()?.docs);

async function openCache() {
  if (typeof caches === 'undefined') return null;
  try { return await caches.open(PDF_CACHE); } catch { return null; } // private mode etc.
}

// What is saved: [{ req, sha, kind, id, verified, at }]. Labels come from the copy's headers, else from SHA_IDS.
function readIndex(c) {
  indexP ||= (async () => {
    const out = [];
    shaIds ||= load(SHA_IDS, {}) || {};
    for (const req of await c.keys()) {
      const m = req.url.match(KEY_RE);
      if (!m) continue;
      let res = null;
      try { res = await c.match(req); } catch { /* gone meanwhile */ }
      if (!res) continue;
      const id = res.headers.get('X-Shelf-Id') || shaIds[m[2]] || null;
      out.push({ req, kind: m[1], sha: m[2], id, verified: res.headers.get('X-Shelf-Verified') === '1',
        at: res.headers.get('X-Shelf-Saved') || '' });
    }
    return out;
  })().catch((e) => { indexP = null; throw e; });
  return indexP;
}

async function sha256Hex(buf) {
  try {
    if (!globalThis.crypto?.subtle) return null; // not a secure context: size checks only
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}
// null if the bytes are right for the entry, else 'size' or 'sha'
async function mismatch(buf, e) {
  if (e.size && buf.byteLength !== e.size) return 'size';
  if (HEX64.test(e.sha256)) { const h = await sha256Hex(buf); if (h && h !== e.sha256) return 'sha'; }
  return null;
}

let lastSaveError = null;
async function putCopy(c, e, buf, verified = HEX64.test(e.sha256) && !!globalThis.crypto?.subtle) {
  const headers = {
    'Content-Type': e.kind === 'pdf' ? 'application/pdf' : 'application/json',
    'X-Shelf-Id': e.id, 'X-Shelf-Verified': verified ? '1' : '0', 'X-Shelf-Saved': new Date().toISOString(),
  };
  try {
    await c.put(cacheKey(e), new Response(new Uint8Array(buf.slice(0)), { headers }));
    lastSaveError = null;
  } catch (err) {
    lastSaveError = err; // usually QuotaExceededError
    return false;
  } finally { dropIndex(); }
  // the new version is in: now older versions of the same doc can go
  try {
    for (const x of await readIndex(c)) if (x.id === e.id && x.sha !== e.sha256) await c.delete(x.req);
  } catch { /* next prune */ }
  dropIndex();
  return true;
}

// Copies saved by older versions of the app carry no labels (and may sit under another base URL): once checked,
// store them again under the canonical key with their doc id, so they no longer depend on SHA_IDS.
async function relabel(c, x, id, buf) {
  const e = { id, kind: x.kind, sha256: x.sha };
  try {
    await c.put(cacheKey(e), new Response(new Uint8Array(buf.slice(0)), { headers: {
      'Content-Type': x.kind === 'pdf' ? 'application/pdf' : 'application/json',
      'X-Shelf-Id': id, 'X-Shelf-Verified': HEX64.test(x.sha) ? '1' : '0', 'X-Shelf-Saved': x.at || new Date(0).toISOString() } }));
    if (x.req.url !== cacheKey(e)) await c.delete(x.req);
  } catch { /* stays as it was */ }
  dropIndex();
}

// A saved copy of exactly this version, checked; a damaged copy is deleted. -> ArrayBuffer or null
async function readSaved(c, e) {
  if (!c) return null;
  let x;
  try { x = (await readIndex(c)).find((i) => i.sha === e.sha256 && i.kind === e.kind); } catch { return null; }
  if (!x) return null;
  return readChecked(c, x, e);
}
async function readChecked(c, x, e) {
  let buf;
  try { const res = await c.match(x.req); buf = res && await res.arrayBuffer(); } catch { buf = null; }
  // A copy is checked against its own key (the sha256 of its bytes), so older versions can be checked too.
  // A copy labelled verified was checked when it was saved: its size is enough then (no hashing on every open).
  const want = { size: e && e.sha256 === x.sha ? e.size : null, sha256: x.verified ? '' : x.sha };
  if (buf && !(await mismatch(buf, want))) {
    const id = x.id || (e && e.sha256 === x.sha ? e.id : null);
    if (!x.verified && id) await relabel(c, x, id, buf);
    return buf;
  }
  try { await c.delete(x.req); } catch { /* ignore */ }
  dropIndex();
  return null;
}
// The newest saved copy of an older version of this doc. -> ArrayBuffer or null
async function readOlder(c, e) {
  if (!c) return null;
  let olds;
  try { olds = (await readIndex(c)).filter((x) => x.id === e.id && x.sha !== e.sha256).sort((a, b) => b.at.localeCompare(a.at)); } catch { return null; }
  for (const x of olds) { const buf = await readChecked(c, x, null); if (buf) return buf; }
  return null;
}

// ---- shared downloads and the foreground/background split

const inflight = new Map(); // id@sha -> { promise, listeners:Set, ctrl, background }
let foreground = 0;
const fgWaiters = new Set();
const wakeAll = () => { for (const w of [...fgWaiters]) w(); };

// Download (healing on mismatch/404), check and save one version. -> { buf, saved, doc? }
async function download(c, entry, job, o) {
  let cur = entry, healed = false, triesAfterHeal = 0;
  for (;;) {
    let buf = null, problem;
    try {
      buf = await fetchBytes(cur.path, { ...o, expected: cur.size, signal: job.ctrl.signal, onProgress: job.progress, background: job.background });
      problem = await mismatch(buf, cur);
    } catch (e) {
      if (!(e instanceof SourceError) || e.kind !== 'missing') throw e;
      problem = 'missing';
    }
    if (!problem) {
      const saved = c ? await putCopy(c, cur, buf) : false;
      return { buf, saved, doc: cur === entry ? undefined : cur._doc };
    }
    if (healed && ++triesAfterHeal >= 2) {
      if (problem === 'missing') throw new SourceError('This document is no longer on the shelf. Refresh the list.', 'missing', { status: 404 });
      throw new SourceError('The file on the shelf does not match its entry in the list. Send it again from the Mac.', 'stale', { problem });
    }
    if (!healed) {
      // The list on the phone may be older than the shelf (a re-sent or renamed file): look the doc up again.
      healed = true;
      const fresh = normalizeManifest(await fetchManifest(o)).docs.find((d) => d.id === entry.id);
      if (!fresh) throw new SourceError('This document is no longer on the shelf. Refresh the list.', 'missing');
      const next = entryOf(fresh);
      if (next.sha256 !== cur.sha256 || next.path !== cur.path) {
        const have = await readSaved(c, next);
        if (have) return { buf: have, saved: true, doc: fresh };
        cur = { ...next, _doc: fresh };
      }
    }
    if (job.ctrl.signal.aborted) throw job.ctrl.signal.reason || abortError();
  }
}

async function obtain(doc, onProgress, o) {
  const entry = entryOf(doc);
  rememberIds([entry]);
  const c = await openCache();
  const have = await readSaved(c, entry);
  if (have) return { buf: have, saved: true, own: true };
  const key = entry.id + '@' + entry.sha256;
  let job = inflight.get(key);
  if (!o.background) {
    for (const [k, j] of inflight) if (k !== key && j.background) j.ctrl.abort(abortError('yield')); // a foreground open first
    if (job) job.background = false;
  }
  if (!job) {
    if (!online()) {
      const old = !o.noStale && await readOlder(c, entry);
      if (old) return { buf: old, stale: true, saved: true, own: true, reason: offlineError() };
      throw offlineError();
    }
    job = { listeners: new Set(), ctrl: new AbortController(), background: !!o.background };
    job.progress = (got, total) => { for (const l of job.listeners) try { l(got, total); } catch { /* ignore */ } };
    job.promise = download(c, entry, job, o).finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  if (onProgress) job.listeners.add(onProgress);
  try {
    return await job.promise;
  } catch (e) {
    if (isAbort(e) || o.noStale) throw e;
    const old = await readOlder(c, entry);
    if (old) return { buf: old, stale: true, saved: true, own: true, reason: e };
    throw e;
  } finally { if (onProgress) job.listeners.delete(onProgress); }
}

// -> Uint8Array (the caller's own copy: pdf.js may transfer it to its worker). Extra properties:
//    .stale = true   an older saved version, because the newest could not be fetched (.staleReason: the error)
//    .doc            the doc's newer manifest entry, when the list on the phone was out of date
//    .saved          false if the phone refused to keep it (storage full)
// opts: optional overrides of DEFAULTS (tests), background (internal).
export async function getDocBytes(doc, onProgress, opts = {}) {
  const o = { ...DEFAULTS, ...opts, background: false };
  foreground++;
  try {
    const r = await obtain(doc, onProgress, o);
    const out = new Uint8Array(r.own ? r.buf : r.buf.slice(0)); // a shared download: each caller its own copy
    out.stale = !!r.stale;
    if (r.stale) out.staleReason = r.reason;
    if (r.doc) out.doc = r.doc;
    out.saved = r.saved !== false;
    return out;
  } finally { foreground--; wakeAll(); }
}

// Ids of docs that open without the network: `current` -> only those whose newest version is saved.
export async function cachedIdSet(docs, { current = false } = {}) {
  const out = new Set();
  const c = await openCache();
  if (!c || !Array.isArray(docs)) return out;
  rememberIds(docs);
  try {
    const idx = await readIndex(c);
    const shas = new Set(idx.map((x) => x.sha));
    const ids = new Set(idx.map((x) => x.id));
    for (const d of docs) {
      const e = entryOf(d);
      if (shas.has(e.sha256) || (!current && ids.has(e.id))) out.add(e.id);
    }
  } catch { /* ignore */ }
  return out;
}

// Drop copies of docs that are off the list, and old versions whose replacement is saved. Never touches an old
// version before its replacement is in. An empty or missing list deletes nothing.
export async function pruneCache(docs) {
  if (!Array.isArray(docs) || !docs.length) return;
  const c = await openCache();
  if (!c) return;
  rememberIds(docs);
  try {
    const want = new Map(docs.filter((d) => d && d.id).map((d) => { const e = entryOf(d); return [e.id, e.sha256]; }));
    const idx = await readIndex(c);
    const shas = new Set(idx.map((x) => x.sha));
    for (const x of idx) {
      const cur = x.id && want.get(x.id);
      if (!cur || (cur !== x.sha && shas.has(cur))) await c.delete(x.req);
    }
  } catch { /* ignore */ } finally { dropIndex(); }
}

// ---- background saving

let persisted = null;
async function askPersist() {
  if (persisted !== null) return persisted;
  try {
    const s = navigator.storage;
    persisted = !!(s?.persisted && await s.persisted()) || !!(s?.persist && await s.persist());
  } catch { persisted = false; }
  return persisted;
}

let current = null;
// Save every doc on the phone in the background, newest first, archived ones last. Pauses while the app is hidden,
// offline, on Save-Data, rate limited, or while a document is being opened; resumes by itself. A new call replaces
// the previous one. onChange({ saved, total, active, paused, done, persisted, error }).
export function prefetchAll(docs, onChange, opts = {}) {
  current?.stop();
  const o = { ...DEFAULTS, ...opts };
  let stopped = false, pauseUntil = 0, failures = 0;
  const wakers = new Set();
  const wake = () => { for (const w of [...wakers]) w(); };
  const idle = (ms) => new Promise((r) => { const done = () => { clearTimeout(t); wakers.delete(done); fgWaiters.delete(done); r(); }; const t = setTimeout(done, ms); wakers.add(done); fgWaiters.add(done); });
  const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
  const events = [[typeof document !== 'undefined' ? document : null, 'visibilitychange'], [typeof window !== 'undefined' ? window : null, 'online'], [conn, 'change']];
  for (const [t, ev] of events) t?.addEventListener?.(ev, wake);

  const list = (Array.isArray(docs) ? docs : []).filter((d) => d && d.id && d.path).map(entryOf);
  const order = (a, b) => (a.archived - b.archived) || byRecency(a, b);
  list.sort(order);
  rememberIds(list);
  const total = list.length;
  const saved = new Set();
  const active = new Set();
  let paused = null, last = '', error = null, done = false;
  const report = () => {
    const st = { saved: saved.size, total, active: [...active], paused, done, persisted, error };
    const k = JSON.stringify(st);
    if (k !== last) { last = k; try { onChange?.(st); } catch { /* ignore */ } }
  };
  const pauseReason = () => {
    if (typeof document !== 'undefined' && document.hidden) return 'hidden';
    if (!online()) return 'offline';
    if (conn?.saveData) return 'saveData';
    if (rateUntil > Date.now()) return 'rate';
    if (foreground > 0) return 'busy';
    if (pauseUntil > Date.now()) return 'retry';
    return null;
  };
  async function gate() {
    for (;;) {
      if (stopped) return false;
      paused = pauseReason();
      report();
      if (!paused) return true;
      const wait = paused === 'rate' ? rateUntil - Date.now() : paused === 'retry' ? pauseUntil - Date.now() : 30000;
      await idle(Math.max(200, wait));
    }
  }

  (async () => {
    await askPersist();
    const c = await openCache();
    if (!c) { error = 'unsupported'; done = true; report(); return; }
    // what is already here (copies left by older app versions are checked once and labelled)
    const queue = [];
    for (const e of list) {
      if (stopped) return;
      let x = null;
      try { x = (await readIndex(c)).find((i) => i.sha === e.sha256 && i.kind === e.kind); } catch { /* ignore */ }
      if (x && !x.verified) { if (!(await gate())) return; if (await readSaved(c, e)) { saved.add(e.id); continue; } }
      else if (x) { saved.add(e.id); continue; }
      queue.push(e);
    }
    report();
    const effective = conn?.effectiveType;
    const n = /(^|-)2g|3g/.test(effective || '') ? 1 : Math.max(1, o.workers);
    const tries = new Map();
    async function worker() {
      while (await gate()) {
        const e = queue.shift();
        if (!e) return;
        active.add(e.id); report();
        try {
          const job = { ...o, background: true, noStale: true };
          const r = await obtain(e, null, job);
          if (r.saved === false) { error = 'full'; stopped = true; } else saved.add(e.id);
          failures = 0;
        } catch (err) {
          if (isAbort(err)) queue.unshift(e); // yielded to a foreground open: again later
          else if (err.kind === 'rate' || err.kind === 'offline') queue.unshift(e);
          else if (err.kind === 'network') {
            const t = (tries.get(e.id) || 0) + 1;
            tries.set(e.id, t);
            if (t < 3) queue.push(e);
            pauseUntil = Date.now() + o.pauseMs * 2 ** Math.min(failures++, 5);
          } else if (err.kind === 'auth' || err.kind === 'setup') { error = err.kind; stopped = true; }
          // missing / stale / other: skip this one
        } finally { active.delete(e.id); report(); }
      }
    }
    await Promise.all(Array.from({ length: n }, worker));
    done = !stopped || !!error;
    paused = null;
    report();
  })().catch(() => { /* never surfaces */ }).finally(() => {
    for (const [t, ev] of events) t?.removeEventListener?.(ev, wake);
    if (current === handle) current = null;
  });

  const handle = {
    stop() {
      stopped = true;
      for (const [, j] of inflight) if (j.background) j.ctrl.abort(abortError('stopped'));
      wake();
    },
  };
  current = handle;
  return handle;
}

export async function clearDevice() {
  current?.stop();
  for (const [, j] of inflight) j.ctrl.abort(abortError('cleared'));
  for (const k of [...Object.values(LS), SHA_IDS]) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
  shaIds = {};
  dropIndex();
  if (typeof caches !== 'undefined') await caches.delete(PDF_CACHE);
}

// The one place that words loading errors for the reader: short, true, and says what to do.
export function errorText(err, doc) {
  if (err instanceof SourceError || (err && typeof err.kind === 'string' && err.message)) {
    if (err.kind === 'offline') return doc ? 'The phone is offline, and this document is not saved on it yet. It will open once you are back online.'
      : 'The phone is offline. Saved documents still open.';
    if (err.kind === 'rate' && err.retryAt) return rateText(err.retryAt);
    return err.message;
  }
  if (err?.name === 'QuotaExceededError') return 'The phone has no room left to keep this document.';
  if (isAbort(err)) return 'Opening was cancelled.';
  return doc?.kind === 'tex' || doc?.kind === 'lean' ? 'This document could not be shown.' : 'This document could not be opened.';
}
