import { ArrowDown, ArrowUp, Check } from 'lucide-react';
import { CARDS, DEFAULT_CARDS, WALLPAPERS, moveCard, type Wallpaper } from '../lib/personalization';
import type { UserProfile } from '../types';
import '../personalization.css';

export function Personalization({ profile, onUpdate }: { profile: UserProfile; onUpdate: (updated: UserProfile) => void }) {
  const order = profile.dashboardOrder ?? DEFAULT_CARDS;
  return (
    <>
      <h3 className="text-sm font-semibold">Wallpaper</h3>
      <div className="wallpaper-choices" role="group" aria-label="Wallpaper">
        {(Object.keys(WALLPAPERS) as Wallpaper[]).map(key => {
          const selected = (profile.wallpaper ?? 'shore') === key;
          return <button key={key} type="button" data-scene={key} aria-pressed={selected}
            onClick={() => onUpdate({ ...profile, wallpaper: key })}>
            <span>{selected && <Check size={17} aria-hidden />}</span>
            {WALLPAPERS[key]}
          </button>;
        })}
      </div>
      <details className="dashboard-order">
        <summary>Arrange Today cards</summary>
        <ol aria-label="Dashboard card order">
          {order.map((id, i) => <li key={id}>
            <span>{i + 1}</span><strong>{CARDS[id]}</strong>
            {([-1, 1] as const).map(direction => <button key={direction} type="button"
              aria-label={'Move ' + CARDS[id] + (direction < 0 ? ' up' : ' down')} disabled={!order[i + direction]}
              onClick={() => onUpdate({ ...profile, dashboardOrder: moveCard(order, i, direction) })}>
              {direction < 0 ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
            </button>)}
          </li>)}
        </ol>
        <button type="button" className="btn-secondary w-full" disabled={!profile.dashboardOrder}
          onClick={() => onUpdate({ ...profile, dashboardOrder: undefined })}>Reset card order</button>
      </details>
    </>
  );
}
