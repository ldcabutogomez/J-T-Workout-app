import { useCallback, useEffect, useRef, useState } from 'react';
import { installedBuild, observeBuild, serverBuild } from './systemStatus';

const AUTO_CHECK_MS = 15 * 60_000;
const HOURLY_MS = 60 * 60_000;

export type UpdateCheck = 'ready' | 'current' | 'unavailable' | 'failed';

/**
 * The installed (Home Screen) app is resumed rather than reloaded, so the browser rarely looks for a new version
 * on its own. This asks for one when the app comes back to the foreground and once an hour, and exposes a manual
 * check. A downloaded version waits until the person taps Update, so it never swaps the app out mid-workout.
 */
export function useAppUpdate() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [latest, setLatest] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [result, setResult] = useState<UpdateCheck | null>(null);
  const pending = useRef<Promise<UpdateCheck> | null>(null);
  useEffect(() => { setLastUpdate(observeBuild(installedBuild)); }, []);
  const [checking, setChecking] = useState(false);
  const lastCheck = useRef(0);

  const watch = useCallback((registration: ServiceWorkerRegistration) => {
    if (registration.waiting) setWaiting(registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) setWaiting(worker);
      });
    });
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    void navigator.serviceWorker.ready.then(watch).catch(() => undefined);
  }, [watch]);

  const check = useCallback((): Promise<UpdateCheck> => {
    if (pending.current) return pending.current;
    const run = async (): Promise<UpdateCheck> => {
      lastCheck.current = Date.now();
      if (installedBuild === 'dev') return 'unavailable';
      if (navigator.onLine === false) return 'failed';
      const remote = await serverBuild();
      if (remote) {
        setLatest(remote);
        setCheckedAt(Date.now());
      }
      const different = !!remote && remote !== installedBuild;
      try {
        const registration = await navigator.serviceWorker?.getRegistration();
        if (!registration) return different ? 'ready' : remote ? 'current' : 'failed';
        await registration.update();
        const installing = registration.installing;
        if (installing && installing.state !== 'installed') {
          await new Promise<void>((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              installing.removeEventListener('statechange', done);
              resolve();
            };
            const done = () => {
              if (installing.state === 'installed' || installing.state === 'redundant') finish();
            };
            const timer = setTimeout(finish, 15_000);
            installing.addEventListener('statechange', done);
            done();
          });
        }
        if (registration.waiting && navigator.serviceWorker.controller) {
          setWaiting(registration.waiting);
          return 'ready';
        }
        return different ? 'ready' : remote ? 'current' : 'failed';
      } catch {
        return different ? 'ready' : 'failed';
      }
    };
    setChecking(true);
    pending.current = run().then(outcome => {
      setResult(outcome);
      return outcome;
    }).finally(() => {
      pending.current = null;
      setChecking(false);
    });
    return pending.current;
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck.current > AUTO_CHECK_MS) void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(() => void check(), HOURLY_MS);
    onVisible();
    return () => { document.removeEventListener('visibilitychange', onVisible); window.clearInterval(timer); };
  }, [check]);

  /** Activates the downloaded version and reloads into it. */
  const apply = useCallback(() => {
    if (waiting?.state === 'installed') {
      navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
      waiting.postMessage({ type: 'SKIP_WAITING' });
      return;
    }
    // A newer build exists but its service worker has not finished downloading: reload, and the page itself
    // is fetched from the network first, so the new version loads either way.
    if (!navigator.serviceWorker) { window.location.reload(); return; }
    void navigator.serviceWorker.getRegistration().then((registration) => registration?.update()).catch(() => undefined)
      .finally(() => window.location.reload());
  }, [waiting]);

  return {
    updateReady: waiting !== null || (latest !== null && latest !== installedBuild),
    checking, check, apply, latest, checkedAt, lastUpdate, result,
  };
}
