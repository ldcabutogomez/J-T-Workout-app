import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../lib/useDialog';
import { reviewedItem } from '../sync/activityDelivery';
import type { PublishItem } from '../sync/community';
import type { CommunityState } from '../sync/useCommunity';

type Delivery = NonNullable<CommunityState['delivery']>;

function when(createdAt?: number) {
  if (!createdAt) return 'Unknown date';
  return new Date(createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function ReviewSheet({ items, account, delivery, onClose }: {
  items: PublishItem[]; account: string; delivery: Delivery; onClose: () => void;
}) {
  const dialog = useDialog({ onClose });
  const [selected, select] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const preview = items.map(item => reviewedItem(item, delivery.entries[item.sourceId]));
  const chosen = preview.filter(({ sourceId }) => selected.includes(sourceId) && !('request' in (delivery.entries[sourceId] ?? {})));
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/65 sm:items-center">
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="review-heading" tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-xl flex-col rounded-t-3xl border border-line bg-surface text-ink sm:rounded-3xl">
        <div className="min-h-0 space-y-2 overflow-y-auto overscroll-contain px-4">
          <header className="space-y-2 pb-2 pt-4">
            <h2 id="review-heading" className="text-xl font-black">Review history</h2>
            <p className="text-sm break-words">Choose posts to share as <strong>{account}</strong>. Posting again updates the existing summary and keeps likes and comments.</p>
            <p className="text-xs text-muted">Up to 20 workouts and 20 runs. Workout posts include muscle groups and PRs. Notes and set logs stay private.</p>
          </header>
          {!items.length && <p className="py-3 text-sm">No workouts or runs to share yet.</p>}
          {preview.map(({ sourceId, summary: s, createdAt }) => {
            const choice = delivery.entries[sourceId];
            const busy = choice && 'request' in choice;
            const checked = !busy && selected.includes(sourceId);
            const status = busy ? 'Sync pending' : choice?.state === 'private' ? 'Kept private'
              : choice?.state === 'posted' ? 'Shared from this phone'
              : choice?.state === 'unconfirmed' ? 'Check the feed' : 'No sharing record';
            return (
              <label key={sourceId} className={`flex items-start gap-3 rounded-2xl border p-3 text-sm ${checked ? 'border-accent bg-accent/10' : 'border-line'}`}>
                <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-accent" disabled={busy} checked={checked}
                  onChange={() => select(ids => checked ? ids.filter(id => id !== sourceId) : [...ids, sourceId])} />
                <span className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                  <span className="block font-bold">{s.title}</span>
                  <span className="block text-xs text-accent-ink">{when(createdAt)} · {status}</span>
                  <span className="block text-xs text-muted">{s.kind === 'run'
                    ? [s.distance, s.duration, s.pace, s.effort && 'Effort ' + s.effort].filter(Boolean).join(' · ')
                    : [s.partial && 'Partial', s.sets + ' sets', s.volumeLb.toLocaleString() + ' lb', s.minutes != null && s.minutes + ' min', ...s.prs].filter(Boolean).join(' · ')}</span>
                  {s.wrap && <span className="block whitespace-pre-wrap">{s.wrap}</span>}
                </span>
              </label>
            );
          })}
        </div>
        <footer className="space-y-2 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {error && <p role="alert" className="text-sm text-bad">Could not queue the selected posts. Check device storage and try again.</p>}
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={onClose}>Cancel</button>
            <button className="btn-primary flex-1" disabled={!chosen.length} onClick={() => {
              if (delivery.enqueue(chosen)) onClose();
              else setError(true);
            }}>Share selected ({chosen.length})</button>
          </div>
        </footer>
      </div>
    </div>, document.body);
}

export function ActivitySharing({ delivery, account, onPreview }: {
  delivery: Delivery; account: string; onPreview: () => Promise<PublishItem[]>;
}) {
  const [items, setItems] = useState<PublishItem[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const pending = Object.values(delivery.entries).filter(entry => 'request' in entry);
  async function review() {
    setLoading(true);
    setError(false);
    try { setItems(await onPreview()); }
    catch { setError(true); }
    finally { setLoading(false); }
  }
  return (
    <section className="card order-[-1] space-y-2 p-3" aria-label="Activity sharing">
      {delivery.warning && <p className="text-sm text-bad" role="alert">{delivery.warning}</p>}
      {!!pending.length && <>
        <p role="status" className="text-sm font-bold">{delivery.sending ? 'Syncing Activity…' : 'Pending changes · will retry automatically'}</p>
        <ul className="max-h-56 overflow-y-auto">
          {pending.map(row => <li className="flex items-center justify-between gap-2 border-t border-line py-1 text-sm" key={row.request}>
            {'item' in row ? <>
              <span className="min-w-0 break-words">{row.item.summary.title} · {row.state === 'failed' ? 'Post failed' : 'Queued'}
                <span className="block text-xs text-muted">{when(row.item.createdAt)}</span>
              </span>
              <button disabled={delivery.sending} className="min-h-11 shrink-0 px-2 underline" onClick={() => delivery.cancel(row)}>
                {row.state === 'failed' ? 'Stop retrying' : 'Cancel post'}
              </button>
            </> : <span>Post removal pending</span>}
          </li>)}
        </ul>
        <button disabled={delivery.sending} onClick={delivery.retry} className="btn-primary w-full">Retry now</button>
      </>}
      <button disabled={loading} className="btn-secondary w-full" onClick={() => void review()}>{loading ? 'Loading history…' : 'Review and share history'}</button>
      {error && <p className="text-sm text-bad" role="alert">Could not read history. Try again.</p>}
      {items && <ReviewSheet account={account} items={items} delivery={delivery} onClose={() => setItems(undefined)} />}
    </section>
  );
}
