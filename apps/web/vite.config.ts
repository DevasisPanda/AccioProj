import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = fileURLToPath(new URL(".", import.meta.url));
export default defineConfig({
  root,
  plugins: [
    react(), tailwindcss(),
    {
      name: "krikbuzz-service-worker",
      apply: "build",
      generateBundle(_config, bundle) {
        const files = Object.keys(bundle).filter((name) => /\.(js|css)$/.test(name));
        const version = files.join("-");
        const shell = ["/", "/theme-init.js", "/manifest.json", "/icons/icon-192.png", "/icons/icon-512.png", ...files.map((file) => "/" + file)];
        this.emitFile({ type: "asset", fileName: "sw.js", source: `
const cacheName = "krikbuzz-shell-" + ${JSON.stringify(version)};
const shell = ${JSON.stringify(shell)};
self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("krikbuzz-shell-") && k !== cacheName).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname === "/ws") return;
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(() => caches.match("/")));
  } else if (shell.includes(url.pathname)) {
    event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request)));
  }
});
self.addEventListener("push", event => {
  if (!event.data) return;
  let data;
  try { data = event.data.json(); } catch { return; }
  if (typeof data.matchId !== "string" || !Number.isSafeInteger(data.seq)) return;
  const tag = "wicket/" + data.matchId + "/" + data.seq;
  event.waitUntil(self.registration.getNotifications({ tag }).then(existing => {
    if (existing.length) return;
    return self.registration.showNotification("Wicket! · Krikbuzz Live", {
      body: typeof data.body === "string" ? data.body : "A wicket has fallen in the live match.",
      tag, renotify: false, icon: "/icons/icon-192.png", data: { matchId: data.matchId }
    });
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL("/", self.location.origin);
  target.searchParams.set("match", event.notification.data.matchId);
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(windows => {
    const page = windows.find(w => new URL(w.url).origin === self.location.origin);
    if (page) return page.navigate(target.href).then(w => w && w.focus());
    return self.clients.openWindow(target.href);
  }));
});
` });
      },
    },
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:3000",
      "/ws": { target: "ws://127.0.0.1:3000", ws: true },
    },
  },
});
