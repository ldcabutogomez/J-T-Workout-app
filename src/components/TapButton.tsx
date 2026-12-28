import { createContext, useContext, useRef, type ButtonHTMLAttributes, type TouchEvent } from 'react';
import { supportsSwitchTap } from '../lib/feedback';

export const SwitchTaps = createContext(false);

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'type'> & {
  onClick: () => void;
  grow?: boolean;
};

/**
 * A physical tap can tick a native iPhone switch. Keep the ordinary button for
 * keyboard and assistive technology. Both paths call the action exactly once.
 * The tick acknowledges contact only. Save success still comes from storage.
 */
export function TapButton({ grow, onClick, disabled, ...props }: Props) {
  const enabled = useContext(SwitchTaps);
  const start = useRef<{ x: number; y: number } | null>(null);
  const button = <button type="button" {...props} disabled={disabled} onClick={onClick} />;
  if (!enabled || !supportsSwitchTap()) return button;

  // Some iOS releases also toggle on release after a drag. Never apply that
  // gesture to a set, load, or navigation action.
  const track = (event: TouchEvent<HTMLInputElement>) => {
    const point = event.changedTouches[0];
    const origin = start.current;
    if (!origin || !point || event.touches.length > 1 ||
        Math.hypot(point.clientX - origin.x, point.clientY - origin.y) > 10) start.current = null;
  };
  return (
    <span className={grow ? 'ios-tap flex-1' : 'ios-tap'}>
      {button}
      {!disabled && <input type="checkbox" {...{ switch: '' }} tabIndex={-1} aria-hidden="true"
        className="ios-tap-surface"
        onPointerDown={event => {
          start.current = event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
        }}
        onTouchStart={event => {
          const first = event.touches[0];
          start.current = first && event.touches.length === 1 ? { x: first.clientX, y: first.clientY } : null;
        }}
        onTouchMove={track} onTouchEnd={track} onTouchCancel={() => { start.current = null; }}
        onClick={event => {
          if (!start.current || !event.isTrusted || event.currentTarget.matches(':disabled')) return;
          start.current = null;
          onClick();
        }} />}
    </span>
  );
}
