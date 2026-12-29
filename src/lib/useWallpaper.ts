import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { Wallpaper } from './personalization';
import alpine from '../assets/alpine.webp';
import evergreen from '../assets/evergreen.webp';
import pacific from '../assets/pacific.webp';
import dusk from '../assets/dusk.webp';

const photos = { alpine, evergreen, pacific, dusk };
type Photo = keyof typeof photos;
type Status = {
  photo: Photo;
  phase: 'loading' | 'cached' | 'temporary' | 'unavailable';
  retry?: () => void;
};

// The app has one backdrop. Settings can open and close during a download.
let current: Status | undefined;
const subscribers = new Set<() => void>();
function publish(status?: Status) {
  current = status;
  subscribers.forEach(notify => notify());
}
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}
export function useWallpaperStatus() {
  return useSyncExternalStore(subscribe, () => current);
}

async function decodedUrl(response: Response) {
  if (response.status !== 200) throw new Error('Wallpaper unavailable');
  const objectUrl = URL.createObjectURL(await response.blob());
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    return objectUrl;
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

async function loadPhoto(photo: Photo, signal: AbortSignal) {
  const url = photos[photo];
  let cache: Cache | undefined;
  // Vite hashes each photo, so its URL survives app updates until the photo changes.
  try {
    cache = await caches.open('jnt2-wallpapers-v1');
    const saved = await cache.match(url, { ignoreVary: true });
    if (saved) {
      try { return { url: await decodedUrl(saved), cached: true }; }
      catch { await cache.delete(url, { ignoreVary: true }); }
    }
  } catch { /* Storage can be disabled independently of network access. */ }

  const response = await fetch(url, { signal, mode: 'same-origin', redirect: 'error', cache: 'no-store' });
  const objectUrl = await decodedUrl(response.clone());
  if (cache && !signal.aborted) {
    try {
      await cache.put(url, response);
      return { url: objectUrl, cached: true };
    } catch { /* Show the selected photo even if device storage is full. */ }
  }
  return { url: objectUrl, cached: false };
}

/** Use the installed coast until the selected photo is known to render.
 * A late response must never replace the next selection or lifter. */
export function useWallpaper(wallpaper: Wallpaper = 'shore') {
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    if (wallpaper === 'minimal' || wallpaper === 'shore') return;
    const root = document.documentElement;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    const retry = () => setAttempt(n => n + 1);
    let active = true;
    let displayed: string | undefined;
    publish({ photo: wallpaper, phase: 'loading' });
    void loadPhoto(wallpaper, controller.signal).then(result => {
      if (!active) {
        URL.revokeObjectURL(result.url);
        return;
      }
      displayed = result.url;
      root.style.setProperty('--downloaded-wallpaper', 'url("' + displayed + '")');
      root.dataset.wallpaperReady = wallpaper;
      publish({ photo: wallpaper, phase: result.cached ? 'cached' : 'temporary', retry: result.cached ? undefined : retry });
    }).catch(() => {
      if (!active) return;
      publish({ photo: wallpaper, phase: 'unavailable', retry });
      window.addEventListener('online', retry);
    }).finally(() => window.clearTimeout(timeout));

    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
      window.removeEventListener('online', retry);
      delete root.dataset.wallpaperReady;
      root.style.removeProperty('--downloaded-wallpaper');
      if (displayed) URL.revokeObjectURL(displayed);
      publish();
    };
  }, [wallpaper, attempt]);
}
