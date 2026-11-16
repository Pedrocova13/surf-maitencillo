// Guarda la app para abrirla sin conexión. El pronóstico siempre se pide a la red primero.
const CACHE = "abanico-v104";
const SHELL = ["./", "index.html", "manifest.json", "icon-180.png", "icon-192.png", "icon-512.png"];
// además de la app: las fuentes y la librería 3D (three.js)
const EXTRA = ["fonts.googleapis.com", "fonts.gstatic.com", "cdnjs.cloudflare.com"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// tocaste una alerta: abre la app (o la trae al frente) en la hora de la alerta
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const hash = (e.notification.data && e.notification.data.hash) || "#inicio";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    const c = list.find(w => w.url.startsWith(self.registration.scope));
    if (c) { c.postMessage({ go: hash }); return c.focus(); }
    return self.clients.openWindow("./" + hash);
  }));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const same = url.origin === location.origin, extra = EXTRA.includes(url.hostname);
  // el pronóstico y el contador de visitas van directo a la red, sin pasar por aquí;
  // los videos de fondo también (se piden por partes y el navegador los guarda solo)
  if (!same && !extra) return;
  if (url.pathname.endsWith(".mp4")) return;
  if (url.pathname.includes("/wx/")) return; // el clima real siempre fresco, sin guardar copias
  if (url.pathname.startsWith("/api/")) return; // lo compartido entre teléfonos: siempre del servidor
  if (extra) {
    // fuentes y three.js casi nunca cambian: se usa la copia guardada y se actualiza por detrás.
    // Así cargan al tiro y no fallan si la señal está mala.
    e.respondWith(caches.open(CACHE).then(async c => {
      const hit = await c.match(req);
      const net = fetch(req).then(res => {
        if (res.ok || res.type === "opaque") c.put(req, res.clone());
        return res;
      }).catch(() => hit || Response.error());
      return hit || net;
    }));
    return;
  }
  // la app misma: primero la red (para tener siempre la última versión) y si no hay señal, la copia guardada.
  // Con señal mala (la playa) no se espera más de 4 s: se abre la copia guardada y la red la actualiza por detrás.
  const saved = () => caches.match(req, { ignoreSearch: req.mode === "navigate" });
  const net = fetch(req).then(res => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy));
    }
    return res;
  });
  const slow = new Promise(ok => setTimeout(ok, 4000)).then(saved).then(r => r || net);
  e.respondWith(Promise.race([net.catch(() => saved().then(r => r || Response.error())), slow]));
});
