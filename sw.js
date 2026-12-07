// Offline appka (PPL(A) + 1K). Rozsah /app/. Verziu doplní server (9ab7f9316f = odtlačok súborov).
// Stratégia: obrázky a písma z cache (nemenia sa), stránky a dáta: hneď z cache a na pozadí aktualizovať
// (keď je internet). Bez internetu alebo pri mŕtvej adrese ide všetko z cache.
const VERSION = "9ab7f9316f";
const SHELL = "app-shell";   // stránky, dáta, ikony (aktualizujú sa na pozadí)
const MEDIA = "app-media";   // obrázky otázok + písma (nemenné)
const CORE = ["./", "./ppl/", "./1k/", "./stv.js", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png",
              "./ppl/data/questions.json", "./1k/data/1K_otazky.json"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(CORE.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== SHELL && k !== MEDIA).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const isMedia = url => /\/img\//.test(url.pathname) || /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);

async function cacheFirst(req) {
  const hit = await caches.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") (await caches.open(MEDIA)).put(req, res.clone());
  return res;
}

async function staleWhileRevalidate(e, req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req, { ignoreSearch: true });
  const net = fetch(req).then(res => {
    if (res.ok) cache.put(new URL(req.url).pathname, res.clone());
    return res;
  });
  if (hit) {
    e.waitUntil(net.catch(() => {}));
    return hit;
  }
  try { return await net; }
  catch (err) {
    if (req.mode === "navigate") return (await cache.match("./")) || Response.error();
    throw err;
  }
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const scope = new URL(self.registration.scope);
  if (isMedia(url)) return e.respondWith(cacheFirst(req));
  if (url.origin === scope.origin && url.pathname.startsWith(scope.pathname) && !url.pathname.endsWith("/sw.js"))
    e.respondWith(staleWhileRevalidate(e, req));
});

self.addEventListener("message", e => {
  if (e.data === "version") e.source && e.source.postMessage({ version: VERSION });
});
