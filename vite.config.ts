import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {defineConfig, type Plugin} from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/** Identifies this build. The app compares it with version.json on the server to know it is out of date. */
const BUILD_ID = Date.now().toString(36);

function productionServiceWorker(): Plugin {
  return {
    name: 'jnt2-production-service-worker',
    apply: 'build' as const,
    generateBundle(_options: unknown, bundle: Record<string, unknown>) {
      const generated = Object.keys(bundle).filter((name) => name !== 'sw.js').map((name) => `./${name}`);
      // Only the four full-resolution optional photos are deferred. Shore Acres,
      // both of its crops and the tiny Settings previews stay in the install.
      const optional = generated.filter(url => /^\.\/assets\/(alpine|dusk|evergreen|pacific)-[\w-]+\.webp$/.test(url));
      const required = generated.filter(url => !optional.includes(url));
      // The first workout can start offline before the lifter ever opens the anatomy view.
      const publicFiles = [
        'manifest.webmanifest', 'wallpaper-credits.txt', 'icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
        'anatomy/female-front.webp', 'anatomy/female-back.webp', 'anatomy/male-front.webp', 'anatomy/male-back.webp',
      ];
      const assets = [...new Set(['./', './index.html', ...publicFiles.map(name => './' + name), ...required])];
      const publicFingerprint = publicFiles.map(name => readFileSync(path.resolve(rootDir, 'public', name)));
      const bundleFingerprint = Object.values(bundle).map((item) => {
        const output = item as { code?: string; source?: string | Uint8Array };
        return output.code ?? output.source ?? '';
      });
      const version = createHash('sha256')
        .update(assets.join('|'))
        .update(Buffer.concat(publicFingerprint))
        .update(bundleFingerprint.map((value) => typeof value === 'string' ? value : Buffer.from(value).toString('base64')).join('|'))
        .digest('hex')
        .slice(0, 12);
      const source = `const CACHE_PREFIX = 'jnt2-app-';
const CACHE_NAME = CACHE_PREFIX + '${version}';
const PRECACHE = ${JSON.stringify(assets)};
const OPTIONAL_WALLPAPERS = ${JSON.stringify(optional)};

// Older installations cached all wallpapers in the shell. Reuse any
// matching copies before retiring that shell. Never fetch them on install.
async function retainWallpapers(oldShells) {
  if (!oldShells.length) return;
  const photos = await caches.open('jnt2-wallpapers-v1');
  const urls = OPTIONAL_WALLPAPERS.map(path => new URL(path, self.registration.scope).href);
  for (const entry of await photos.keys()) {
    if (entry.url.startsWith(self.registration.scope) && !urls.includes(entry.url)) await photos.delete(entry);
  }
  for (const url of urls) {
    if (await photos.match(url, { ignoreVary: true })) continue;
    for (const cacheName of oldShells) {
      const shell = await caches.open(cacheName);
      const saved = await shell.match(url, { ignoreVary: true });
      if (saved && saved.ok) { await photos.put(url, saved); break; }
    }
  }
}
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(PRECACHE)));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const oldShells = (await caches.keys()).filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME);
    // Optional cache failures must not block the workout app update.
    try { await retainWallpapers(oldShells); } catch {}
    await Promise.all(oldShells.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data && event.data.type === 'CHECK_OFFLINE' && event.ports[0]) {
    event.waitUntil((async () => {
      try {
        // Inspect only this controller's immutable installation. Waiting workers
        // and unrelated apps on the same origin cannot fill a missing entry.
        const cache = await caches.has(CACHE_NAME) ? await caches.open(CACHE_NAME) : null;
        const entries = await Promise.all(PRECACHE.map(async url =>
          cache && (await cache.match(url, { ignoreVary: true }))?.ok));
        event.ports[0].postMessage({
          build: '${BUILD_ID}', total: PRECACHE.length, missing: entries.filter(ok => !ok).length
        });
      } catch { event.ports[0].postMessage(null); }
    })());
  }
});
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { title: 'J&T 2.0', body: event.data ? event.data.text() : '' }; }
  const title = typeof data.title === 'string' && data.title ? data.title : 'J&T 2.0';
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === 'string' ? data.body : '',
    tag: typeof data.tag === 'string' ? data.tag : undefined,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    data: { url: typeof data.url === 'string' && data.url.startsWith('./') ? data.url : './' },
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || './', self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    // An open app is told where to go; otherwise a new window opens straight there.
    for (const client of list) if ('focus' in client) { client.postMessage({ type: 'open-url', url: target }); return client.focus(); }
    return self.clients.openWindow(target);
  }));
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
  // The version file must always come from the network, or an out-of-date app could never find out.
  if (new URL(event.request.url).pathname.endsWith('/version.json')) return;
  if (event.request.mode === 'navigate') {
    // Never replace the installed offline shell with a server error or the
    // HTML of another deployment whose assets may still be downloading.
    const offline = () => caches.match('./index.html', { cacheName: CACHE_NAME, ignoreVary: true })
      .then(response => response || new Response('J&T 2.0 is unavailable offline until one successful online load.', { status: 503, headers: { 'Content-Type': 'text/plain' } }));
    event.respondWith(fetch(event.request).then(response => response.ok ? response : offline(), offline));
    return;
  }
  // ignoreVary: module scripts send an Origin header the precache request did not, so a Vary: Origin response would never match offline.
  event.respondWith(caches.match(event.request, { cacheName: CACHE_NAME, ignoreVary: true })
    .then(cached => cached || fetch(event.request)));
});`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) });
    },
  };
}

export default defineConfig(() => {
  return {
    base: './',
    define: { __APP_BUILD__: JSON.stringify(BUILD_ID) },
    plugins: [react(), tailwindcss(), productionServiceWorker()],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
