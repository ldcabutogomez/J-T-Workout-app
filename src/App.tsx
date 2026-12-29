import { SwitchTaps, TapButton } from './components/TapButton';
import './companion.css';
import { clearCorner } from './components/Corner';
import type { EquipmentPreferences } from './engine/equipment';
import { pairExercises } from './engine/supersets';
import { Brand } from './components/Brand';
import { ScheduleRecovery } from './components/ScheduleRecovery';
import { type AccessoryChange, updatePlans } from './program/lowerAccessories';
import { configureAccessory } from './engine/sessionEngine';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CustomWorkoutTemplate, RunSession, UserProfile, WorkoutSession } from './types';
import { dbService } from './storage/db';
import { applyPendingNotes, clearAllPendingNotes, hasPendingNotes, reconcilePendingNotes, subscribeNotes } from './lib/pendingNotes';
import { useUnloggedInput } from './lib/usePendingInput';
import { useWorkoutDraft } from './lib/useWorkoutDraft';
import { DraftSaveError } from './components/DraftSaveError';
import { getDayPrescription } from './engine/jnt2Engine';
import {
  chooseBackoffLoad,
  createWorkoutSession,
  finalizeSession,
  logSet,
  makeSkippedSession,
  addExtraExercise,
  addExtraSet,
  removeExtraSet,
  removeExtraExercise,
  swapExercise,
  clearSuggestedLoads,
  undoSet,
} from './engine/sessionEngine';
import { findAllComparableResults, generateSessionEncouragement, isVerifiedCycleComplete } from './engine/encouragement';
import { exerciseNameFor, lowerSwapId, swapKey } from './program/swapOptions';
import { BADGES, computeHighlights, computeStreak, deriveHighlights, evaluateBadges, evaluateDuoBadges, newlyUnlocked } from './engine/achievements';
import { levelBadges, levelFor } from './engine/xp';
import { batteryDebuff } from './engine/debuff';
import { useWakeLock } from './lib/wakeLock';
import { AppPrompts } from './components/AppPrompts';
import { findTopSet, programExercises, requiredExercises } from './engine/extras';
import { NewCycleFlow } from './components/NewCycleFlow';
import { historyForCycle, profileCycleId } from './engine/cycles';
import { Onboarding } from './components/Onboarding';
import { StorageRecovery } from './components/StorageRecovery';
import { exportTextFile } from './lib/exportFile';
import { backupDue, lastBackupAt, recordBackup, snoozeBackupNudge } from './lib/backupStatus';
import { UpdateCard } from './components/UpdateCard';
import { useAppUpdate } from './lib/appUpdate';
import { ACTIVITY_PREVIEW, useMockCommunity } from './dev/mockCommunity';
import { NotificationsPanel } from './components/NotificationsPanel';
import { disablePush, notifyPartner } from './sync/push';
import { usePartnerPush } from './sync/usePartnerPush';
import { CompletionReceipt, type Receipt } from './components/CompletionReceipt';
import { clearPendingActivity, cancelDeletedActivity } from './sync/activityDelivery';
import { queueWorkoutAlert } from './sync/workoutAlerts';
import { TAUNT_COOLDOWN_MS, TAUNT_FRESH_MS, TAUNT_LEVEL, perksBetween, tauntText, tauntUnlocked, BATTERY_FLAIR } from './lib/perks';
import { haptic, installTapHaptics, setFeedbackPrefs } from './lib/feedback';
import { feedback } from './lib/feedback';
import { exerciseDoneKey, hasDelivered, markDelivered, pickPrimaryCelebration, prRewardKey } from './lib/rewards';
import { TogetherTab, type SyncStatus } from './components/TogetherTab';
import { ActivityTab } from './components/ActivityTab';
import { useCommunity } from './sync/useCommunity';
import type { PublishItem } from './sync/community';
import { runActivity, workoutActivity } from './engine/activity';
import { currentPlan } from './engine/partnerPlan';
import { freshProgress } from './engine/livePartner';
import { composeBoard, snapshotWithLive, snapshotFromHistory, weekKey, type PartnerSnapshot } from './engine/leaderboard';
import { completedSetCount, plannedSetCount, meetsGoal, sessionCredit, validCompleted, weekStart } from './engine/sessionValidity';
import { realignCalendar, rollMissed, rollOne } from './engine/rollover';
import { dayLabel, markRollover, defaultSchedule, doneSlots, fromDateKey, missedCount, mondayOf, moveWorkout, nextWorkout, positionAfter, slotDate, todayKey, weekAgenda, weeksBehind, withTrainingDays, type NextWorkout, type Slot } from './engine/schedule';
import { TrainingCalendar } from './components/TrainingCalendar';
import { WeekStrip } from './components/WeekStrip';
import { MoveSheet } from './components/MoveSheet';
import { pairingMatches, sendPlanNotice, fitPartnerPhoto, readPartnerPlan, clearPairing, describeKey, generatePairCode, getDeviceId, loadPairing, normalizePairCode, pullSnapshots, pushSnapshot, readCloudConfig, savePairing, saveSyncProfile, testConnection } from './sync/cloud';
import { clearPendingLoads, clearPendingSetEdits, clearAllPendingSetEdits, hasPendingSetEdits } from './lib/pendingSetEdits';
import { useWallpaper } from './lib/useWallpaper';
import { recapProgression } from './engine/recap';
import { revealSetting } from './components/SettingsSections';
import { TrainTogether, committedRotation, useRotation } from './components/LivePartner';
import { TodayTab } from './components/TodayTab';
import { ProgramTab } from './components/ProgramTab';
import { ProgressTab, type HistoryView } from './components/ProgressTab';
import { clearCornerDevices } from './lib/cornerDirect';
import { useCorner } from './components/CornerSync';
import { SettingsTab } from './components/SettingsTab';
import { VerificationTab } from './components/VerificationTab';
import { automaticRestSeconds, validRestSeconds } from './engine/smartRest';
import { RestTimer, type RestRequest } from './components/RestTimer';
import { ToastStack, type ToastItem } from './components/Toast';
import { WorkoutSummary, type WorkoutSummaryData } from './components/WorkoutSummary';
import { PWAInstallButton } from './components/PWAInstallButton';
import { MobileInstallGate } from './components/MobileInstallGate';
import { FirstRun } from './components/FirstRun';
import { isMobileBrowser } from './lib/installMode';
import { RunLogSheet, type ManualRunInput } from './components/RunLogSheet';
import { newRunId, preferredRunUnit } from './engine/runs';
import { Avatar } from './components/Avatar';
import { WhoUsesPhone } from './components/WhoUsesPhone';
import { GenderPrompt } from './components/GenderPrompt';
import { clearLock, readLock, resolveLock, writeLock } from './lib/lock';
import { nudgeMessage, postWorkoutMessage, todayCandidates, type NudgeKind } from './engine/coach';
import { loadSeen, markSeen } from './lib/coachSeen';
import { applyAppearance, defaultThemeForId, themeForProfile } from './lib/theme';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PausedWorkout } from './components/PausedWorkout';
import { isWorkoutPaused, stopWorkoutTimer, toggleWorkoutTimer } from './lib/workoutTimer';
import { createCustomWorkoutSession } from './engine/customWorkouts';
import { CustomWorkouts } from './components/CustomWorkouts';
import { Activity as ActivityIcon, CalendarDays, SunMedium, Settings, BookOpen, ChartNoAxesCombined, Users } from 'lucide-react';

/** Coach messages are remembered per cycle, so a phase milestone can be celebrated again in the next run. */
const coachKey = (profile: UserProfile) => (profileCycleId(profile) === 'c1' ? profile.id : `${profile.id}:${profileCycleId(profile)}`);

type Tab = 'today' | 'program' | 'progress' | 'activity' | 'together' | 'settings' | 'verify';

export default function App() {
  const [tab, setTab] = useState<Tab>('today');
  const historyView = useRef<HistoryView | null>(null);
  // A post to scroll to and open in Activity. `n` changes on every request so the same post can be opened again.
  const [activityFocus, setActivityFocus] = useState<{ id: string; n: number } | null>(null);
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [lockedId, setLockedId] = useState<string | null>(() => readLock());
  const workout = useWorkoutDraft();
  const pendingNotes = React.useSyncExternalStore(subscribeNotes,
    () => !!workout.activeSession && hasPendingNotes(workout.activeSession));
  const hasInput = useUnloggedInput(workout.activeSession) || pendingNotes;
  const { activeSession, latest: activeSessionRef, save: persistActive } = workout;
  const [history, setHistory] = useState<WorkoutSession[]>([]);
  const [runs, setRuns] = useState<RunSession[]>([]);
  const [runLogOpen, setRunLogOpen] = useState(false);
  const cloudConfig = useMemo(() => readCloudConfig(), []);
  const deviceId = useMemo(() => getDeviceId(), []);
  const [pairing, setPairing] = useState(() => loadPairing());
  const [remote, setRemote] = useState<PartnerSnapshot[]>([]);
  // Storage that cannot be opened gets a recovery screen, not an endless "Loading…". `initAttempt` re-runs the open.
  const [needsRepair, setNeedsRepair] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [initAttempt, setInitAttempt] = useState(0);
  // A phone with no profiles shows the setup wizard; `profilesLoaded` tells "none yet" apart from "still loading".
  const [profilesLoaded, setProfilesLoaded] = useState(false);
  const [addingProfile, setAddingProfile] = useState(false);
  const [onboardingStarted, setOnboardingStarted] = useState(false);
  const [newCycleOpen, setNewCycleOpen] = useState(false);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [canUndoImport, setCanUndoImport] = useState(false);
  const [backupAt, setBackupAt] = useState<number | null>(() => lastBackupAt());
  const [backupNudgeHidden, setBackupNudgeHidden] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({ state: 'idle' });
  const syncing = useRef(false);
  const syncPending = useRef(false);
  const syncFailures = useRef(0);
  const [coachTick, setCoachTick] = useState(0);
  const [today, setToday] = useState(() => todayKey());
  const [moveSlot, setMoveSlot] = useState<Slot | null>(null);
  const [historyReady, setHistoryReady] = useState(false);
  const [connection, setConnection] = useState<{ state: 'idle' | 'testing' | 'ok' | 'error'; message?: string }>({ state: 'idle' });
  const [partnerHistory, setPartnerHistory] = useState<Record<string, WorkoutSession[]> | null>(null);
  const [banner, setBanner] = useState<{ text: string; error?: boolean } | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [lastReceipt, setLastReceipt] = useState<Receipt | null>(null);
  const [summary, setSummary] = useState<WorkoutSummaryData | null>(null);
  const paused = isWorkoutPaused(activeSession);
  const remainingRest = useRef<() => number>(null);
  const [restMount, setRestMount] = useState<HTMLDivElement | null>(null);
  const [restSlotId, setRestSlotId] = useState<string>();
  const [restRequest, setRestRequest] = useState<RestRequest | null>(null);
  const toastId = useRef(0);

  // Whose phone this is. With no valid lock the chooser shows and no profile is open.
  const lock = useMemo(() => (profiles.length ? resolveLock(profiles.map((item) => item.id), lockedId) : null), [profiles, lockedId]);
  const profile = useMemo(
    () => (lock?.state === 'locked' ? profiles.find((item) => item.id === lock.id) ?? null : null),
    [profiles, lock],
  );

  React.useLayoutEffect(() => {
    if (historyView.current?.owner !== profile?.id) historyView.current = null;
    window.scrollTo(0, tab === 'progress' ? historyView.current?.scrollY ?? 0 : 0);
  }, [tab, profile?.id]);

  useWallpaper(profile?.wallpaper);
  const [controlTarget, setControlTarget] = useState<HTMLDivElement | null>(null);
  const cornerPanel = useCorner(profile, history, runs, historyReady);

  const showBanner = (text: string, error = false) => {
    setBanner({ text, error });
    window.setTimeout(() => setBanner(null), error ? 7000 : 4500);
  };

  const showToast = (text: string, tone: ToastItem['tone'] = 'default') => {
    const id = ++toastId.current;
    setToasts((items) => [...items, { id, text, tone }].slice(-2));
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 3200);
  };

  useEffect(() => {
    if (!profile) return;
    // A phone with exactly one profile has nothing to choose, so it locks to it.
    if (readLock() !== profile.id && profiles.length === 1) writeLock(profile.id);
  }, [profile?.id, profiles.length]);

  useEffect(() => {
    if (!profile) return;
    const apply = () => applyAppearance(profile);
    apply();
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener('change', apply);
    return () => media?.removeEventListener('change', apply);
  }, [profile?.id, profile?.colorTheme, profile?.appearanceMode, profile?.seasonalTheme, profile?.wallpaper]);

  useEffect(() => {
    if (!profile?.birthdayMonth || !profile.birthdayDay) return;
    const date = new Date();
    const year = date.getFullYear();
    if (date.getMonth() + 1 !== profile.birthdayMonth || date.getDate() !== profile.birthdayDay || profile.lastBirthdayCelebrationYear === year) return;
    const hasBadge = profile.unlockedBadges?.some((badge) => badge.id === 'birthday_gains');
    const updated: UserProfile = {
      ...profile,
      lastBirthdayCelebrationYear: year,
      unlockedBadges: hasBadge ? profile.unlockedBadges : [...(profile.unlockedBadges ?? []), { id: 'birthday_gains', unlockedAt: Date.now() }],
    };
    void dbService.saveProfile(updated, profile).then(committed => {
      setProfiles((items) => items.map((item) => item.id === committed.id ? committed : item));
      feedback('badge');
      showToast(`Happy birthday, ${updated.name}! Birthday Gains unlocked.`, 'pr');
    }).catch(error => showBanner((error as Error).message, true));
  }, [profile?.id, profile?.birthdayMonth, profile?.birthdayDay, profile?.lastBirthdayCelebrationYear]);

  useEffect(() => installTapHaptics(), []);

  useEffect(() => {
    setFeedbackPrefs({
      haptics: profile?.hapticsEnabled ?? true,
      sound: profile?.soundEnabled ?? true,
    });
  }, [profile?.hapticsEnabled, profile?.soundEnabled]);

  useEffect(() => {
    setInitError(null);
    setNeedsRepair(false);
    void (async () => {
      try {
        await dbService.init();
        // Ask the browser not to evict this data when the phone is short on space. Best effort; it can say no.
        try {
          if (navigator.storage?.persist) await navigator.storage.persist();
          if (navigator.storage?.persisted) setPersisted(await navigator.storage.persisted());
        } catch { /* unsupported */ }
        let stored = await dbService.getProfiles();
        if (!stored.length && await dbService.hasLocalRecords()) {
          setNeedsRepair(true);
          throw new Error('Local records were found, but no readable lifter profile could be opened.');
        }
        const aside = dbService.unreadableProfiles;
        if (aside > 0) showBanner(`${aside} unreadable profile${aside === 1 ? ' was' : 's were'} set aside. Your other data is fine.`, true);
        // One-time rename of the old placeholder names; any name the user chose is left alone.
        const renames: Record<string, [string, string]> = { 'partner-1': ['Partner 1', 'Lauren'], 'partner-2': ['Partner 2', 'Luis'] };
        stored = await Promise.all(stored.map(async (item) => {
          const [oldName, newName] = renames[item.id] ?? [];
          if (!oldName || item.name !== oldName) return item;
          const renamed = { ...item, name: newName };
          return dbService.saveProfile(renamed, item);
        }));
        // One-time: give every profile a calendar, placed so its current training week is this calendar week.
        stored = await Promise.all(stored.map(async (item) => {
          if (item.schedule) return item;
          const past = await dbService.getSessionHistory(item.id, false);
          const withSchedule = { ...item, schedule: defaultSchedule(item, Date.now(), past) };
          return dbService.saveProfile(withSchedule, item);
        }));
        setProfiles(stored);
        setProfilesLoaded(true);
      } catch (error) {
        setInitError((error as Error).message || 'The local database could not be opened.');
      }
    })();
  }, [initAttempt]);

  useEffect(() => {
    workout.adopt(null);
    setHistoryReady(false);
    if (!profile) return;
    let cancelled = false;
    setHistory([]);
    setRuns([]);
    void (async () => {
      try {
        const [active, records, runRecords] = await Promise.all([
          dbService.getActiveSession(profile.id),
          dbService.getSessionHistory(profile.id, true),
          dbService.getRunHistory(profile.id),
        ]);
        if (cancelled) return;
        workout.adopt(active);
        setHistory(records);
        setRuns(runRecords);
        setHistoryReady(true);
      } catch (error) {
        if (!cancelled) setInitError((error as Error).message || 'Could not load the saved workout.');
      }
    })();
    return () => { cancelled = true; };
  }, [profile?.id, initAttempt]);

  // Partner stats are read-only and rebuilt whenever the Together tab opens or the active history changes.
  useEffect(() => {
    if (tab !== 'together' || !profiles.length) return;
    let cancelled = false;
    void (async () => {
      try {
        const entries = await Promise.all(profiles.filter((item) => item.id === profile?.id).map(async (item) => [item.id, await dbService.getSessionHistory(item.id, false)] as const));
        if (!cancelled) setPartnerHistory(Object.fromEntries(entries));
      } catch (error) {
        if (!cancelled) showBanner((error as Error).message, true);
      }
    })();
    return () => { cancelled = true; };
  }, [tab, profiles, history]);

  // This phone's lifter is who it is locked to, so syncing never disagrees with the profile in use.
  const meId = profile?.id ?? null;
  const pairingCode = pairing.profileId === meId ? pairing.code : null;
  const paired = Boolean(cloudConfig && pairingCode && meId);
  const partnerPush = usePartnerPush(cloudConfig, pairingCode, deviceId, profile);
  const canAlternate = paired && profile?.shareLive !== false;
  const rotation = useRotation(activeSession, canAlternate, remote[0]);
  const live = { code: pairingCode, meId, slot: restSlotId, partner: remote[0] };
  const latest = useRef(live);
  latest.current = live;
  const pullSequence = useRef(0);

  const partnerRequests = useRef(new AbortController());
  const cachedSnapshot = useRef<{ key: string; value: PartnerSnapshot } | null>(null);
  const invalidatePartner = () => {
    partnerRequests.current.abort();
    partnerRequests.current = new AbortController();
    pullSequence.current++;
    syncPending.current = false;
    syncFailures.current = 0;
    cachedSnapshot.current = null;
  };

  // Storage events cover other tabs. Also validate synchronously on every
  // request because a suspended page may resume before its events arrive.
  useEffect(() => {
    const check = () => {
      if (!meId) return; // During startup the stored lock can resolve before the profile list.
      const stored = readLock() === meId ? loadPairing() : { code: null, profileId: null };
      if (stored.code === pairing.code && stored.profileId === pairing.profileId) return;
      invalidatePartner();
      setPairing(stored);
      setRemote([]);
      setSyncStatus({ state: 'idle' });
    };
    check();
    window.addEventListener('storage', check);
    window.addEventListener('pageshow', check);
    return () => {
      window.removeEventListener('storage', check);
      window.removeEventListener('pageshow', check);
      invalidatePartner();
    };
  }, [pairing.code, pairing.profileId, lockedId, meId]);

  const receiveSnapshots = (rows: PartnerSnapshot[]) => {
    const others = rows.filter(item => item.deviceId !== deviceId);
    setRemote(previous => JSON.stringify(previous) === JSON.stringify(others) ? previous : others);
    return others.length;
  };

  /** Re-read the committed draft and consent under the device's publish lock.
   * An inactive tab must neither overwrite a newer set nor revive a closed link. */
  const syncNow = async () => {
    const { code, meId: me } = latest.current;
    const { signal } = partnerRequests.current;
    const current = () => !!me && !!code && !signal.aborted && latest.current.code === code && latest.current.meId === me &&
      readLock() === me && pairingMatches(code, me);
    if (!cloudConfig || !code || !me || !current()) return;
    if (syncing.current) { syncPending.current = true; return; }
    syncing.current = true;
    setSyncStatus((prev) => ({ ...prev, state: 'syncing' }));
    try {
      const publish = async () => {
        if (!current()) return;
        const revision = dbService.getRevision();
        const [mine, draft] = await Promise.all([dbService.getProfile(me), dbService.getActiveSession(me)]);
        if (!current()) return;
        if (!mine || mine.id !== me) throw new Error('Check the linked profile on this phone.');
        const now = Date.now();
        const readPlan = () => {
          const stored = readPartnerPlan(code, me);
          return stored && currentPlan(stored, Date.now());
        };
        const pair = readPlan();
        const key = JSON.stringify([code, mine, todayKey(now), pair, dbService.getHistoryRevision()]);
        const cached = cachedSnapshot.current;
        const base = cached?.key === key ? cached.value
          : snapshotFromHistory(mine, await dbService.getSessionHistory(me, false), now, deviceId, { pair });
        if (!current()) return;
        cachedSnapshot.current = { key, value: base };
        if (revision !== dbService.getRevision()) { syncPending.current = true; return; }
        const slot = JSON.stringify(draft) === JSON.stringify(workout.committed.current) ? latest.current.slot : undefined;
        const turn = mine.shareLive !== false ? committedRotation(draft, freshProgress(latest.current.partner?.progress, now)?.rotation) : undefined;
        const rotation = localStorage.getItem('jnt2_train_together');
        const snapshot = await fitPartnerPhoto(snapshotWithLive(base, mine, now, { activeSession: draft, slot, ...turn }), mine);
        if (!current()) return;
        if (revision !== dbService.getRevision() || JSON.stringify(pair) !== JSON.stringify(readPlan()) ||
            rotation !== localStorage.getItem('jnt2_train_together')) {
          syncPending.current = true;
          return;
        }
        if (snapshot.taunt && now - snapshot.taunt.at > TAUNT_FRESH_MS) delete snapshot.taunt;
        await pushSnapshot(cloudConfig, code, snapshot, fetch, signal);
        if (!current()) return;
        void sendPlanNotice(cloudConfig, code, me, deviceId, snapshot.pair, fetch, signal);
        return snapshot;
      };
      const snapshot = navigator.locks
        ? await navigator.locks.request('jnt2-partner-publish', { signal }, publish) : await publish();
      if (!snapshot || !current()) return;
      const now = snapshot.updatedAt;
      const lastPushed = { volumeLb: snapshot.volumeLb, sessions: snapshot.sessionsCompleted, partial: snapshot.partialSessions ?? 0, weekCount: snapshot.weekly[weekKey(weekStart(now))] ?? 0 };
      setSyncStatus((prev) => ({ ...prev, lastPushAt: now, lastPushed }));
      pullSequence.current++;
      const all = await pullSnapshots(cloudConfig, code, fetch, signal);
      if (!current()) return;
      const remoteCount = receiveSnapshots(all);
      syncFailures.current = 0;
      setSyncStatus({ state: 'ok', at: Date.now(), lastPushAt: now, lastPullAt: Date.now(), remoteCount, lastPushed });
    } catch (error) {
      if (!current()) return;
      syncFailures.current += 1;
      const message = navigator.onLine === false ? 'Offline. Will retry when you are back online.'
        : (error as Error).name === 'TimeoutError' ? 'Partner sync timed out. Retrying with the latest save.' : (error as Error).message;
      setSyncStatus(prev => ({ ...prev, state: 'error', error: message }));
    } finally {
      syncing.current = false;
      // A sync requested during an upload always re-reads the latest local state.
      if (syncPending.current) { syncPending.current = false; window.setTimeout(() => void syncNow(), 0); }
    }
  };

  // Push after anything that changes this phone's stats (workout finished, badge earned, profile edited).
  useEffect(() => {
    if (!paired) return;
    const timer = window.setTimeout(() => void syncNow(), 1500);
    return () => window.clearTimeout(timer);
  }, [paired, pairing.code, meId, history, profiles]);

  // Only committed changes trigger handoffs. Coalesce nearby set and focus changes.
  const publishing = canAlternate && activeSession && !activeSession.isEditingCompleted && !activeSession.isDemo;
  const liveKey = publishing
    ? JSON.stringify([activeSession.sessionId, paused, restSlotId, rotation.joinedAt, rotation.handoff?.peerJoinedAt, rotation.handoff?.sequence,
      activeSession.exercises.map(row => [row.exerciseName, row.sets.length, row.sets.filter(set => set.completed).length])])
    : 'idle';
  const lastLive = useRef({ key: liveKey, at: 0 });
  useEffect(() => {
    if (!paired || profile?.shareLive === false) return;
    const previous = lastLive.current;
    if (previous.key === liveKey) return;
    const edge = previous.key === 'idle' || liveKey === 'idle';
    const wait = edge ? 800 : Math.max(350, 1000 - (Date.now() - previous.at));
    const timer = window.setTimeout(() => {
      lastLive.current = { key: liveKey, at: Date.now() };
      void syncNow();
    }, wait);
    return () => window.clearTimeout(timer);
  }, [liveKey, paired, profile?.shareLive]);

  // Refresh when the app returns to the foreground or the network comes back, and poll while the Together tab is open.
  useEffect(() => {
    if (!paired) return;
    const refresh = () => { if (document.visibilityState === 'visible') void syncNow(); };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    const delay = publishing ? paused ? 55_000 : 35_000 : tab === 'together' ? 60_000 : 0;
    const timer = delay ? window.setInterval(() => {
      if (navigator.onLine && !syncFailures.current) refresh();
    }, delay) : undefined;
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [paired, tab, publishing, paused]);

  // Lightweight pulls keep the other phone up to date without resending history
  // on every tick. Never replace the result of a newer sync or a different pair.
  useEffect(() => {
    if (!paired || !pairingCode || !cloudConfig || (tab !== 'together' && !rotation.joinedAt)) return;
    const { signal } = partnerRequests.current;
    const current = () => !!meId && !signal.aborted && latest.current.code === pairingCode && latest.current.meId === meId &&
      readLock() === meId && pairingMatches(pairingCode, meId);
    let stopped = false;
    let timer: number;
    let unchanged = 0;
    const poll = async () => {
      if (stopped || !current()) return;
      try {
        if (syncing.current || syncFailures.current || document.hidden || !navigator.onLine) return;
        const sequence = ++pullSequence.current;
        const rows = await pullSnapshots(cloudConfig, pairingCode, fetch, signal);
        if (stopped || sequence !== pullSequence.current || !current()) return;
        const peer = rows.find(item => item.deviceId !== deviceId);
        unchanged = JSON.stringify(peer) === JSON.stringify(latest.current.partner) ? unchanged + 1 : 0;
        receiveSnapshots(rows);
      } catch {
        if (!stopped && current() && !syncing.current) void syncNow();
      } finally {
        // Back off while waiting or idle. An active handoff restores the fast cadence.
        const peer = freshProgress(latest.current.partner?.progress, Date.now());
        const delay = !rotation.joinedAt ? 6_000 : paused || peer?.paused ? 8_000
          : !peer?.rotation || unchanged >= 3 ? 6_000 : 2_500;
        if (!stopped && current()) timer = window.setTimeout(poll, delay);
      }
    };
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); pullSequence.current++; };
  }, [paired, pairingCode, meId, tab, rotation.joinedAt, paused, cloudConfig, deviceId]);

  // Failed syncs recover without a manual button. Back off from 15 seconds to at most five minutes.
  useEffect(() => {
    if (!paired || syncStatus.state !== 'error' || navigator.onLine === false) return;
    const delay = Math.min(300_000, 15_000 * (2 ** Math.min(syncFailures.current - 1, 5)));
    const timer = window.setTimeout(() => void syncNow(), delay);
    return () => window.clearTimeout(timer);
  }, [paired, syncStatus.state, syncStatus.error]);

  const realCommunity = useCommunity(cloudConfig, profile ?? null, history, async () => (profile ? dbService.getSessionHistory(profile.id, false) : []), deviceId, paired ? remote : []);
  const mockCommunity = useMockCommunity();
  const community = ACTIVITY_PREVIEW ? mockCommunity : realCommunity;
  const delivery = community.delivery;
  useEffect(() => {
    setLastReceipt(null);
  }, [profile?.id, community.userId, activeSession?.sessionId]);
  useEffect(() => {
    const open = (search: string) => {
      const params = new URLSearchParams(search);
      if (activeSessionRef.current) return false;
      if (params.get('open') === 'together') { setTab('together'); return true; }
      if (params.get('open') !== 'activity') return false;
      setTab('activity');
      const post = params.get('post');
      if (post) setActivityFocus({ id: post, n: Date.now() });
      return true;
    };
    // Opened from a notification while the app was closed.
    if (open(location.search)) { try { window.history.replaceState(null, '', location.pathname); } catch { /* the query is harmless */ } }
    // Tapped while the app was already open.
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (data?.type !== 'open-url' || typeof data.url !== 'string') return;
      try { open(new URL(data.url).search); } catch { /* ignore a malformed link */ }
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, []);
  // Partner and community snapshots feed one board; a person in both appears once.
  const boardRemote = useMemo(() => {
    // One person, one row: skip community members that are you, or already arrive through partner sync, or appear twice
    // (the same profile signed in under two emails). Newest snapshot wins.
    const seen = new Set<string>([...remote.map((item) => item.profileId), ...(meId ? [meId] : [])]);
    const members = [...community.members].sort((a, b) => b.updatedAt - a.updatedAt).filter((item) => {
      if (seen.has(item.profileId)) return false;
      seen.add(item.profileId);
      return true;
    });
    return [...remote, ...members];
  }, [remote, community.members, meId]);

  const leaderboard = useMemo(() => {
    if (!partnerHistory) return null;
    // Your own row always comes from local history, so it shows right after a workout, paired or not.
    return composeBoard({ profiles, historyByProfile: partnerHistory, pairedProfileId: meId, remote: boardRemote, now: Date.now() });
    // `today` ticks at midnight and on resume, so "Trained today" rolls over to "yesterday" on its own.
  }, [profiles, partnerHistory, meId, boardRemote, today]);

  const appUpdate = useAppUpdate();
  useWakeLock(Boolean(activeSession) && !paused && profile?.keepScreenOn !== false);
  const openNotifications = () => {
    setTab('settings');
    window.setTimeout(() => revealSetting('notifications'), 150);
  };

  const battery = useMemo(() => (profile ? batteryDebuff(history, profile.weeklyGoalSessions ?? 4) : null), [history, profile?.weeklyGoalSessions]);
  const historyHighlights = useMemo(() => deriveHighlights(history), [history]);
  const myLevel = useMemo(() => (profile ? levelFor(history, profile, historyHighlights).level : 1), [history, profile, historyHighlights]);

  // A taunt is a canned line chosen on one phone and shown on the other, carried in the sync snapshot.
  const sendTaunt = (tauntId: number) => {
    if (!profile || myLevel < TAUNT_LEVEL || !tauntUnlocked(tauntId, myLevel)) return;
    const wait = (profile.taunt?.at ?? 0) + TAUNT_COOLDOWN_MS - Date.now();
    if (wait > 0) { showToast(`Easy, champ. Another taunt in ${Math.ceil(wait / 60_000)} min.`); return; }
    haptic('pr');
    if (pairingCode && pairingMatches(pairingCode, profile.id)) notifyPartner(cloudConfig, pairingCode, deviceId, 'taunt');
    void updateProfile({ ...profile, taunt: { id: tauntId, at: Date.now() } });
    showToast('Taunt sent');
  };

  useEffect(() => {
    if (!meId) return;
    for (const snapshot of remote) {
      const text = snapshot.taunt ? tauntText(snapshot.taunt.id) : undefined;
      if (!snapshot.taunt || text === undefined || Date.now() - snapshot.taunt.at > TAUNT_FRESH_MS) continue;
      const key = `jnt2_taunt_seen_${snapshot.deviceId}`;
      let seen = 0;
      try { seen = Number(localStorage.getItem(key)) || 0; } catch { /* a missed taunt is harmless */ }
      if (snapshot.taunt.at <= seen) continue;
      try { localStorage.setItem(key, String(snapshot.taunt.at)); } catch { /* shown again next time at worst */ }
      showToast(`${snapshot.name}: ${text}`, 'badge');
      feedback('badge');
    }
  }, [remote, meId]);

  // Duo badges are earned together, so they are judged from your row and your partner's on the board.
  useEffect(() => {
    if (!leaderboard || !profile) return;
    const side = (item: (typeof leaderboard.ranked)[number]) => ({
      lastSessionAt: item.lastSessionAt,
      goalMet: meetsGoal(item.weeklyCount, item.weeklyGoal),
      streakWeeks: item.streakWeeks,
    });
    const mine = leaderboard.ranked.find((item) => item.profileId === profile.id);
    const partners = leaderboard.ranked.filter((item) => item.profileId !== profile.id);
    if (!mine || !partners.length) return;
    const fresh = newlyUnlocked(evaluateDuoBadges(side(mine), partners.map(side)), profile.unlockedBadges);
    if (!fresh.length) return;
    const saved = { ...profile, unlockedBadges: [...(profile.unlockedBadges ?? []), ...fresh] };
    void dbService.saveProfile(saved, profile).then(committed => {
      setProfiles((items) => items.map((item) => (item.id === committed.id ? committed : item)));
      showToast(`Badge unlocked: ${BADGES.find((badge) => badge.id === fresh[0].id)?.name ?? 'Duo badge'}`);
      feedback('badge');
    }).catch(error => showBanner((error as Error).message, true));
  }, [leaderboard, profile?.id, profile?.unlockedBadges]);

  const detachPhone = () => {
    invalidatePartner();
    if (pairing.code && cloudConfig && partnerPush.configured) {
      void disablePush({ config: cloudConfig, code: pairing.code, deviceId }).catch(() =>
        showBanner('Phone unlinked locally. Could not remove its notification registration while offline.', true));
    }
    clearPairing();
  };

  const pairingUi = {
    configured: Boolean(cloudConfig),
    code: paired ? pairing.code : null,
    status: syncStatus,
    onCreate: () => {
      if (!meId) return;
      const code = generatePairCode();
      if (pairing.code && pairing.code !== code) detachPhone();
      savePairing(code, meId);
      setPairing({ code, profileId: meId });
      setRemote([]);
    },
    onJoin: (input: string) => {
      const code = normalizePairCode(input);
      if (!code) return 'That code does not look right. It is 10 letters and numbers.';
      if (!meId) return 'Choose who uses this phone first.';
      if (pairing.code && pairing.code !== code) detachPhone();
      savePairing(code, meId);
      setPairing({ code, profileId: meId });
      setRemote([]);
      return null;
    },
    onUnlink: () => {
      detachPhone();
      setPairing({ code: null, profileId: null });
      setRemote([]);
      setSyncStatus({ state: 'idle' });
    },
    diagnostics: cloudConfig ? {
      host: (() => { try { return new URL(cloudConfig.url).host; } catch { return cloudConfig.url; } })(),
      keyType: describeKey(cloudConfig.anonKey),
      deviceId,
      pairedAs: profile?.name ?? null,
      connection,
    } : undefined,
    onTestConnection: async () => {
      if (!cloudConfig) return;
      setConnection({ state: 'testing' });
      try {
        await testConnection(cloudConfig);
        setConnection({ state: 'ok', message: 'Connected. The server accepted the key and the sync functions respond.' });
      } catch (error) {
        setConnection({ state: 'error', message: (error as Error).message });
      }
    },
  };

  // The calendar: where each workout sits, and which one to do next.
  useEffect(() => {
    const refresh = () => setToday(todayKey());
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => { document.removeEventListener('visibilitychange', refresh); window.clearInterval(timer); };
  }, []);
  // The calendar, "next up" and missed counts only know the cycle in progress; earlier cycles stay in History.
  const cycleId = profile ? profileCycleId(profile) : 'c1';
  const cycleHistory = useMemo(() => historyForCycle(history, cycleId), [history, cycleId]);
  const schedule = useMemo(() => profile
    ? rollMissed(profile.schedule ?? defaultSchedule(profile), cycleHistory, today, history)
    : null, [profile, cycleHistory, today, history]);
  const nextSlot: NextWorkout | null = useMemo(() => {
    if (!profile || !schedule) return null;
    // Until history has loaded, trust the saved pointer so the screen never flashes Week 1.
    if (!historyReady) return profile.cycleCompleted ? null : { week: profile.currentWeek, day: profile.currentDay, date: today, reason: 'upcoming' };
    return nextWorkout(schedule, cycleHistory, today);
  }, [profile, schedule, cycleHistory, historyReady, today]);
  const missed = useMemo(() => (schedule && historyReady ? missedCount(schedule, cycleHistory, today) : 0), [schedule, cycleHistory, historyReady, today]);
  const sheetData = useMemo(() => {
    if (!moveSlot || !schedule) return null;
    const days = weekAgenda(schedule, cycleHistory, mondayOf(slotDate(schedule, moveSlot.week, moveSlot.day)), today, profile ?? undefined);
    const item = days.flatMap((day) => day.items).find((entry) => entry.week === moveSlot.week && entry.day === moveSlot.day);
    return item ? { item, days } : null;
  }, [moveSlot, schedule, cycleHistory, today, profile]);

  // The Today coach card: welcome back, phase milestone, weekly recap, or the day's pre-workout line.
  const coachQueue = useMemo(() => {
    if (!profile || activeSession || profile.cycleCompleted || !nextSlot) return [];
    const prescription = getDayPrescription(nextSlot.week, nextSlot.day, profile);
    const seen = loadSeen(coachKey(profile));
    const finishedInWeek = [...doneSlots(cycleHistory).keys()].some((key) => key.startsWith(`W${nextSlot.week}D`));
    return todayCandidates({
      now: Date.now(),
      tone: profile.tone,
      name: profile.name,
      profileId: profile.id,
      unit: profile.unit,
      weeklyGoal: profile.weeklyGoalSessions ?? 4,
      history,
      week: nextSlot.week,
      day: nextSlot.day,
      firstOfWeek: !finishedInWeek,
      mainLift: prescription.exercises[0]?.exerciseName ?? 'your main lift',
    }).filter((message) => !seen.has(message.id));
  }, [profile, activeSession, history, coachTick, nextSlot]);
  const coachMessage = coachQueue[0] ?? null;
  // Dismissing clears everything queued for now, so one tap makes the card go away instead of showing the next message.
  const dismissCoach = () => {
    if (profile) coachQueue.forEach((message) => markSeen(coachKey(profile), message.id));
    setCoachTick((value) => value + 1);
  };

  // A swap, variation max or saved order can change both the draft and its defaults.
  // Commit the pair together so a failed write cannot leave the next workout with different settings.
  const saveWorkoutUpdate = async (updated: UserProfile, before: WorkoutSession | null, after: WorkoutSession | null) => {
    if (!profile) return;
    await workout.transition(async () => {
      const saved = await workout.write(() => dbService.saveWorkoutUpdate(profile, updated, before, after));
      workout.adopt(after);
      setProfiles(items => items.map(item => item.id === saved.id ? saved : item));
    });
  };

  /** Starts the next workout, or a specific one picked from the calendar. */
  const startWorkout = async (week?: unknown, day?: unknown) => {
    if (!profile) return;
    if (activeSessionRef.current) {
      showBanner('Finish or discard your current workout before starting another.', true);
      return;
    }
    const slot = typeof week === 'number' && typeof day === 'number' ? { week, day } : nextSlot;
    if (!slot) {
      showBanner('This profile has reached the end of Week 12. Export a backup before starting another cycle.', true);
      return;
    }
    try {
      const prescription = getDayPrescription(slot.week, slot.day, profile);
      const session = markRollover(schedule, createWorkoutSession(profile, prescription, Date.now(), false, history));
      await persistActive(session, profile);
      showBanner(`Started Week ${slot.week}, ${dayLabel(session)}.`);
    } catch (error) {
      showBanner((error as Error).message, true);
      setTab('program');
    }
  };

  const startCustomWorkout = async (template: CustomWorkoutTemplate) => {
    if (!profile) return;
    if (activeSessionRef.current) { showBanner('Finish or discard your current workout before starting another.', true); return; }
    try {
      await persistActive(createCustomWorkoutSession(profile, template), profile);
      setTab('today');
      showBanner(`Started ${template.name}.`);
    } catch (error) { showBanner((error as Error).message, true); }
  };

  const saveEquipment = async (equipment: EquipmentPreferences) => {
    const current = activeSessionRef.current;
    if (!profile || workout.busy.current) return false;
    try {
      await saveWorkoutUpdate({ ...profile, equipment }, current, current);
      return true;
    } catch (error) {
      showBanner((error as Error).message, true);
      return false;
    }
  };

  const changePair = async (slotId: string, partner?: string) => {
    const current = activeSessionRef.current;
    if (!current || current.isEditingCompleted || workout.busy.current) return;
    try {
      await persistActive(pairExercises(current, slotId, partner));
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  const changeWorkoutView = async (workoutView: 'full' | 'focus') => {
    const current = activeSessionRef.current;
    if (!profile || !current || workout.busy.current) return;
    try {
      await saveWorkoutUpdate({ ...profile, workoutView }, current, current);
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  const saveExerciseRest = async (exerciseId: string, seconds?: number) => {
    const current = activeSessionRef.current;
    if (!profile || !current || workout.busy.current || current.isEditingCompleted || isWorkoutPaused(current)
      || !exerciseId.trim() || Object.hasOwn(Object.prototype, exerciseId)
      || !current.exercises.some(ex => ex.exerciseId === exerciseId)
      || (seconds !== undefined && !validRestSeconds(seconds))) return false;
    const prefs = { ...profile.restSecondsByExercise };
    if (seconds === undefined) delete prefs[exerciseId];
    else prefs[exerciseId] = seconds;
    try {
      await saveWorkoutUpdate({ ...profile, restSecondsByExercise: prefs }, current, current);
      return true;
    } catch (error) {
      showBanner((error as Error).message, true);
      return false;
    }
  };

  const handleLogSet = async (
    slotId: string,
    setId: string,
    reps: number,
    load: number,
    rir: number,
    amrapDeclined = false,
  ) => {
    const current = activeSessionRef.current;
    if (!current || isWorkoutPaused(current)) return false;
    // A second tap can arrive before the first commit removes its Log button.
    if (current.exercises.find(item => item.slotId === slotId)?.sets.find(item => item.setId === setId)?.completed) return false;
    try {
      let updated = logSet(current, slotId, setId, reps, load, rir, Date.now(), amrapDeclined);
      const exercise = updated.exercises.find((item) => item.slotId === slotId);

      // A top set that beats the all-time best earns a PR moment, once per exact result.
      const topSet = exercise ? findTopSet(exercise, (item) => item.completed) : undefined;
      const pr = exercise && topSet?.setId === setId && !updated.isEditingCompleted
        ? findAllComparableResults(updated, history).find((r) => r.exerciseId === exercise.exerciseId && r.kind === 'all_time_pr')
        : undefined;
      const prKey = pr ? prRewardKey(pr) : null;
      const freshPr = pr && prKey && !hasDelivered(updated, prKey) ? pr : undefined;
      if (prKey && freshPr) updated = markDelivered(updated, prKey);

      // Finishing an exercise's last set earns one quiet transition.
      const doneKey = exerciseDoneKey(slotId);
      // An extra's sets are added as it goes, so it is never "complete" after a set.
      const freshDone = Boolean(exercise && !exercise.isExtra && exercise.sets.length > 0 && exercise.sets.every((item) => item.completed)
        && !updated.isEditingCompleted && !hasDelivered(updated, doneKey));
      if (freshDone) updated = markDelivered(updated, doneKey);

      // A short coach nudge at the halfway point, the last set, or after an all-out (RIR 0) set, once each per workout.
      let nudge: string | null = null;
      if (!freshPr && !updated.isEditingCompleted && profile) {
        // Halfway / last-set nudges are about the program's own sets; an extra set never moves them.
        const allSets = requiredExercises(updated).flatMap((item) => item.sets);
        const doneCount = allSets.filter((item) => item.completed).length;
        const due: Array<[NudgeKind, boolean]> = [
          ['last_set', !exercise?.isExtra && allSets.length - doneCount === 1],
          ['halfway', !exercise?.isExtra && allSets.length >= 6 && doneCount * 2 >= allSets.length],
          ['hard_set', rir === 0],
        ];
        const pick = due.find(([kind, ready]) => ready && !hasDelivered(updated, `nudge:${kind}`));
        if (pick) {
          nudge = nudgeMessage(pick[0], { tone: profile.tone, name: profile.name, profileId: profile.id, seed: updated.sessionId, exercise: exercise?.exerciseName });
          updated = markDelivered(updated, `nudge:${pick[0]}`);
        }
      }

      await persistActive(updated);
      if (exercise?.manualLoadDecisionPending) showBanner(exercise.rmMismatchWarning ?? 'Choose a back-off load.', true);

      if (freshPr) {
        feedback('pr');
        showToast(`New PR! ${freshPr.exerciseName} ${freshPr.reps} × ${Number(freshPr.load.toFixed(2))} ${freshPr.unit}`, 'pr');
      } else if (nudge) {
        haptic('setLogged');
        showToast(nudge);
      } else if (freshDone && exercise) {
        haptic('exerciseDone');
        showToast(`${exercise.exerciseName} complete · ${exercise.sets.length}/${exercise.sets.length} sets`);
      } else {
        haptic('setLogged');
      }

      const seconds = automaticRestSeconds(profile, updated, slotId, setId);
      if (seconds !== undefined) {
        setRestRequest((prev) => ({ id: (prev?.id ?? 0) + 1, seconds }));
      }
      return true;
    } catch (error) {
      showBanner((error as Error).message, true);
      return false;
    }
  };

  const handleUndoSet = async (slotId: string, setId: string) => {
    const current = activeSessionRef.current;
    if (!current) return false;
    try {
      await persistActive(undoSet(current, slotId, setId));
      return true;
    } catch (error) {
      showBanner((error as Error).message, true);
      return false;
    }
  };

  const handleSwapExercise = async (slotId: string, originalExerciseId: string, alternativeId: string) => {
    if (!profile) return;
    const swaps = { ...(profile.exerciseSwaps ?? {}) };
    const key = swapKey(slotId, originalExerciseId);
    if (alternativeId) swaps[key] = alternativeId; else delete swaps[key];
    const updatedProfile = { ...profile, exerciseSwaps: swaps };
    try {
      const current = activeSessionRef.current;
      await saveWorkoutUpdate(updatedProfile, current, current && swapExercise(current, slotId, updatedProfile, history));
      haptic('select');
      const name = alternativeId ? exerciseNameFor(lowerSwapId(alternativeId) ?? alternativeId) : undefined;
      showToast(name ? `Swapped to ${name}` : 'Back to the program exercise');
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  // A swapped-in variation's own training max. Nothing is ever copied from the program lift's.
  const handleSetVariationTm = async (slotId: string, exerciseId: string, block: 1 | 2, value: number | null) => {
    if (!profile) return;
    const key = `${exerciseId}:${block}`;
    const maxes = { ...(profile.variationTrainingMaxes ?? {}) };
    if (value !== null && (!Number.isFinite(value) || value <= 0)) {
      showBanner('Enter a positive training max or leave it blank to clear it.', true);
      return;
    }
    if (value === null) delete maxes[key]; else maxes[key] = value;
    const updatedProfile = { ...profile, variationTrainingMaxes: maxes };
    try {
      const current = activeSessionRef.current;
      let after = current;
      if (current) {
        const slot = current.exercises.find(item => item.slotId === slotId);
        if (!slot?.swappedFrom || slot.exerciseId !== exerciseId || current.settingsSnapshot.unit !== profile.unit) {
          throw new Error('This exercise or its unit changed. Check the active workout before updating its max.');
        }
        // The lifter may have reset future swaps in Program since starting this workout.
        // Refresh the movement actually being performed without restoring that future preference.
        const key = swapKey(slotId, slot.swappedFrom.exerciseId);
        after = swapExercise(current, slotId, {
          ...updatedProfile, exerciseSwaps: { ...profile.exerciseSwaps, [key]: exerciseId },
        }, history);
      }
      await saveWorkoutUpdate(updatedProfile, current, after);
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  const handleClearLoads = async (slotId: string) => {
    const current = activeSessionRef.current;
    if (!current) return false;
    try {
      await persistActive(clearSuggestedLoads(current, slotId));
      clearPendingLoads(current, slotId);
      return true;
    } catch (error) {
      showBanner((error as Error).message, true);
      return false;
    }
  };

  // Exercises the lifter adds themselves ("a la carte"). Each is a pure engine change saved like any other edit.
  const changeExtras = async (change: (session: WorkoutSession) => WorkoutSession): Promise<boolean> => {
    const current = activeSessionRef.current;
    if (!current) return false;
    try {
      await persistActive(change(current));
      return true;
    } catch (error) {
      showBanner((error as Error).message, true);
      return false;
    }
  };
  const handleCustomize = async (change: AccessoryChange, selected?: Slot) => {
    if (!profile || !historyReady) throw new Error('Wait for this lifter’s history to load.');
    const current = activeSessionRef.current;
    const slot = selected ?? current ?? nextSlot;
    if (selected && current && (selected.week !== current.week || selected.day !== current.day)) {
      throw new Error('Finish your current workout before starting another.');
    }
    if (selected && !current && doneSlots(cycleHistory).has(`W${selected.week}D${selected.day}`)) {
      throw new Error('This workout is already in your history.');
    }
    if (!slot || (current && (current.profileId !== profile.id || current.isEditingCompleted || current.workoutKind === 'custom'))) {
      throw new Error('Open a lower-body workout first.');
    }
    const plans = updatePlans(profile.lowerAccessories ?? [], change);
    let draft = current;
    if (change.action === 'save') {
      const initial = current ?? markRollover(schedule, createWorkoutSession(profile, getDayPrescription(slot.week, slot.day, profile), Date.now(), false, history));
      draft = configureAccessory(initial, change.plan, history);
    } else if (change.action === 'remove' && current) {
      draft = removeExtraExercise(current, 'extra-' + change.exerciseId);
    }
    await workout.transition(async () => {
      const saved = await dbService.saveAccessories(profile, change.action === 'save' && change.scope === 'once'
        || change.action === 'remove' ? profile.lowerAccessories : plans, current, draft);
      setProfiles(items => items.map(item => item.id === saved.id ? saved : item));
      workout.adopt(draft);
      haptic('select');
    });
  };

  const handleAddExtra = (name: string) => changeExtras((session) => addExtraExercise(session, name, history));
  const handleAddExtraSet = (slotId: string) => { void changeExtras((session) => addExtraSet(session, slotId)); };
  const handleRemoveExtraSet = (slotId: string, setId: string) => { void changeExtras((session) => removeExtraSet(session, slotId, setId)); };
  const handleRemoveExtra = (slotId: string) => { void changeExtras((session) => removeExtraExercise(session, slotId)); };

  const flushNotes = () => {
    const current = activeSessionRef.current;
    if (!current || isWorkoutPaused(current) || workout.failure) return;
    const next = applyPendingNotes(current);
    if (next === current) {
      if (!workout.busy.current) reconcilePendingNotes(current);
      return;
    }
    try { void persistActive(next); }
    catch (error) { showBanner((error as Error).message, true); }
  };
  const savePendingNotes = React.useEffectEvent(flushNotes);
  useEffect(() => {
    if (!pendingNotes || isWorkoutPaused(activeSession)) return;
    // Reset the debounce without rerendering the entire workout for each letter.
    let timer: number;
    const schedule = () => {
      clearTimeout(timer);
      timer = window.setTimeout(savePendingNotes, 800);
    };
    const unsubscribe = subscribeNotes(schedule);
    schedule();
    const exit = () => savePendingNotes();
    const visibility = () => { if (document.hidden) exit(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', exit);
    return () => {
      unsubscribe();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', exit);
    };
  }, [pendingNotes, activeSession, workout.failure]);

  const handleToggleWarmup = async (slotId: string, stepId: string) => {
    const current = activeSessionRef.current;
    if (!current) return;
    const exercises = current.exercises.map((exercise) => {
      if (exercise.slotId !== slotId) return exercise;
      const done = exercise.warmupsDone ?? [];
      return { ...exercise, warmupsDone: done.includes(stepId) ? done.filter((id) => id !== stepId) : [...done, stepId] };
    });
    try {
      await persistActive({ ...current, exercises, updatedTime: Date.now() });
      haptic('select');
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  const changePause = async (pause: boolean, slotId?: string) => {
    const current = activeSessionRef.current;
    if (!current || current.isEditingCompleted || workout.busy.current || isWorkoutPaused(current) === pause) return;
    try {
      await persistActive(toggleWorkoutTimer(current, Date.now(), pause
        ? { restMs: remainingRest.current?.() ?? 0, slotId } : undefined));
      if (!pause) setTab('today');
    } catch (error) { showBanner((error as Error).message, true); }
  };

  const handleReorderExercise = async (slotId: string, targetSlotId: string) => {
    const current = activeSessionRef.current;
    if (!current || !profile || slotId === targetSlotId) return;
    const from = current.exercises.findIndex((exercise) => exercise.slotId === slotId);
    const to = current.exercises.findIndex((exercise) => exercise.slotId === targetSlotId);
    if (from < 0 || to < 0) return;
    const exercises = [...current.exercises];
    const [moved] = exercises.splice(from, 1);
    exercises.splice(to, 0, moved);
    const programOrder = exercises.filter((exercise) => !exercise.isExtra).map((exercise) => exercise.slotId);
    const updatedProfile = { ...profile, exerciseOrder: { ...(profile.exerciseOrder ?? {}), [`W${current.week}D${current.day}`]: programOrder } };
    try {
      const after = { ...current, exercises, updatedTime: Date.now() };
      if (current.workoutKind === 'custom' || current.isEditingCompleted) await persistActive(after);
      else await saveWorkoutUpdate(updatedProfile, current, after);
      haptic('select');
    } catch (error) { showBanner((error as Error).message, true); }
  };

  const handleBackoffDecision = async (slotId: string, load: number) => {
    const current = activeSessionRef.current;
    if (!current) return;
    try {
      await persistActive(chooseBackoffLoad(current, slotId, load));
      showBanner(`Explicit back-off load saved at ${load} ${current.settingsSnapshot.unit}.`);
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  // The terminal write already committed. A failed read must never encourage saving a second time.
  const historyAfterCommit = async (saved: WorkoutSession) => {
    let rows: WorkoutSession[];
    try {
      rows = await dbService.getSessionHistory(saved.profileId, true);
    } catch {
      rows = [saved, ...history.filter(row => row.sessionId !== saved.sessionId)]
        .sort((a, b) => (b.completedTime ?? b.startTime) - (a.completedTime ?? a.startTime));
      showBanner('Workout saved. Reopen the app to refresh the full history.', true);
    }
    setHistory(rows);
    return rows;
  };

  const finishWorkout = async () => {
    const current = activeSessionRef.current;
    if (!profile || !current || isWorkoutPaused(current)) return;
    let completed: WorkoutSession;
    try {
      completed = finalizeSession(stopWorkoutTimer(applyPendingNotes(current)));
    } catch (error) {
      showBanner((error as Error).message, true);
      return;
    }
    const wasEditing = Boolean(current.isEditingCompleted);
    const partialPrompt = wasEditing || current.workoutKind === 'custom'
      ? 'Some sets are unfinished. Save this partial workout without advancing the program?'
      : 'Some prescribed sets are unfinished or a back-off decision is pending. Save this as a partial session and advance once?';
    const pending = hasPendingSetEdits(current);
    const prompt = completed.isPartial ? partialPrompt : 'Finish the workout?';
    if ((completed.isPartial || pending) && !window.confirm(pending ? 'Unlogged inputs will be discarded. ' + prompt : prompt)) return;
    completed.isEditingCompleted = false;
    const celebrate = completed.status === 'completed' && !wasEditing;
    completed.encouragementMessage = generateSessionEncouragement({
      tone: profile.tone,
      history,
      currentSession: completed,
      weeklyGoalSessions: profile.weeklyGoalSessions,
    });
    const highlights = computeHighlights(completed, history);
    // A finished workout gets a personal coach note (the 48-session cycle message keeps its own wording).
    if (celebrate && profile.tone !== 'off' && !isVerifiedCycleComplete(completed, history)) {
      const goal = profile.weeklyGoalSessions ?? 4;
      const others = history.filter((item) => item.sessionId !== completed.sessionId);
      const streakNow = computeStreak([...others, completed], goal);
      const trainedToday = remote.find((item) => item.lastSessionAt !== null && new Date(item.lastSessionAt).toDateString() === new Date().toDateString());
      const note = postWorkoutMessage({
        tone: profile.tone,
        name: profile.name,
        profileId: profile.id,
        unit: completed.settingsSnapshot.unit,
        weeklyGoal: goal,
        session: completed,
        isFirstWorkout: !others.some(validCompleted),
        highlights,
        streak: streakNow,
        weeklyGoalNewlyMet: meetsGoal(streakNow.weeklyCount, goal) && !meetsGoal(streakNow.weeklyCount - 1, goal),
        partnerName: trainedToday?.name,
      });
      if (note) completed.encouragementMessage = note;
    }
    try {
      const { result, updatedHistory } = await workout.transition(async () => {
        const saved = await workout.write(() => dbService.completeAndAdvance(completed, profile, positionAfter(cycleHistory, completed), current));
        clearPendingSetEdits(current);
        reconcilePendingNotes(current, true);
        const rows = await historyAfterCommit(saved.session);
        setProfiles(items => items.map(item => item.id === saved.profile.id ? saved.profile : item));
        workout.adopt(null);
        return { result: saved, updatedHistory: rows };
      });
      let savedProfile = result.profile;

      if (!wasEditing && completed.status !== 'skipped') {
        const goal = savedProfile.weeklyGoalSessions ?? 4;
        const updatedHighlights = deriveHighlights(updatedHistory);
        let newBadges: typeof BADGES = [];
        if (celebrate) {
          const unlocked = newlyUnlocked([...evaluateBadges(completed, history, goal), ...levelBadges(levelFor(updatedHistory, savedProfile, updatedHighlights).level)], savedProfile.unlockedBadges);
          if (unlocked.length) {
            const rewarded = { ...savedProfile, unlockedBadges: [...(savedProfile.unlockedBadges ?? []), ...unlocked] };
            try {
              savedProfile = await dbService.saveProfile(rewarded, savedProfile);
              newBadges = BADGES.filter((badge) => unlocked.some((item) => item.id === badge.id));
            } catch {
              showBanner('Workout saved. Badge changes could not be saved.', true);
            }
          }
        }
        let alert: ReturnType<typeof queueWorkoutAlert> = undefined;
        if (celebrate && cloudConfig && pairingCode) {
          const pr = highlights.results.find((result) => result.kind === 'all_time_pr');
          alert = queueWorkoutAlert({ config: cloudConfig, code: pairingCode, deviceId, profileId: profile.id },
            result.session, wasEditing, pr?.exerciseName, newBadges[0]?.name);
        }
        const nextTitle = savedProfile.cycleCompleted ? undefined : getDayPrescription(savedProfile.currentWeek, savedProfile.currentDay, savedProfile).title;
        const streak = computeStreak(updatedHistory, goal);
        const levelBefore = levelFor(history, profile, historyHighlights);
        const levelAfter = levelFor(updatedHistory, savedProfile, updatedHighlights);
        const posted = community.signedIn ? workoutActivity(completed, history, streak.streakWeeks) : null;
        setSummary({
          receipt: {
            sourceId: 'w:' + completed.sessionId, createdAt: completed.completedTime ?? Date.now(),
            profileId: profile.id, account: delivery?.key, alert, paired,
            eligible: celebrate && !completed.isPartial && !completed.isDemo,
          },
          post: posted ?? undefined,
          title: completed.workoutKind === 'custom' ? (completed.customName ?? 'Custom workout') : `Week ${completed.week} · ${dayLabel(completed)}`,
          message: completed.encouragementMessage ?? '',
          highlights,
          progression: recapProgression(completed, history),
          streak,
          newBadges,
          unit: completed.settingsSnapshot.unit,
          tone: savedProfile.tone,
          celebrate,
          partialNote: completed.status === 'partial'
            ? `Logged work counts toward volume and PRs. You earned ${completedSetCount(completed)}/${plannedSetCount(completed) || 1} of a session toward your weekly goal.`
            : undefined,
          celebration: pickPrimaryCelebration({
            celebrate,
            cycleComplete: isVerifiedCycleComplete(completed, history),
            results: highlights.results,
            delivered: completed.rewardsDelivered ?? [],
            weeklyGoalNewlyMet: meetsGoal(streak.weeklyCount, goal) && !meetsGoal(streak.weeklyCount - sessionCredit(completed), goal),
            newBadgeCount: newBadges.length,
            leveledUp: levelAfter.level > levelBefore.level,
          }),
          nextTitle,
          level: levelAfter,
          xpGained: Math.max(0, levelAfter.xp - levelBefore.xp),
          levelUp: celebrate && levelAfter.level > levelBefore.level,
          perksUnlocked: celebrate ? perksBetween(levelBefore.level, levelAfter.level) : [],
        });
      } else {
        showBanner(completed.encouragementMessage || (result.advanced ? 'Workout saved and program position advanced.' : 'Completed session edits saved without advancing again.'));
      }
      setProfiles((items) => items.map((item) => item.id === savedProfile.id ? savedProfile : item));
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  const skipSession = async (week?: unknown, day?: unknown) => {
    if (!profile || !historyReady) return;
    if (activeSessionRef.current) {
      showBanner('Finish or discard your current workout before skipping another.', true);
      return;
    }
    const slot = typeof week === 'number' && typeof day === 'number' ? { week, day } : nextSlot;
    if (!slot) return;
    if (!window.confirm(`Record Week ${slot.week}, ${dayLabel(markRollover(schedule, slot))} as skipped? It will be marked done in the program.`)) return;
    try {
      const skipped = markRollover(schedule, makeSkippedSession(profile, getDayPrescription(slot.week, slot.day, profile)));
      skipped.encouragementMessage = generateSessionEncouragement({ tone: profile.tone, history, currentSession: skipped });
      await workout.transition(async () => {
        const result = await workout.write(() => dbService.completeAndAdvance(skipped, profile, positionAfter(cycleHistory, skipped), null));
        await historyAfterCommit(result.session);
        setProfiles((items) => items.map((item) => item.id === result.profile.id ? result.profile : item));
      });
      showBanner('Skipped workout recorded.');
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  const discardActive = async () => {
    if (!profile || !activeSessionRef.current) return;
    const label = activeSessionRef.current.isEditingCompleted ? 'Discard these history edits?' : 'Discard this unfinished workout?';
    if (!window.confirm(label)) return;
    try {
      const current = activeSessionRef.current;
      await workout.transition(async () => {
        await workout.write(() => dbService.clearActiveSession(profile.id, current));
        clearPendingSetEdits(current);
        reconcilePendingNotes(current, true);
        workout.adopt(null);
      });
      showBanner('Active draft discarded.');
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  const editCompletedSession = async (session: WorkoutSession) => {
    if (activeSessionRef.current) {
      showBanner('Finish or discard the current workout before editing history.', true);
      return;
    }
    const editing = { ...session, status: 'active' as const, isEditingCompleted: true, updatedTime: Date.now() };
    try {
      await persistActive(editing);
      setTab('today');
      showBanner('Editing a completed session. Saving it will not advance the program again.');
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  const updateProfile = async (updated: UserProfile) => {
    try {
      const expected = profiles.find(item => item.id === updated.id);
      if (!expected) throw new Error('This profile is no longer available. Reopen the app.');
      const saved = await dbService.saveProfile(updated, expected);
      setProfiles(items => items.map(item => item.id === saved.id ? saved : item));
      // A different tab may have advanced while this preference was open.
      // Refresh the calendar as well as the pointer without touching a live draft.
      if (saved.id === profile?.id && (saved.currentDay !== expected.currentDay || saved.currentWeek !== expected.currentWeek
          || saved.cycleId !== expected.cycleId || saved.cycleCompleted !== expected.cycleCompleted)) {
        const revision = dbService.getHistoryRevision();
        void dbService.getSessionHistory(saved.id, true).then(rows => {
          if (readLock() === saved.id && revision === dbService.getHistoryRevision()) setHistory(rows);
        }).catch(() => showBanner('Setting saved. Reopen the app to refresh your calendar.', true));
      }
      return true;
    } catch (error) {
      showBanner((error as Error).message, true);
      return false;
    }
  };

  const handleMoveWorkout = async (slot: Slot, date: string) => {
    if (!profile || !schedule) return;
    const result = moveWorkout(schedule, cycleHistory, slot, date, today);
    if (!result.ok) {
      showBanner(result.reason, true);
      return;
    }
    if (result.schedule !== schedule && !await updateProfile({ ...profile, schedule: result.schedule })) return;
    haptic('select');
    showToast(result.message);
  };

  const rollover = useMemo(() => {
    if (!moveSlot || !schedule || !historyReady || activeSession) return null;
    return rollOne(schedule, cycleHistory, today, moveSlot, history);
  }, [moveSlot, schedule, historyReady, activeSession, cycleHistory, today, history]);

  const handleRollover = async () => {
    if (!profile || !rollover || !moveSlot || activeSessionRef.current || workout.saving) return;
    const target = slotDate(rollover, moveSlot.week, moveSlot.day);
    if (await updateProfile({ ...profile, schedule: rollover })) {
      setMoveSlot(null);
      showToast('Rolled over to ' + target + '.');
    }
  };

  const handleCatchUp = async () => {
    if (!profile || !schedule || !historyReady) return;
    try {
      const updated = realignCalendar(schedule, cycleHistory, today, null, history);
      if (!await updateProfile({ ...profile, schedule: updated })) return;
      const next = nextWorkout(updated, cycleHistory, today);
      showToast(next && mondayOf(next.date) !== mondayOf(today)
        ? 'Plan resumes on ' + next.date + '.' : 'Plan moved to this week.');
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  const handleSaveRun = async (input: ManualRunInput, post?: { share: boolean; wrap: string }) => {
    if (!profile) throw new Error('Choose a profile before logging a run.');
    const now = Date.now();
    const run: RunSession = {
      runId: newRunId(profile.id, now),
      profileId: profile.id,
      ...input,
      source: 'manual',
      createdTime: now,
      updatedTime: now,
    };
    await dbService.saveRun(run);
    let queued = false;
    if (post?.share) {
      const posted = runActivity(run, runs, post.wrap);
      queued = !!delivery?.enqueue([{ ...posted, kind: 'run', createdAt: run.startTime + run.durationSeconds * 1000 }]);
    } else if (post) delivery?.keepPrivate('r:' + run.runId);
    // A refresh or sharing failure must never prompt a second local save.
    setRuns(current => [run, ...current].sort((a, b) => b.startTime - a.startTime));
    haptic('finish');
    if (post?.share && !queued) showBanner('Run saved. Could not queue the post. Check Activity and device storage.', true);
    else showToast(queued ? 'Run saved. Activity post queued.' : 'Run saved.', 'badge');
  };

  /** Local preview only. The Activity sheet submits explicitly selected summaries. */
  const historyPreview = async (): Promise<PublishItem[]> => {
    if (!profile) return [];
    const [sessions, allRuns] = await Promise.all([dbService.getSessionHistory(profile.id, false), dbService.getRunHistory(profile.id)]);
    const goal = profile.weeklyGoalSessions ?? 4;
    const items: PublishItem[] = [];
    const finished = sessions
      .filter((item) => item.status !== 'skipped' && !item.isSkipped && !item.isDemo && (item.completedTime ?? 0) > 0)
      .sort((a, b) => (b.completedTime ?? 0) - (a.completedTime ?? 0))
      .slice(0, 20);
    for (const session of finished) {
      const upTo = sessions.filter((item) => (item.completedTime ?? 0) <= (session.completedTime ?? 0));
      const posted = workoutActivity(session, upTo, computeStreak(upTo, goal, session.completedTime).streakWeeks);
      if (posted) items.push({ kind: 'workout', sourceId: posted.sourceId, summary: posted.summary, createdAt: session.completedTime });
    }
    for (const run of [...allRuns].sort((a, b) => b.startTime - a.startTime).slice(0, 20)) {
      const posted = runActivity(run, allRuns);
      items.push({ kind: 'run', sourceId: posted.sourceId, summary: posted.summary, createdAt: run.startTime + run.durationSeconds * 1000 });
    }
    return items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  };

  const handleDeleteRun = async (runId: string) => {
    if (!profile || !window.confirm('Delete this run? This cannot be undone.')) return;
    try {
      await dbService.deleteRun(runId);
      cancelDeletedActivity(profile.id, 'r:' + runId);
      if (delivery?.key) delivery.remove('r:' + runId);
      setRuns(await dbService.getRunHistory(profile.id));
      showBanner('Run deleted.');
    } catch (error) {
      showBanner((error as Error).message, true);
    }
  };

  useEffect(() => {
    if (tab !== 'settings') return;
    let mounted = true;
    void dbService.hasImportUndo().then(available => {
      if (mounted) setCanUndoImport(available);
    }).catch(() => { if (mounted) setCanUndoImport(false); });
    return () => { mounted = false; };
  }, [tab, profiles]);

  // A backup can replace the phone's owner just as a manual switch can.
  // Invalidate outstanding requests before another profile can render.
  const releasePhone = () => {
    realCommunity.signOut(true);
    setActivityFocus(null);
    clearCorner();
    clearLock();
    setLockedId(null);
    detachPhone();
    setPairing({ code: null, profileId: null });
    setRemote([]);
    setSyncStatus({ state: 'idle' });
  };

  const refreshAfterImport = async () => {
    // The transaction has committed. If reloading fails, prefer a fresh read over
    // letting stale UI write to the restored store or prompting a second import.
    try {
      const refreshed = await dbService.getProfiles();
      if (profile && refreshed.some(item => item.id === profile.id)) {
        const [active, records, runRecords] = await Promise.all([
          dbService.getActiveSession(profile.id),
          dbService.getSessionHistory(profile.id, true),
          dbService.getRunHistory(profile.id),
        ]);
        workout.adopt(active);
        setHistoryReady(true);
        setHistory(records);
        setRuns(runRecords);
      } else {
        if (profile || lockedId || pairing.code) releasePhone();
        workout.adopt(null);
        setHistoryReady(false);
        setHistory([]);
        setRuns([]);
      }
      setPartnerHistory({});
      setProfiles(refreshed);
    } catch {
      setInitError('The import was saved, but this screen could not reload it. Retry opening the saved records.');
    }
  };

  const restoreBackup = async (file?: string) => {
    if (workout.busy.current) return { success: false, message: 'Wait for the workout to save before importing.' };
    return workout.transition(async () => {
      let replacing = file === undefined;
      let result = file === undefined ? await dbService.undoImport() : await dbService.importBackup(file);
      if (result.replace && window.confirm(result.message + '\n\nReplace all profiles, workout history, drafts and runs on this device? A local copy will be kept for Undo.')) {
        replacing = true;
        result = await result.replace();
      }
      if (result.success && replacing) {
        // The import transaction has already reconciled private inputs.
        delivery?.reload();
        setLastReceipt(null);
        clearCorner();
      }
      if (result.success) await refreshAfterImport();
      return result;
    });
  };

  const chooseUser = (profileId: string) => {
    // A chooser with no valid lock must never claim an old sign-in on reload.
    realCommunity.signOut(Boolean(pairing.profileId && pairing.profileId !== profileId));
    writeLock(profileId);
    setLockedId(profileId);
    // Syncing follows the owner of the phone. A link made while the phone belonged to someone else is dropped.
    if (pairing.profileId && pairing.profileId !== profileId) {
      detachPhone();
      setPairing({ code: null, profileId: null });
      setRemote([]);
      setSyncStatus({ state: 'idle' });
    } else if (pairing.code) {
      saveSyncProfile(profileId);
      setPairing((current) => ({ ...current, profileId }));
    }
    setTab('today');
  };

  const switchUser = () => {
    if (workout.busy.current) return showBanner('Wait for the workout to save before switching lifters.', true);
    const name = profile?.name ?? 'the current user';
    if (!window.confirm(`Switch who uses this phone? This signs ${name} out of Activity and removes their partner link on this phone. Their workouts stay saved.`)) return;
    releasePhone();
  };

  if (initError) {
    return (
      <StorageRecovery
        message={initError}
        onRepair={needsRepair ? async text => {
          await dbService.repairProfiles(text);
          setInitAttempt(n => n + 1);
        } : undefined}
        onRetry={() => setInitAttempt((n) => n + 1)}
        onExportRaw={async () => { await exportTextFile(`jnt2-raw-data-${new Date().toISOString().slice(0, 10)}.json`, await dbService.exportRaw()); }}
        onStartFresh={async () => { await clearCornerDevices(); await dbService.resetAll(); releasePhone(); clearAllPendingSetEdits(); clearAllPendingNotes(); clearPendingActivity(); window.location.reload(); }}
      />
    );
  }

  if (profilesLoaded && isMobileBrowser()) {
    return <MobileInstallGate hasData={profiles.length > 0} onExport={async () => {
      const revision = dbService.getRevision();
      const outcome = await exportTextFile(`jnt2-browser-transfer-${new Date().toISOString().slice(0, 10)}.json`, await dbService.exportBackup());
      if (outcome !== 'cancelled') recordBackup(Date.now(), revision);
    }} />;
  }

  if (profilesLoaded && profiles.length === 0 && !onboardingStarted) {
    return <FirstRun onCreate={() => setOnboardingStarted(true)} onImport={async (json) => {
      const result = await dbService.importBackup(json, 'reject-duplicates');
      if (result.success) await refreshAfterImport();
      return result;
    }} />;
  }

  // First run, or adding another lifter: the setup wizard saves the profile only when it is finished.
  if ((profilesLoaded && profiles.length === 0 && onboardingStarted) || addingProfile) {
    return (
      <Onboarding
        onCancel={addingProfile ? () => setAddingProfile(false) : undefined}
        onDone={async (created) => {
          await dbService.saveProfile(created, null);
          setProfiles((items) => [...items, created]);
          setAddingProfile(false);
        }}
      />
    );
  }

  if (newCycleOpen && profile) {
    return (
      <NewCycleFlow
        profile={profile}
        history={history}
        onCancel={() => setNewCycleOpen(false)}
        onStart={async (next) => {
          await dbService.startNewCycle(next, profileCycleId(profile), profile);
          setProfiles((items) => items.map((item) => (item.id === next.id ? next : item)));
          setNewCycleOpen(false);
          setTab('today');
          showToast(`Cycle ${next.cycles?.[next.cycles.length - 1]?.number ?? ''} started`);
        }}
      />
    );
  }

  if (profile && !historyReady) return <div className="p-6 text-center text-muted" role="status">Loading saved workouts…</div>;

  if (lock?.state === 'choose') return <WhoUsesPhone profiles={profiles} onPick={chooseUser} />;

  return (
    <SwitchTaps.Provider value={profile?.hapticsEnabled !== false}>
    <div className="coast-app" data-logging={Boolean(activeSession) && tab === 'today'}>
      {paused && activeSession && !workout.failure && <PausedWorkout session={activeSession} busy={workout.saving} onResume={() => void changePause(false)} />}
      {workout.failure && <DraftSaveError failure={workout.failure} current={activeSession} onReload={workout.reload} />}
      <AppPrompts updateReady={appUpdate.updateReady} onUpdate={appUpdate.apply} activeWorkout={Boolean(activeSession) || workout.saving} paired={paired} onOpenNotifications={openNotifications} backupDue={!backupNudgeHidden && backupDue(history, backupAt, Date.now(), undefined, runs, dbService.getRevision())} onBackupNow={() => { setBackupNudgeHidden(true); setTab('settings'); window.setTimeout(() => revealSetting('backups'), 150); }} onSnoozeBackup={() => { snoozeBackupNudge(); setBackupNudgeHidden(true); }} />
      <header className="coast-top">
        <nav aria-label="Primary navigation">
          <div className="coast-bar">
            <Brand />
            <time className="coast-date" dateTime={today}>{fromDateKey(today).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</time>
            <div className="coast-status">
              <OfflineIndicator />
              <span role="status" aria-label="Workout save status" className={workout.failure ? 'text-bad' : undefined}>
                {workout.failure ? 'Unsaved changes' : workout.saving ? 'Saving…' : pendingNotes ? 'Unsaved note' : hasInput ? 'Unlogged input' : activeSession ? 'Saved on this device' : null}
              </span>
              {profile && (
                <div className="coast-lifter" aria-label={`Signed in as ${profile.name}`}>
                  <Avatar profile={battery?.active ? { ...profile, flair: BATTERY_FLAIR } : profile} size={24} decorative />
                  <span className="truncate">{profile.name}</span>
                </div>
              )}
            </div>
            <div className="coast-tools">
              <PWAInstallButton activeWorkout={Boolean(activeSession) || workout.saving} />
              <RestTimer remainingRef={remainingRest} frozenMs={paused ? activeSession?.timer?.pausedRestMs ?? 0 : undefined}
                focusTarget={restMount} key={profile?.id ?? 'none'} profileId={profile?.id} restRequest={restRequest}
                preferences={profile && activeSession && !activeSession.isEditingCompleted ? {
                  profile, session: activeSession, slotId: restSlotId, saving: workout.saving, onSave: saveExerciseRest,
                } : undefined}
                setsLogged={activeSession ? activeSession.exercises.reduce((sum, item) => sum + item.sets.filter((set) => set.completed).length, 0) : 0} />
              <button type="button" onClick={() => setTab('verify')} aria-current={tab === 'verify' ? 'page' : undefined} aria-label="Workbook mapping and engine checks" title="Workbook mapping and engine checks">
                <BookOpen aria-hidden="true" /><span className="hidden lg:inline">Workbook</span>
              </button>
              <button type="button" onClick={() => setTab('settings')} aria-current={tab === 'settings' ? 'page' : undefined} aria-label="Settings" title="Settings"><Settings aria-hidden="true" /></button>
            </div>
          </div>
          <div className="coast-dock" ref={setControlTarget}>
            <NavButton active={tab === 'today'} label="Today" icon={<SunMedium />} onClick={() => setTab('today')} />
            <NavButton active={tab === 'program'} label="Program" icon={<CalendarDays />} onClick={() => setTab('program')} />
            <NavButton active={tab === 'progress'} label="Progress" icon={<ChartNoAxesCombined />} onClick={() => setTab('progress')} />
            <NavButton active={tab === 'activity'} label="Activity" icon={<ActivityIcon />} badge={community.unread} onClick={() => setTab('activity')} />
            <NavButton active={tab === 'together'} label="Together" icon={<Users />} onClick={() => setTab('together')} />
          </div>
        </nav>
      </header>

      {banner && <div role={banner.error ? 'alert' : 'status'} className={`coast-banner z-20 px-4 py-2 text-xs font-bold text-center ${banner.error ? 'bg-bad text-on-accent' : 'bg-ink text-paper'}`}>{banner.text}</div>}

      <main key={tab} className="coast-main" data-page={tab}>
        {tab === 'today' && !activeSession && lastReceipt && lastReceipt.profileId === profile?.id &&
          <CompletionReceipt receipt={lastReceipt} delivery={delivery} onDismiss={() => setLastReceipt(null)} />}
        {tab === 'today' && canAlternate && activeSession && <TrainTogether controls={controlTarget} session={activeSession} deviceId={deviceId}
          partner={remote[0]} rotation={rotation} interrupted={syncStatus.state === 'error' || !navigator.onLine} />}
        {tab === 'today' && <TodayTab controlTarget={controlTarget} onSaveEquipment={saveEquipment} onPair={changePair} key={profile?.id}
          saving={workout.saving} onViewChange={changeWorkoutView} restMountRef={setRestMount} onRestSlotChange={setRestSlotId}
          onOpenProgram={() => setTab('program')} onOpenProgress={() => setTab('progress')} extras={{ onCustomize: handleCustomize, onAdd: handleAddExtra, onAddSet: handleAddExtraSet, onRemoveSet: handleRemoveExtraSet, onRemove: handleRemoveExtra }} onSaveNotes={flushNotes} onStartNewCycle={() => setNewCycleOpen(true)} profile={profile} activeSession={activeSession} onStartWorkout={startWorkout} onLogSet={handleLogSet} onUndoSet={handleUndoSet} onBackoffDecision={handleBackoffDecision} onCompleteWorkout={finishWorkout} onDiscardActiveWorkout={discardActive} onPause={slotId => void changePause(true, slotId)} onReorderExercise={handleReorderExercise} onSkipSession={skipSession} onSwapExercise={handleSwapExercise} onSetVariationTm={handleSetVariationTm} onClearLoads={handleClearLoads} onToggleWarmup={handleToggleWarmup} next={nextSlot} missed={missed} onMoveNext={nextSlot ? () => setMoveSlot({ week: nextSlot.week, day: nextSlot.day }) : undefined} weekStrip={schedule ? <WeekStrip schedule={schedule} profile={profile ?? undefined} history={cycleHistory} today={today} onOpen={() => setTab('program')} /> : null} coach={coachMessage} onDismissCoach={dismissCoach} history={history} runs={runs} onLogRun={() => setRunLogOpen(true)} battery={battery?.active && battery.until !== null ? { until: battery.until, missedCount: battery.missedCount } : null} streak={profile ? computeStreak(history, profile.weeklyGoalSessions ?? 4) : undefined} />}
        {tab === 'program' && (
          <>
          <h1 className="coast-title">Program</h1>
          <div className="program-page">
            {schedule && <TrainingCalendar schedule={schedule} profile={profile ?? undefined} history={cycleHistory} runs={runs} today={today} onMove={handleMoveWorkout} onOpenMove={setMoveSlot} onCatchUp={handleCatchUp} />}
            {profile && <CustomWorkouts profile={profile} activeWorkout={Boolean(activeSession) || workout.saving} onSave={(updated) => void updateProfile(updated)} onStart={(template) => void startCustomWorkout(template)} />}
            <ProgramTab profile={profile} onUpdateProfile={updateProfile} activeSession={activeSession}
              history={history} cycleHistory={cycleHistory} onCustomize={historyReady ? handleCustomize : undefined} />
          </div>
          </>
        )}
        {tab === 'progress' && <ProgressTab view={historyView} derived={historyHighlights} onSaveEquipment={saveEquipment} onUpdateProfile={updateProfile} profile={profile} history={history} runs={runs} onEditSession={editCompletedSession} onDeleteRun={(id) => void handleDeleteRun(id)} onDeleteSession={async (id, demo) => {
          if (activeSessionRef.current?.sessionId === id) return showBanner('Finish or discard your edits before deleting that workout.', true);
          if (!profile || !window.confirm('Delete this session record? This cannot be undone.')) return;
          try {
            await dbService.deleteSession(id, demo);
            cancelDeletedActivity(profile.id, 'w:' + id);
            if (delivery?.key) delivery.remove('w:' + id);
            setLastReceipt(receipt => receipt?.sourceId === 'w:' + id ? null : receipt);
            setHistory(await dbService.getSessionHistory(profile.id, true));
            showBanner('Session deleted.');
          } catch (error) { showBanner((error as Error).message, true); }
        }} />}
        {tab === 'activity' && <ActivityTab key={community.userId ?? 'signed-out'} community={community} config={cloudConfig} memberName={profile?.name ?? ''} me={profile ?? undefined} focus={activityFocus} onPreview={historyPreview} />}
        {tab === 'together' && <TogetherTab onUpdateProfile={updateProfile} history={history} partnerSnapshots={remote} onSync={syncNow} board={leaderboard} youId={paired ? (meId ?? '') : (profile?.id ?? '')} pairing={pairingUi} profiles={profiles} youLevel={myLevel} onTaunt={sendTaunt} />}
        {tab === 'settings' && <SettingsTab onSaveEquipment={saveEquipment} history={history} level={myLevel}
          recovery={profile && historyReady && (
            <ScheduleRecovery key={profile.id} profile={profile} active={Boolean(activeSession)} history={history}
              onSaved={updated => {
                setToday(todayKey());
                // Let the normal profile-change effect refresh the paired snapshot after commit.
                setProfiles(items => items.map(item => item.id === updated.id ? updated : item));
              }} />
          )}
          extra={<>{cornerPanel}{profile && <NotificationsPanel push={partnerPush} />}<UpdateCard update={appUpdate} activeWorkout={Boolean(activeSession) || workout.saving} persisted={persisted} backupAt={backupAt}
            syncStatus={syncStatus} paired={paired} configured={Boolean(cloudConfig)} saving={workout.saving} failed={!!workout.failure} pending={hasInput} /></>} profiles={profiles} activeProfileId={profile?.id ?? ''} activeSession={activeSession} onSwitchUser={switchUser} onAddProfile={() => { if (!workout.busy.current) setAddingProfile(true); }} onStartNewCycle={activeSession || workout.saving ? undefined : () => setNewCycleOpen(true)} onUpdateProfile={updateProfile} onExportBackup={async () => {
          if (workout.busy.current) return showBanner('Wait for the workout to save before exporting.', true);
          try {
            const revision = dbService.getRevision();
            const outcome = await exportTextFile(`jnt2-backup-${new Date().toISOString().slice(0, 10)}.json`, await dbService.exportBackup());
            if (outcome !== 'cancelled') { recordBackup(Date.now(), revision); setBackupAt(Date.now()); showToast(outcome === 'shared' ? 'Backup shared' : 'Backup download started'); }
          } catch (error) { showBanner((error as Error).message, true); }
        }} onImportBackup={restoreBackup} backupInfo={{
          persisted, lastBackupAt: backupAt, canRestore: canUndoImport, onRestore: () => restoreBackup(),
        }} />}
        {tab === 'verify' && <VerificationTab />}
      </main>

      <ToastStack toasts={toasts} />
      {profile && !profile.gender && <GenderPrompt profile={profile} onChoose={(gender) => void updateProfile({ ...profile, gender })} />}
      {summary && summary.receipt.profileId === profile?.id && <WorkoutSummary data={summary} onDone={(post) => {
        const { receipt } = summary;
        const sameAccount = receipt.account && receipt.account === delivery?.key;
        if (post && (!sameAccount || !delivery.enqueue([{ ...post, kind: 'workout', createdAt: receipt.createdAt }]))) return false;
        if (!post && sameAccount) delivery.keepPrivate(receipt.sourceId);
        setLastReceipt(receipt);
        setSummary(null);
        setTab('today');
        return true;
      }} />}
      {runLogOpen && profile && <RunLogSheet defaultUnit={preferredRunUnit(runs)} canPost={community.signedIn} recentRuns={runs} onSave={handleSaveRun} onClose={() => setRunLogOpen(false)} />}
      {moveSlot && sheetData && (
        <MoveSheet
          item={sheetData.item}
          rolloverDate={rollover ? slotDate(rollover, moveSlot.week, moveSlot.day) : undefined}
          onRollOver={handleRollover}
          days={sheetData.days}
          today={today}
          hasActiveWorkout={Boolean(activeSession) || workout.saving}
          onChoose={(date) => { const slot = moveSlot; setMoveSlot(null); void handleMoveWorkout(slot, date); }}
          onStart={() => { const slot = moveSlot; setMoveSlot(null); void startWorkout(slot.week, slot.day).then(() => setTab('today')); }}
          onSkip={() => { const slot = moveSlot; setMoveSlot(null); void skipSession(slot.week, slot.day); }}
          onClose={() => setMoveSlot(null)}
        />
      )}
    </div>
    </SwitchTaps.Provider>
  );
}

function NavButton({ active, label, icon, onClick, badge = 0 }: { active: boolean; label: string; icon: React.ReactNode; onClick: () => void; badge?: number }) {
  return (
    <TapButton onClick={onClick} aria-current={active ? 'page' : undefined} aria-label={badge > 0 ? `${label}, ${badge} new` : undefined}>
      <span className="relative" aria-hidden="true">{icon}{badge > 0 && <span className="coast-count">{badge > 9 ? '9+' : badge}</span>}</span>
      {label}
    </TapButton>
  );
}
