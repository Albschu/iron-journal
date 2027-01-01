// Service Worker – cached die App-Shell, damit Iron Journal offline läuft.
// WICHTIG: Bei jeder Änderung an app.js/model.js/styles.css/index.html die
// Version hochzählen, sonst liefert die installierte PWA die alten Dateien
// (Assets sind cache-first).
const CACHE = "ironjournal-v26";
const ASSETS = [
  "./", "./index.html", "./styles.css", "./app.js", "./model.js", "./sync.js",
  "./manifest.webmanifest",
  "./icons/icon-180.png", "./icons/icon-192.png", "./icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  // cache: "reload" umgeht den HTTP-Cache (GitHub Pages: 10 min). Sonst können
  // alte Dateien dauerhaft im Cache der neuen Version landen.
  const fresh = ASSETS.map((url) => new Request(url, { cache: "reload" }));
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  // Fremde Hosts (GitHub-API für den Gist-Sync) nie aus dem Cache bedienen.
  if (new URL(e.request.url).origin !== self.location.origin) return;
  // Navigationen: network-first, damit Updates sofort ankommen; offline aus dem Cache.
  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request).then((resp) => {
        const copy = resp.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return resp;
      }).catch(() => caches.match(e.request).then((hit) => hit || caches.match("./index.html")))
    );
    return;
  }
  // Statische Assets: cache-first.
  e.respondWith(
    caches.match(e.request).then((hit) =>
      hit ||
      fetch(e.request).then((resp) => {
        const copy = resp.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return resp;
      }).catch(() => caches.match("./index.html"))
    )
  );
});
