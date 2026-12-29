import './settings-sections.css';
import { SettingsSection, SettingsSections } from './SettingsSections';
import { TapButton } from './TapButton';
import type { EquipmentPreferences } from '../engine/equipment';
import { EquipmentSettings } from './EquipmentSettings';
import { Personalization } from './Personalization';
import { CornerSettings } from './Corner';
import React, { useRef, useState } from 'react';
import type { EncouragementTone, Gender, UserProfile, WeightUnit, WorkoutSession } from '../types';
import { exerciseNameFor } from '../program/swapOptions';
import { convertProfileUnit } from '../engine/jnt2Engine';
import { Check, Download, Upload } from 'lucide-react';
import { canVibrate, feedback, haptic, supportsSwitchTap } from '../lib/feedback';
import { AVATAR_COLORS, defaultAvatarColor, fileToAvatar } from '../lib/avatar';
import { COLOR_THEMES, THEMES, themeForProfile } from '../lib/theme';
import { wakeLockSupported } from '../lib/wakeLock';
import { FLAIRS, PERK_UNLOCKS, TAUNT_LEVEL, THEME_UNLOCK_LEVEL, flairUnlocked, themeUnlocked } from '../lib/perks';
import { positionLabel, WEEKDAY_LABELS, defaultSchedule, normalizeDays, withTrainingDays } from '../engine/schedule';
import { Avatar, AVATAR_TILE } from './Avatar';

/** Keep intermediate keystrokes local. Clearing a number is not a request to save zero. */
function EquipmentNumber({ label, minimum, value, save }: {
  label: string; minimum: number; value: number; save: (amount: number) => Promise<boolean>;
}) {
  const [input, setInput] = useState<string>();
  const [warning, setWarning] = useState('');
  const [saving, setSaving] = useState(false);
  async function commit(field: HTMLInputElement) {
    if (input === undefined) return;
    const number = field.valueAsNumber;
    if (!Number.isFinite(number) || number < minimum) {
      setWarning(`Enter ${minimum} or more. Kept ${value}.`);
      setInput(undefined);
      return;
    }
    if (number !== value) {
      setSaving(true);
      try {
        if (!await save(number)) setWarning(`Could not save. Kept ${value}.`);
      } finally {
        setSaving(false);
        setInput(undefined);
      }
    } else setInput(undefined);
  }
  return <div className="min-w-0">
    <label className="text-sm font-medium text-muted">{label}
      <input type="number" inputMode="decimal" min={minimum} step="any" disabled={saving}
        value={input ?? value} className="block w-full mt-1 field"
        onChange={event => { setWarning(''); setInput(event.target.value); }}
        onBlur={event => void commit(event.currentTarget)}
        onKeyDown={event => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') { setInput(undefined); setWarning(''); }
        }} />
    </label>
    {warning && <p className="mt-1 text-xs text-bad" role="alert">{warning}</p>}
  </div>;
}

interface SettingsTabProps {
  history: WorkoutSession[];
  onSaveEquipment: (equipment: EquipmentPreferences) => Promise<boolean>;
  profiles: UserProfile[];
  activeProfileId: string;
  activeSession: WorkoutSession | null;
  /** Asks who uses this phone again. Confirmation happens in the caller. */
  onSwitchUser: () => void;
  /** Starts the setup wizard for another lifter who shares this phone. */
  onAddProfile?: () => void;
  /** Opens the new-cycle flow. Undefined while a workout is in progress. */
  onStartNewCycle?: () => void;
  recovery?: React.ReactNode;
  onUpdateProfile: (profile: UserProfile) => Promise<boolean>;
  onExportBackup: () => void;
  onImportBackup: (json: string) => Promise<{ success: boolean; message: string }>;
  /** The active lifter's level, which unlocks themes, flair and taunts. */
  level?: number;
  /** Extra sections (notifications), rendered before the backups. */
  extra?: React.ReactNode;
  /** Where this phone's data stands: protected from eviction, last export, and an undo for the last replace-all import. */
  backupInfo?: {
    persisted: boolean | null;
    lastBackupAt: number | null;
    canRestore: boolean;
    onRestore: () => Promise<{ success: boolean; message: string }>;
  };
}

export function SettingsTab({ history, onSaveEquipment, profiles, activeProfileId, activeSession, onSwitchUser, onAddProfile, onStartNewCycle, recovery, onUpdateProfile, onExportBackup, onImportBackup, level = 1, extra, backupInfo }: SettingsTabProps) {
  const profile = profiles.find((item) => item.id === activeProfileId) ?? profiles[0];
  const inputRef = useRef<HTMLInputElement>(null);
  const [tapCount, setTapCount] = useState(0);
  const [importing, setImporting] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  if (!profile) return null;

  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || importing) return;
    setImporting(true);
    setStatus(null);
    try {
      const json = await file.text();
      // Say what is about to be imported before touching anything.
      try {
        const peek = JSON.parse(json) as { timestamp?: number; profiles?: unknown[]; sessions?: unknown[]; activeSessions?: unknown[]; runs?: unknown[] };
        if (Array.isArray(peek.profiles) && Array.isArray(peek.sessions)) {
          const when = typeof peek.timestamp === 'number' ? ` made ${new Date(peek.timestamp).toLocaleDateString()}` : '';
          if (!window.confirm(`Import this backup${when}?\n\n${peek.profiles.length} profile${peek.profiles.length === 1 ? '' : 's'}, ${peek.sessions.length} historical workouts, ${peek.activeSessions?.length ?? 0} drafts and ${peek.runs?.length ?? 0} runs.`)) return;
        }
      } catch { /* not readable as JSON: the import below reports the real problem */ }
      const result = await onImportBackup(json);
      setStatus({ text: result.message, error: !result.success });
    } catch (error) {
      setStatus({ text: (error as Error).message || 'Storage interrupted the restore. Check your local workouts before trying again.', error: true });
    } finally {
      setImporting(false);
    }
  };

  const undoImport = async () => {
    if (!backupInfo || importing || !window.confirm('Restore the data from before your last replace-all import? This replaces all current profiles, workouts, drafts and runs, including changes since that import.')) return;
    setImporting(true);
    setStatus(null);
    try {
      const result = await backupInfo.onRestore();
      setStatus({ text: result.message, error: !result.success });
    } catch (error) {
      setStatus({ text: (error as Error).message || 'Storage interrupted the restore. Check your local workouts before trying again.', error: true });
    } finally {
      setImporting(false);
    }
  };

  const nextUnit = profile.unit === 'lb' ? 'kg' : 'lb';
  const converted = convertProfileUnit(profile, nextUnit);
  const setUnit = (unit: WeightUnit) => {
    if (activeSession) {
      setStatus({ text: 'Finish or discard the active session before changing units. Its saved prescription must keep one consistent unit.', error: true });
      return;
    }
    onUpdateProfile(convertProfileUnit(profile, unit));
  };

  return (
    <div className="preferences">
      <SettingsSections key={profile.id} profileId={profile.id}>
        <div className="coast-columns">
          <div className="coast-stack">
            <SettingsSection id="appearance" title="Appearance">
              <ThemePicker profile={profile} onUpdateProfile={onUpdateProfile} level={level} />
              <Personalization profile={profile} onUpdate={onUpdateProfile} />
            </SettingsSection>

            <SettingsSection id="training-days" title="Training days">
              <TrainingDays profile={profile} onUpdateProfile={onUpdateProfile} />
              {profile.schedule && <Toggle label="Automatic rollover"
                hint="Each Monday, add a missed workout to a free day. Keep the four normal days. Further misses carry forward one per week."
                checked={profile.schedule.autoRollover === true}
                onChange={autoRollover => onUpdateProfile({ ...profile, schedule: { ...profile.schedule!, autoRollover } })} />}
              {recovery}
              {onStartNewCycle && <button type="button" onClick={() => { if (window.confirm(profile.cycleCompleted ? 'Start the next cycle?' : 'Start a new cycle now? The current one is closed where it stands. Nothing is deleted.')) onStartNewCycle(); }} className="btn-secondary w-full">Start a new cycle</button>}
            </SettingsSection>

            <SettingsSection id="equipment-goals" title="Equipment &amp; goals">
              <div className="grid grid-cols-2 gap-3 equipment-fields">
                <label className="text-sm font-medium text-muted">Weight unit<select disabled={Boolean(activeSession)} value={profile.unit} onChange={(event) => setUnit(event.target.value as WeightUnit)} className="block w-full mt-1 field disabled:opacity-50"><option value="lb">Pounds (lb)</option><option value="kg">Kilograms (kg)</option></select></label>
                <EquipmentNumber key={'increment-' + profile.unit} label="Equipment increment" minimum={0.1}
                  value={profile.equipmentIncrement} save={equipmentIncrement => onUpdateProfile({ ...profile, equipmentIncrement })} />
                <EquipmentNumber key={'barbell-' + profile.unit} label={`Barbell (${profile.unit})`} minimum={0}
                  value={profile.barbellWeight} save={barbellWeight => onUpdateProfile({ ...profile, barbellWeight })} />
                <label className="text-sm font-medium text-muted">Weekly session goal<select value={profile.weeklyGoalSessions ?? 4} onChange={(event) => onUpdateProfile({ ...profile, weeklyGoalSessions: Number(event.target.value) })} className="block w-full mt-1 field"><option value={3}>3 sessions</option><option value={4}>4 sessions</option><option value={5}>5 sessions</option></select></label>
              </div>
              <label className="block text-sm font-medium text-muted">Encouragement tone<select value={profile.tone} onChange={(event) => onUpdateProfile({ ...profile, tone: event.target.value as EncouragementTone })} className="block w-full mt-1 field"><option value="minimal">Minimal</option><option value="warm">Warm</option><option value="playful">Playful</option><option value="off">Off</option></select></label>
              <p className="text-xs text-muted">Changing units converts future profile TMs. Historical sets retain their recorded unit and are normalized only for comparisons.</p>
              {!activeSession && <details className="text-xs text-ink-2">
                <summary className="cursor-pointer font-bold">Preview conversion to {nextUnit}</summary>
                <p className="mt-2">The increment will be {converted.equipmentIncrement} {nextUnit} and the bar will be {converted.barbellWeight} {nextUnit}. Rounding can change a max if you switch back.</p>
                {([1, 2] as const).map(block => {
                  const key = block === 1 ? 'trainingMaxes' : 'block2ConfirmedTMs';
                  return Object.entries(profile[key] ?? {}).map(([lift, value]) => (
                    <p key={key + lift} className="mt-1">Block {block} {lift.replace('_', ' ')} · {value} {profile.unit} → {converted[key]?.[lift as keyof typeof profile.trainingMaxes]} {nextUnit}</p>
                  ));
                })}
                {Object.entries(profile.variationTrainingMaxes ?? {}).map(([key, value]) => {
                  const [id, block] = key.split(':');
                  const after = converted.variationTrainingMaxes?.[key];
                  return <p key={key} className="mt-1">Block {block} {exerciseNameFor(id)} variation · {value} {profile.unit} → {after ? `${after} ${nextUnit}` : 'set again'}</p>;
                })}
              </details>}
            </SettingsSection>

            <EquipmentSettings key={profile.id + profile.unit} profile={profile} onSave={onSaveEquipment} />
            <CornerSettings key={profile.id} profile={profile} history={history} />
            <SettingsSection id="profile-preferences" title="Profile preferences">
              <label className="block text-sm font-medium text-muted">Lifter name<input value={profile.name} onChange={(event) => onUpdateProfile({ ...profile, name: event.target.value })} className="block w-full mt-1 field" /></label>
              <label className="block text-sm font-medium text-muted">Gender
                <select value={profile.gender ?? ''} onChange={(event) => onUpdateProfile({ ...profile, gender: event.target.value as Gender })} className="block w-full mt-1 field">
                  <option value="" disabled>Choose gender</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                </select>
                <span className="mt-1 block text-xs normal-case font-normal text-muted">Chooses the anatomy figure shown with your shared workouts.</span>
              </label>
              <AvatarEditor profile={profile} onUpdateProfile={onUpdateProfile} />
              <label className="flex items-start gap-3 text-sm">
                <input type="checkbox" checked={profile.shareLive !== false} onChange={(event) => onUpdateProfile({ ...profile, shareLive: event.target.checked })} className="mt-1 h-5 w-5 shrink-0 accent-[var(--color-accent)]" />
                <span>
                  <strong className="block text-ink">Share my photo and live status with my partner</strong>
                  <span className="text-xs text-muted">Your partner sees your picture, exercise and set progress, pause status, today’s workout and weekly calendar. Weights, reps and notes stay private.</span>
                </span>
              </label>
              <BirthdaySettings profile={profile} onUpdateProfile={onUpdateProfile} />
            </SettingsSection>
          </div>
          <div className="coast-stack">
            <SettingsSection id="this-phone" title="This phone">
              <div className="flex items-center gap-3">
                <Avatar profile={profile} size={44} decorative />
                <div className="min-w-0">
                  <p className="text-lg font-semibold break-words">{profile.name}'s phone</p>
                  <p className="text-xs text-muted">{positionLabel(profile)} · {profile.unit}{profile.cycleCompleted ? ' · complete' : ''}</p>
                </div>
              </div>
              <p className="text-xs text-muted">Switch profiles before lending your phone. Each lifter keeps their own workouts and theme.</p>
              <button type="button" onClick={onSwitchUser} className="btn-secondary w-full">Switch who uses this phone</button>
              {onAddProfile && <button type="button" onClick={onAddProfile} className="btn-secondary w-full">Add another lifter</button>}
            </SettingsSection>

            <SettingsSection id="backups" title="Local backups">
              {backupInfo && (
                <div className="rounded-xl bg-sunk p-3 text-xs text-ink-2 space-y-1">
                  <p>Last export · <strong>{backupInfo.lastBackupAt ? new Date(backupInfo.lastBackupAt).toLocaleDateString() : 'never'}</strong>. Save a copy regularly to keep your workouts safe.</p>
                  <p>{backupInfo.persisted === true ? 'This phone has agreed to keep the app data safe from automatic cleanup.' : backupInfo.persisted === false ? 'This phone may clear app data if it runs low on space, so backups matter.' : 'Storage protection status is not available here.'}</p>
                </div>
              )}
              {backupInfo?.canRestore && (
                <button type="button" disabled={importing} onClick={undoImport} className="btn-secondary w-full">Undo last replace-all import</button>
              )}
              <p className="text-xs text-muted">Backups include all local profiles, preferences, workout history, drafts, open edits and runs. Unlogged input stays on this phone. Corner health summaries stay out of backups. Device pairing, sign-ins, demos and undo copies stay on this phone. Keep the file private.</p>
              {status && <div role={status.error ? 'alert' : 'status'} className={`p-3 rounded-2xl text-xs ${status.error ? 'bg-bad/10 border border-bad/40 text-bad' : 'bg-ok/10 border border-ok/40 text-ok'}`}>{status.text}</div>}
              <div className="grid grid-cols-2 gap-2"><button disabled={importing} onClick={() => { setStatus(null); onExportBackup(); }} className="btn-secondary"><Download className="inline w-4 h-4 mr-1 text-accent-ink" />Export</button><button disabled={importing} onClick={() => inputRef.current?.click()} className="btn-primary"><Upload className="inline w-4 h-4 mr-1" />Import</button></div>
              <input ref={inputRef} type="file" accept="application/json,.json" onChange={importFile} className="hidden" />
            </SettingsSection>

            {extra}

            <SettingsSection id="feedback-rewards" title="Feedback &amp; rewards">
              <Toggle label="Vibration" hint={supportsSwitchTap()
                ? 'A light tap on supported iPhones when you press Log set, +/− or a tab. This confirms your tap only. Use Sounds for rest alerts.'
                : canVibrate() ? 'Vibrate on set saves, records and rest alerts.' : 'Unavailable in this browser.'} checked={profile.hapticsEnabled ?? true} onChange={(hapticsEnabled) => { onUpdateProfile({ ...profile, hapticsEnabled }); if (hapticsEnabled) window.setTimeout(() => haptic('pr'), 50); }} />
              <Toggle label="Sounds" hint="Short chimes for PRs, finishing, and rest end." checked={profile.soundEnabled ?? true} onChange={(soundEnabled) => { onUpdateProfile({ ...profile, soundEnabled }); if (soundEnabled) window.setTimeout(() => feedback('badge'), 50); }} />
              {wakeLockSupported() && <Toggle label="Keep screen on during workouts" hint="Stops the phone from locking between sets. Turns itself off when you finish." checked={profile.keepScreenOn ?? true} onChange={(keepScreenOn) => onUpdateProfile({ ...profile, keepScreenOn })} />}
              <Toggle label="Large gym mode" hint="Bigger numbers and buttons when logging a set, easier to read and tap mid-lift." checked={profile.largeGymMode ?? false} onChange={(largeGymMode) => onUpdateProfile({ ...profile, largeGymMode })} />
              <Toggle label="Focus mode" hint="Show one set at a time and advance after it saves. Switch views anytime in a workout." checked={profile.workoutView === 'focus'} onChange={focus => onUpdateProfile({ ...profile, workoutView: focus ? 'focus' : 'full' })} />
              <Toggle label="Auto-advance in Full view" hint="Scroll to the next set after logging. Focus mode always advances." checked={profile.autoAdvanceFull ?? false} onChange={autoAdvanceFull => onUpdateProfile({ ...profile, autoAdvanceFull })} />
              <Toggle label="Auto-start rest timer" hint="Set seconds per exercise in the rest timer. Supersets rest after both moves." checked={profile.autoStartRest ?? false} onChange={(autoStartRest) => onUpdateProfile({ ...profile, autoStartRest })} />
              <div>
                {supportsSwitchTap() && <div className="mb-3 space-y-1">
                  <TapButton className="btn-secondary w-full" disabled={profile.hapticsEnabled === false}
                    onClick={() => setTapCount(n => n + 1)}>Test iPhone tap</TapButton>
                  <p role="status" className="text-xs text-muted">{profile.hapticsEnabled === false
                    ? 'Turn on Vibration to test.' : tapCount ? 'Taps received · ' + tapCount + '. Only you can tell if the phone ticked.' : 'Tap to try a single tick without logging a set.'}</p>
                </div>}
                <p className="text-sm font-medium text-muted mb-1">Preview</p>
                <div className="grid grid-cols-4 gap-2">
                  {([['setLogged', 'Set'], ['pr', 'PR'], ['finish', 'Finish'], ['timerEnd', 'Rest end']] as const).map(([kind, label]) => (
                    <TapButton key={kind} onClick={() => feedback(kind)} className="min-h-11 bg-sunk border border-line rounded-xl text-xs font-bold active:scale-[0.98] transition">{label}</TapButton>
                  ))}
                </div>
              </div>
            </SettingsSection>

            <SettingsSection id="avatar-flair" title="Avatar flair">
              <FlairPicker profile={profile} onUpdateProfile={onUpdateProfile} level={level} />
            </SettingsSection>
          </div>
        </div>
      </SettingsSections>
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="w-full flex items-center justify-between gap-3 text-left min-h-12">
      <span className="min-w-0">
        <strong className="block text-sm text-ink">{label}</strong>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
      <span className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-sunk border border-line'}`}>
        <span className={`absolute top-0.5 h-6 w-6 rounded-full transition-all ${checked ? 'bg-on-accent left-[22px]' : 'bg-muted left-0.5'}`} />
      </span>
    </button>
  );
}

const COLOR_NAMES: Record<string, string> = { accent: 'Accent', violet: 'Violet', cobalt: 'Cobalt', ok: 'Forest', gold: 'Ochre', ink: 'Ink', clay: 'Clay', teal: 'Teal' };

function AvatarEditor({ profile, onUpdateProfile }: { profile: UserProfile; onUpdateProfile: SettingsTabProps['onUpdateProfile'] }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(profile);
  latest.current = profile;
  const color = profile.avatar?.color ?? defaultAvatarColor(profile);

  const pick = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const { photo, thumb } = await fileToAvatar(file);
      const current = latest.current;
      if (current.id !== profile.id) return;
      if (!await onUpdateProfile({ ...current, avatar: { ...current.avatar, photo, thumb } })) throw new Error('Could not save the photo. Try again.');
      setMessage({ text: 'Photo saved on this device.' });
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  const removePhoto = async () => {
    setBusy(true);
    const { photo: _photo, thumb: _thumb, ...rest } = profile.avatar ?? {};
    const saved = await onUpdateProfile({ ...profile, avatar: rest });
    setBusy(false);
    setMessage(saved ? { text: 'Photo removed.' } : { text: 'Could not remove the photo. Try again.', error: true });
  };

  return (
    <div>
      <p className="eyebrow">Profile picture</p>
      <div className="mt-2 flex items-center gap-4">
        <Avatar profile={profile} size={72} />
        <div className="flex flex-col items-start gap-1">
          <button type="button" disabled={busy} onClick={() => inputRef.current?.click()} className="btn-secondary min-h-11">{profile.avatar?.photo ? 'Change photo' : 'Add photo'}</button>
          {profile.avatar?.photo && <button type="button" disabled={busy} onClick={removePhoto} className="min-h-11 px-1 text-sm font-bold text-bad">Remove photo</button>}
        </div>
        <input ref={inputRef} type="file" accept="image/*" onChange={pick} className="hidden" aria-label="Choose a profile photo" />
      </div>
      <div className="mt-3" role="radiogroup" aria-label="Profile color">
        <p className="text-xs text-muted">Color for the initial{profile.avatar?.photo ? ' (shown if you remove the photo)' : ''}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {/* The theme accent is already offered as violet or cobalt, so only show it for the vermilion theme (or if it was chosen before). */}
          {AVATAR_COLORS.filter((item) => item !== 'accent' || themeForProfile(profile) === 'vermilion' || color === 'accent').map((item) => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={color === item}
              aria-label={COLOR_NAMES[item]}
              onClick={() => onUpdateProfile({ ...profile, avatar: { ...profile.avatar, color: item } })}
              className={`h-11 w-11 rounded-full ${AVATAR_TILE[item]} ${color === item ? 'ring-2 ring-offset-2 ring-offset-surface ring-ink' : ''}`}
            />
          ))}
        </div>
      </div>
      <p role="status" className={`mt-2 text-xs ${message?.error ? 'text-bad' : 'text-muted'}`}>{message?.text ?? ''}</p>
    </div>
  );
}

function ThemePicker({ profile, onUpdateProfile, level }: { profile: UserProfile; onUpdateProfile: (profile: UserProfile) => void; level: number }) {
  const current = themeForProfile(profile);
  return (
    <div>
      <p className="text-sm text-muted">Color theme</p>
      <div className="accent-options" role="radiogroup" aria-label="Color theme">
        {COLOR_THEMES.map((theme) => {
          const locked = !themeUnlocked(theme, level);
          const selected = current === theme;
          const palette = THEMES[theme];
          return (
            <button
              key={theme}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={locked}
              onClick={() => onUpdateProfile({ ...profile, colorTheme: theme })}
            >
              <span
                aria-hidden
                className="accent-preview"
                style={{ '--swatch': palette.accent, '--swatch-dark': palette.darkAccent } as React.CSSProperties}
              >
                {selected && <Check size={17} strokeWidth={3} />}
              </span>
              {palette.label}
              {locked && <span className="text-xs text-muted">Level {THEME_UNLOCK_LEVEL[theme]}</span>}
            </button>
          );
        })}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 appearance-fields">
        <label className="text-sm font-medium text-muted">Brightness<select value={profile.appearanceMode ?? 'system'} onChange={(event) => onUpdateProfile({ ...profile, appearanceMode: event.target.value as UserProfile['appearanceMode'] })} className="field mt-1 normal-case"><option value="system">Follow device</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
        <label className="text-sm font-medium text-muted">Seasonal pack<select value={profile.seasonalTheme ?? 'none'} onChange={(event) => onUpdateProfile({ ...profile, seasonalTheme: event.target.value as UserProfile['seasonalTheme'] })} className="field mt-1 normal-case"><option value="none">Off</option><option value="halloween">Halloween</option><option value="winter">Winter holidays</option><option value="valentine">Valentine&apos;s</option></select></label>
      </div>
      <p className="mt-2 text-xs text-muted">{profile.seasonalTheme && profile.seasonalTheme !== 'none' ? 'Turn off the seasonal pack to use your chosen accent.' : 'Choose a seasonal pack to temporarily override your accent.'}</p>
    </div>
  );
}

function BirthdaySettings({ profile, onUpdateProfile }: { profile: UserProfile; onUpdateProfile: (profile: UserProfile) => void }) {
  return (
    <div>
      <p className="eyebrow">Birthday Gains</p>
      <p className="mt-1 text-xs text-muted">Month and day stay on this device and are never shared.</p>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label className="text-sm font-medium text-muted">Month<select value={profile.birthdayMonth ?? ''} onChange={(event) => onUpdateProfile({ ...profile, birthdayMonth: event.target.value ? Number(event.target.value) : undefined })} className="field mt-1 normal-case"><option value="">Not set</option>{Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={index + 1}>{new Date(2024, index, 1).toLocaleDateString(undefined, { month: 'long' })}</option>)}</select></label>
        <label className="text-sm font-medium text-muted">Day<input type="number" min={1} max={31} value={profile.birthdayDay ?? ''} onChange={(event) => onUpdateProfile({ ...profile, birthdayDay: event.target.value ? Math.max(1, Math.min(31, Number(event.target.value))) : undefined })} className="field mt-1 normal-case" /></label>
      </div>
    </div>
  );
}

function FlairPicker({ profile, onUpdateProfile, level }: { profile: UserProfile; onUpdateProfile: (profile: UserProfile) => void; level: number }) {
  const next = PERK_UNLOCKS.find((perk) => perk.level > level);
  const badgeIds = (profile.unlockedBadges ?? []).map((badge) => badge.id);
  return (
    <div>
      <p className="text-sm text-muted">Level {level}</p>
      <div className="mt-2 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Avatar flair">
        {[{ id: '', label: 'None', level: 1, badge: undefined as string | undefined }, ...FLAIRS.filter((item) => !item.debuff)].map((flair) => {
          const locked = flair.id !== '' && !flairUnlocked(flair as (typeof FLAIRS)[number], level, badgeIds);
          const selected = (profile.flair ?? '') === flair.id;
          return (
            <button
              key={flair.id || 'none'}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={locked}
              onClick={() => onUpdateProfile({ ...profile, flair: flair.id || undefined })}
              className={`flex min-h-14 flex-col items-center justify-center rounded-xl border px-2 py-2 text-sm font-bold disabled:opacity-50 ${selected ? 'border-accent bg-accent/10 text-accent-ink' : 'border-line bg-surface text-ink'}`}
            >
              {flair.label}
              {locked && <span className="text-xs font-normal text-muted">{flair.badge ? 'Earn the badge' : `Level ${flair.level}`}</span>}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-muted">{next ? `Level ${next.level} · ${next.text}. ` : ''}Taunts for your partner unlock at level {TAUNT_LEVEL}, with sharper ones as you climb. Level up by training.</p>
    </div>
  );
}

const DAY_NAMES = ['Day 1 · Squat', 'Day 2 · Bench', 'Day 3 · Back Squat / Deadlift', 'Day 4 · Military Press'];

function TrainingDays({ profile, onUpdateProfile }: { profile: UserProfile; onUpdateProfile: (profile: UserProfile) => void }) {
  const schedule = profile.schedule ?? defaultSchedule(profile);
  const days = normalizeDays(schedule.days);
  const choose = (index: number, weekday: number) => {
    const next = [...days];
    const clash = next.indexOf(weekday);
    if (clash >= 0 && clash !== index) next[clash] = next[index]; // keep the four days distinct by swapping
    next[index] = weekday;
    onUpdateProfile({ ...profile, schedule: withTrainingDays(schedule, next) });
  };
  return (
    <div>
      <p className="mt-1 text-xs text-muted">Choose a weekday for each session. Drag a workout in Program to move it just once.</p>
      {Object.keys(schedule.moves).length > 0 && <p className="mt-1 text-xs text-muted">Moved workouts keep their dates. After changing weekdays, realign to apply them to all unfinished workouts.</p>}
      <div className="mt-2 grid grid-cols-1 gap-2">
        {DAY_NAMES.map((name, index) => (
          <label key={name} className="flex items-center justify-between gap-3 text-sm font-bold text-ink">
            <span>{name}</span>
            <select value={days[index]} onChange={(event) => choose(index, Number(event.target.value))} className="field w-32 shrink-0 text-sm" aria-label={`${name} weekday`}>
              {WEEKDAY_LABELS.map((label, weekday) => <option key={label} value={weekday}>{label}</option>)}
            </select>
          </label>
        ))}
      </div>
    </div>
  );
}
