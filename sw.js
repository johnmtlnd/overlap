/* ============================================================
   SERVICE WORKER. One job: make the shell load instantly and
   survive a bad connection. Data is never cached; stale data is
   worse than no data.

   Bump SHELL_V whenever you change a file in SHELL, or phones
   will happily serve the old one forever.
   ============================================================ */

const SHELL_V = "shell-v3";
const SHELL = [
  "./",
  "./index.html",
  "./app.css",
  "./sky.css",
  "./theme-glass.css",
  "./app.js",
  "./api.js",
  "./geometry.js",
  "./sky.js",
  "./sky-view.js",
  "./config.js",
  "./manifest.webmanifest",
  "./icons/icon.svg",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL_V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_V).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  // Never touch Supabase or anything else cross-origin.
  if (new URL(req.url).origin !== self.location.origin) return;

  // Shell: cache first, refresh in the background.
  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res.ok) caches.open(SHELL_V).then((c) => c.put(req, res.clone()));
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
