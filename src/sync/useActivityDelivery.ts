import { useEffect, useRef, useState } from 'react';
import type { CloudConfig } from './cloud';
import type { AuthSession } from './auth';
import { publishActivities, removeActivity, type PublishItem } from './community';
import {
  deliveryKey, queuePosts, readDeliveries, requestId, settle, writeDeliveries, type Deliveries, type PendingPost,
} from './activityDelivery';

export function useActivityDelivery(
  config: CloudConfig | null, userId: string | undefined, profileId: string | undefined,
  usable: () => Promise<AuthSession | null>, isCurrent: () => boolean, refresh: () => void,
) {
  const key = config && userId && profileId ? deliveryKey(config.url, profileId, userId) : '';
  const [snapshot, setSnapshot] = useState<{ key: string; entries: Deliveries; warning?: string }>();
  const [sending, setSending] = useState('');
  const running = useRef('');
  const again = useRef(false);
  const valid = () => !!key && isCurrent();
  function change(edit: (entries: Deliveries) => Deliveries | undefined) {
    if (!valid()) return false;
    const entries = edit(readDeliveries(key));
    if (!entries || !writeDeliveries(key, entries)) {
      setSnapshot({ key, entries: readDeliveries(key), warning: 'Could not save the Activity change. Check device storage and try again.' });
      return false;
    }
    setSnapshot({ key, entries });
    return true;
  }

  async function flush() {
    if (!config || !valid() || navigator.onLine === false) return;
    if (running.current === key) { again.current = true; return; }
    if (!Object.values(readDeliveries(key)).some(entry => 'request' in entry)) return;
    running.current = key;
    setSending(key);
    try {
      const auth = await usable();
      if (!auth || auth.userId !== userId || !valid()) return;
      for (const [id, entry] of Object.entries(readDeliveries(key))) {
        if (entry.state !== 'removing' || !valid()) continue;
        try { await removeActivity(config, auth, id); }
        catch { continue; } // Keep the removal pending without blocking unrelated posts.
        change(rows => {
          const row = rows[id];
          if (row?.state === 'removing' && row.request === entry.request) rows[id] = { state: 'private' };
          return rows;
        });
        if (valid()) refresh();
      }
      if (!valid()) return;
      const posts = Object.values(readDeliveries(key)).filter((row): row is PendingPost => 'item' in row);
      if (!posts.length) return;
      // Supabase upserts on the signed-in account and original source ID.
      // An interrupted response can safely be retried without duplicating a post.
      try {
        await publishActivities(config, auth, posts.map(row => row.item));
      } catch {
        change(rows => settle(rows, posts, 'failed'));
        return;
      }
      if (change(rows => settle(rows, posts, 'posted'))) refresh();
    } catch {
      // Auth refresh and deletion failures remain queued.
      if (valid()) setSnapshot({ key, entries: readDeliveries(key), warning: 'Activity sync interrupted. Changes will retry.' });
    } finally {
      if (running.current === key) {
        running.current = '';
        setSending('');
        if (again.current) { again.current = false; void latest.current(); }
      }
    }
  }

  const latest = useRef(flush);
  latest.current = flush;
  useEffect(() => {
    if (!key) { setSnapshot(undefined); return; }
    const read = () => setSnapshot({ key, entries: readDeliveries(key) });
    const retry = () => { if (!document.hidden) void latest.current(); };
    const storage = (event: StorageEvent) => { if (!event.key || event.key === key) read(); };
    read();
    retry();
    const interval = window.setInterval(retry, 60_000);
    window.addEventListener('online', retry);
    window.addEventListener('storage', storage);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('online', retry);
      window.removeEventListener('storage', storage);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [key]);

  return {
    key, entries: snapshot?.key === key ? snapshot.entries : {},
    warning: snapshot?.key === key ? snapshot.warning : undefined,
    sending: !!key && sending === key,
    retry: () => void flush(),
    enqueue(items: PublishItem[]) {
      if (!items.length || !change(rows => queuePosts(rows, items))) return false;
      void flush();
      return true;
    },
    cancel(row: PendingPost) {
      if (running.current !== key) change(rows => settle(rows, [row], 'cancel'));
    },
    keepPrivate(id: string) {
      change(rows => ({ ...rows, [id]: { state: 'private' } }));
    },
    remove(id: string) {
      if (change(rows => ({ ...rows, [id]: { state: 'removing', request: requestId() } }))) void flush();
    },
    reload: () => { if (valid()) setSnapshot({ key, entries: readDeliveries(key) }); },
  };
}
