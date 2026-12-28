export type FeedbackKind = 'select' | 'step' | 'setLogged' | 'exerciseDone' | 'pr' | 'finish' | 'badge' | 'timerEnd';

interface FeedbackPrefs {
  haptics: boolean;
  sound: boolean;
}

let prefs: FeedbackPrefs = { haptics: true, sound: true };
let audioCtx: AudioContext | null = null;

export const setFeedbackPrefs = (next: Partial<FeedbackPrefs>) => {
  prefs = { ...prefs, ...next };
};

// Short, crisp confirmations; the long attention pattern is reserved for the rest timer.
const VIBRATION: Record<FeedbackKind, number | number[]> = {
  select: 12,
  step: 8,
  setLogged: 25,
  exerciseDone: [30, 40, 30],
  pr: [40, 40, 40, 40, 100],
  finish: [50, 50, 50, 50, 160],
  badge: [40, 40, 90],
  timerEnd: [200, 100, 200, 100, 400],
};

// Each tone is [frequency Hz, start offset s, duration s].
const TONES: Record<FeedbackKind, [number, number, number][]> = {
  select: [[520, 0, 0.04]],
  step: [],
  setLogged: [[660, 0, 0.08]],
  exerciseDone: [[740, 0, 0.1], [880, 0.1, 0.12]],
  pr: [[587, 0, 0.12], [740, 0.12, 0.12], [880, 0.24, 0.3]],
  finish: [[523, 0, 0.15], [659, 0.15, 0.15], [784, 0.3, 0.15], [1047, 0.45, 0.5]],
  badge: [[784, 0, 0.1], [988, 0.1, 0.25]],
  timerEnd: [[587, 0, 0.3], [880, 0.2, 0.45]],
};

const hasVibration = () => typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

// Safari exposes the switch IDL property only when the native control is enabled.
export function supportsSwitchTap() {
  return typeof navigator !== 'undefined' && !hasVibration() && typeof HTMLInputElement !== 'undefined'
    && 'switch' in HTMLInputElement.prototype && /iPhone|iPod/.test(navigator.userAgent);
}

export const haptic = (kind: FeedbackKind) => {
  if (!prefs.haptics || !hasVibration()) return;
  try {
    navigator.vibrate(VIBRATION[kind]);
  } catch {
    // Vibration is best-effort.
  }
};

export const chime = (kind: FeedbackKind) => {
  if (!prefs.sound) return;
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    audioCtx = audioCtx ?? new AudioCtx();
    const ctx = audioCtx;
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;
    TONES[kind].forEach(([freq, offset, dur]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.15, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.05);
    });
  } catch {
    // Audio is best-effort.
  }
};

export const feedback = (kind: FeedbackKind) => {
  haptic(kind);
  chime(kind);
};

export const canVibrate = () => hasVibration() || supportsSwitchTap();

/** Browsers with navigator.vibrate can respond to pointerdown and to later events. */
export const installTapHaptics = (): (() => void) => {
  if (typeof document === 'undefined' || !hasVibration()) return () => undefined;
  const selector = 'button, [role="tab"], [role="checkbox"], summary, input[type="checkbox"], input[type="range"]';
  const handler = (event: Event) => {
    const target = event.target as Element | null;
    const el = target?.closest?.(selector) as (HTMLElement & { disabled?: boolean }) | null;
    if (!el || el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') return;
    haptic(el.matches('[data-haptic="step"]') ? 'step' : 'select');
  };
  const type = 'pointerdown';
  document.addEventListener(type, handler, true);
  return () => document.removeEventListener(type, handler, true);
};
