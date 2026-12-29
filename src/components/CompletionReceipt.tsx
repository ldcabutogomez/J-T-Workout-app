import { useEffect, useState, useSyncExternalStore } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { alertStatus, watchAlert, type queueWorkoutAlert } from '../sync/workoutAlerts';
import type { CommunityState } from '../sync/useCommunity';

export type Receipt = {
  profileId: string;
  sourceId: string;
  createdAt: number;
  account?: string;
  alert: ReturnType<typeof queueWorkoutAlert>;
  paired: boolean;
  eligible: boolean;
};

function usePartnerStatus(receipt: Receipt) {
  const { alert } = receipt;
  const status = useSyncExternalStore(watchAlert, () => alert && alertStatus(alert.id));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!alert || status !== 'pending') return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, alert.expires - Date.now()) + 1);
    return () => window.clearTimeout(timer);
  }, [alert, status]);
  if (!receipt.eligible) return 'No alert for this workout';
  if (!receipt.paired) return 'Not paired';
  if (!alert || !status) return 'Not sent';
  if (status === 'pending') return now >= alert.expires ? 'Retry window ended' : 'Pending';
  return {
    accepted: 'Accepted by push service', disabled: 'Off for partner',
    limited: 'Rate limit reached', failed: 'Could not send',
  }[status];
}

type Props = {
  receipt: Receipt;
  delivery?: CommunityState['delivery'];
  shareOnDone?: boolean;
  onDismiss?: () => void;
};

export function CompletionReceipt({ receipt, delivery, shareOnDone, onDismiss }: Props) {
  const partner = usePartnerStatus(receipt);
  const row = receipt.account && receipt.account === delivery?.key ? delivery.entries[receipt.sourceId] : undefined;
  const activity = shareOnDone ? 'Will post on Done' : !row ? 'Private' : {
    private: 'Private', unconfirmed: 'Check the feed', posted: 'Posted', pending: delivery?.sending ? 'Posting…' : 'Queued',
    failed: 'Failed · will retry', removing: 'Removal queued',
  }[row.state];
  return (
    <section aria-label="Workout receipt" className="card space-y-2 p-4 text-sm">
      <div className="flex items-center gap-2">
        <CheckCircle2 className="h-5 w-5 text-accent-ink" aria-hidden />
        <strong className="flex-1 text-ink">Workout saved on this device</strong>
        {onDismiss && <button className="-m-2 grid h-11 w-11 place-items-center" aria-label="Dismiss receipt" onClick={onDismiss}><X size={18} /></button>}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-muted" aria-live="polite">
        <dt>Partner alert</dt><dd className="text-right text-ink">{partner}</dd>
        <dt>Activity</dt><dd className="text-right text-ink">{activity}</dd>
      </dl>
      {row?.state === 'failed' && <button onClick={delivery?.retry} disabled={delivery?.sending} className="btn-secondary w-full">Retry Activity post</button>}
    </section>
  );
}
