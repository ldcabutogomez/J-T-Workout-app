import { Trophy } from 'lucide-react';
export interface ToastItem {
  id: number;
  text: string;
  tone?: 'default' | 'pr' | 'badge';
}

const TONE_CLASS: Record<NonNullable<ToastItem['tone']>, string> = {
  default: 'border-line bg-surface text-ink',
  pr: 'border-accent/60 bg-accent/10 text-accent-ink',
  badge: 'border-ok/60 bg-ok/10 text-ok',
};

export function ToastStack({ toasts }: { toasts: ToastItem[] }) {
  return (
    <div
      aria-live="polite"
      data-keep-active
      className="pointer-events-none fixed inset-x-0 top-[calc(0.75rem+env(safe-area-inset-top))] z-[70] flex flex-col items-center gap-2 px-4"
    >
      {toasts.map((t) => (
        <div
          key={t.id} data-celebration={t.tone}
          className={`animate-slide-up rounded-2xl border px-4 py-2 text-sm font-bold shadow-lg backdrop-blur ${TONE_CLASS[t.tone ?? 'default']}`}
        >
          {t.tone === 'pr' ? <>
            <span className="pr-medal"><Trophy aria-hidden size={24} /></span>
            <span><small>Personal record</small>{t.text.replace(/^New PR! /, '')}</span>
          </> : t.text}
        </div>
      ))}
    </div>
  );
}
