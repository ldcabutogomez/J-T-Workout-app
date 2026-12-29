import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { UserProfile, WorkoutSession } from '../types';
import { snapshotFromHistory, type PartnerSnapshot } from '../engine/leaderboard';
import { useActivityDelivery } from './useActivityDelivery';
import type { CloudConfig } from './cloud';
import { pushSupport, readVapidKey, phoneSubscription, type PushSupport } from './push';
import { consumeAuthRedirect, freshSession, loadLogin, pendingSignIn, saveLogin, SESSION_KEY, type ActivityLogin, sendMagicLink, verifyEmailCode, type AuthSession } from './auth';
import { communityEndpoint, pairedAvatar, type Member, addComment, countUnread, deleteComment, deleteCommunityPush, fetchComments, fetchFeed, fetchNotifications, saveCommunityPush, type NotificationItem, pullMembers, removeActivityById, setLike, upsertMember, type CommentItem, type FeedItem } from './community';

export interface CommunityState {
  configured: boolean;
  signedIn: boolean;
  email?: string;
  userId?: string;
  /** Your display name as shown on posts and comments. */
  members: PartnerSnapshot[];
  partnerPhoto?: ReturnType<typeof pairedAvatar>;
  feed: FeedItem[];
  busy: boolean;
  error: string | null;
  /** Set after a magic link was requested, until the person returns through it. */
  linkSentTo: string | null;
  /** Likes and comments on your posts, newest first. */
  notifications: NotificationItem[];
  /** How many arrived since you last opened the list. */
  unread: number;
  /** Marks everything as seen. */
  markNotificationsSeen: () => void;
  /** Phone push for likes and comments: whether this build and phone can do it, and whether it is on. */
  push: { support: PushSupport | 'not-configured'; enabled: boolean; busy: boolean; warning?: string };
  enablePush: () => Promise<string | null>;
  disablePush: () => Promise<void>;
  /** True while an email or code request is in flight. */
  authBusy: boolean;
  signIn: (email: string) => Promise<void>;
  /** Finishes sign-in with the code from the email, inside this app. */
  verifyCode: (code: string) => Promise<void>;
  /** Goes back to the email form. */
  cancelSignIn: () => void;
  /** Goes straight to the code box for an email that was already sent a code. */
  haveCode: (email: string) => void;
  signOut: (changingLifter?: boolean) => void;
  /** Messaging shares the account and refresh request used by Activity. */
  sessionForMessages?: () => Promise<AuthSession | null>;
  refresh: () => void;
  toggleLike: (id: string) => void;
  delivery?: ReturnType<typeof useActivityDelivery>;
  /** Deletes one of your own posts from the feed. */
  deletePost: (activityId: string) => void;
  comments: Record<string, CommentItem[]>;
  loadComments: (activityId: string) => void;
  /** Posts a comment. Resolves with an error message, or null when it was saved. */
  comment: (activityId: string, body: string) => Promise<string | null>;
  removeComment: (activityId: string, commentId: string) => void;
}

/** Accounts, the global leaderboard and the activity feed. Inert without a backend or a signed-in person. */
export function useCommunity(config: CloudConfig | null, profile: UserProfile | null, history: WorkoutSession[], getHistory: () => Promise<WorkoutSession[]>, deviceId: string, partners: PartnerSnapshot[] = []): CommunityState {
  // The magic-link redirect must be read before the stored session, or the first render after the link shows signed out.
  const [login, setLogin] = useState<ActivityLogin | null>(() => { consumeAuthRedirectOnce(); return loadLogin(); });
  const profileId = profile?.id;
  const session = login && login.profileId === profileId ? login.session : null;
  // Each visit to an account gets a distinct scope, even after switching away and back.
  // A token refresh keeps the scope. Old promises must never adopt the next person's token.
  const identity = useMemo(() => ({ profileId, userId: session?.userId }), [profileId, session?.userId]);
  const current = useRef<typeof identity | null>(identity);
  current.current = identity;
  const isCurrent = useCallback(() => current.current === identity, [identity]);
  const authAttempt = useRef(0);
  const [members, setMembers] = useState<Member[]>([]);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() => consumeAuthRedirectOnce());
  const [linkSentTo, setLinkSentTo] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const seenKey = session ? `jnt2_notif_seen_${session.userId}` : null;
  const [seenAt, setSeenAt] = useState(0);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushWarning, setPushWarning] = useState<string>();
  const checking = useRef(false);
  const pushKey = session ? `jnt2_activity_push_${session.userId}_${deviceId}` : null;
  const rememberPush = (enabled: boolean) => {
    setPushEnabled(enabled);
    setPushWarning(undefined);
    if (pushKey) {
      try {
        if (enabled) localStorage.setItem(pushKey, 'on');
        else localStorage.removeItem(pushKey);
      } catch { /* The account registration is authoritative. */ }
    }
  };
  const [comments, setComments] = useState<Record<string, CommentItem[]>>({});
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const running = useRef<typeof identity | null>(null);
  const resetAccount = useCallback(() => {
    current.current = null;
    sessionRef.current = null;
    ++authAttempt.current;
    setLogin(null);
    setLinkSentTo(null);
    setAuthBusy(false);
    setMembers([]);
    setFeed([]);
    setComments({});
    setNotifications([]);
    setSeenAt(0);
    setError(null);
    setBusy(false);
    setPushEnabled(false);
    setPushWarning(undefined);
    setPushBusy(false);
    checking.current = false;
  }, []);

  const signOut = useCallback((changingLifter = false) => {
    const previous = sessionRef.current;
    resetAccount();
    pendingSignIn();
    saveLogin(null);
    if (pushKey) {
      try { localStorage.removeItem(pushKey); } catch { /* Storage may be disabled. */ }
    }
    if (previous && config) void deleteCommunityPush(config, previous, deviceId).catch(() => undefined);
    // The endpoint is shared with partner notifications. Retire it only when
    // handing the phone to someone else, when both links are being removed.
    if (changingLifter && navigator.serviceWorker?.getRegistration) {
      void navigator.serviceWorker.getRegistration().then(r => r?.pushManager?.getSubscription())
        .then(sub => sub?.unsubscribe()).catch(() => undefined);
    }
  }, [config, deviceId, pushKey, resetAccount]);

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key !== null && event.key !== SESSION_KEY && event.key !== 'jnt2_locked_profile') return;
      const saved = loadLogin();
      if (saved?.profileId !== profileId || saved?.session.userId !== sessionRef.current?.userId) resetAccount();
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [profileId, resetAccount]);

  const registerPush = useCallback(async (active: AuthSession, subscription: PushSubscription) => {
    if (!config || !isCurrent()) return;
    await saveCommunityPush(config, active, deviceId, subscription.toJSON());
    // A slow registration may have landed after the previous sign-out DELETE.
    if (!isCurrent() && sessionRef.current?.userId !== active.userId) {
      await deleteCommunityPush(config, active, deviceId);
    }
  }, [config, deviceId, isCurrent]);

  const refreshing = useRef<{ owner: AuthSession; result: Promise<AuthSession | null> } | null>(null);
  /** The current session, refreshed if needed. Signs out when the server refuses the refresh. */
  const usable = useCallback(async (): Promise<AuthSession | null> => {
    const current = sessionRef.current;
    if (!config || !current || !profileId || !isCurrent()) return null;
    if (refreshing.current?.owner !== current) {
      refreshing.current = { owner: current, result: freshSession(config, current) };
    }
    const request = refreshing.current;
    const next = await request.result.finally(() => { if (refreshing.current === request) refreshing.current = null; });
    if (!isCurrent()) return null;
    if (sessionRef.current !== current) return sessionRef.current?.userId === current.userId ? sessionRef.current : null;
    if (!next || next.userId !== current.userId) { signOut(); return null; }
    if (next !== current) {
      const refreshed = { profileId, session: next };
      saveLogin(refreshed);
      setLogin(refreshed);
      sessionRef.current = next;
    }
    return next;
  }, [config, profileId, isCurrent, signOut]);

  const sync = useCallback(async () => {
    if (!config || !profile || !isCurrent() || running.current === identity) return;
    running.current = identity;
    setBusy(true);
    try {
      const active = await usable();
      if (!active || !isCurrent()) return;
      const mine = await getHistory();
      if (!isCurrent()) return;
      await upsertMember(config, active, profile.name, profile.gender, snapshotFromHistory(profile, mine, Date.now(), deviceId));
      if (!isCurrent()) return;
      const [others, items, alerts] = await Promise.all([pullMembers(config, active), fetchFeed(config, active), fetchNotifications(config, active).catch(() => null)]);
      if (!isCurrent()) return;
      setMembers(others);
      setFeed(items);
      // The notification list needs the newest SQL block; without it the rest of Activity still works.
      if (alerts) setNotifications(alerts);
      setError(null);
    } catch (e) {
      if (isCurrent()) setError(navigator.onLine === false ? 'Offline. Community will update when you are back online.' : (e as Error).message);
    } finally {
      if (running.current === identity) running.current = null;
      if (isCurrent()) setBusy(false);
    }
  }, [config, profile, usable, getHistory, deviceId, identity, isCurrent]);

  useEffect(() => {
    if (!seenKey) { setSeenAt(0); setNotifications([]); return; }
    try { setSeenAt(Number(localStorage.getItem(seenKey)) || 0); } catch { setSeenAt(0); }
  }, [seenKey]);

  useEffect(() => {
    setPushEnabled(false);
    setPushBusy(false);
    setPushWarning(undefined);
    checking.current = false;
    if (!config || !pushKey || !readVapidKey()) return;
    let live = true;
    const refresh = async () => {
      if (document.hidden || checking.current) return;
      if (pushSupport() !== 'ready' || Notification.permission !== 'granted') {
        setPushEnabled(false);
        return;
      }
      checking.current = true;
      setPushBusy(true);
      try {
        const active = await usable();
        if (!live || !active || !isCurrent()) return;
        const endpoint = await communityEndpoint(config, active, deviceId);
        let optedIn = false;
        try { optedIn = localStorage.getItem(pushKey) === 'on'; } catch { /* server only */ }
        if (!live || !isCurrent()) return;
        if (!endpoint && !optedIn) { rememberPush(false); return; }
        const sub = await phoneSubscription('repair');
        if (!live || !sub || sessionRef.current?.userId !== active.userId) return;
        if (endpoint !== sub.endpoint) await registerPush(active, sub);
        if (live && isCurrent()) rememberPush(true);
      } catch {
        if (live && isCurrent()) {
          setPushEnabled(false);
          setPushWarning('Could not verify likes and comments. Reconnect online or tap to enable them.');
        }
      } finally {
        if (live && isCurrent()) { checking.current = false; setPushBusy(false); }
      }
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [pushKey, config, usable, deviceId, isCurrent, registerPush]);

  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(() => void syncRef.current(), 1500);
    return () => window.clearTimeout(timer);
  }, [session?.userId, history, profile]);

  useEffect(() => {
    if (!session) return;
    const refresh = () => { if (document.visibilityState === 'visible') void syncRef.current(); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [session?.userId]);

  const delivery = useActivityDelivery(config, session?.userId, profile?.id, usable, isCurrent, () => void syncRef.current());
  return {
    delivery,
    configured: Boolean(config),
    signedIn: Boolean(session),
    email: session?.email,
    userId: session?.userId,
    members, feed, busy, error, linkSentTo, authBusy,
    partnerPhoto: pairedAvatar(members, partners, session?.userId),
    notifications,
    unread: countUnread(notifications, seenAt),
    markNotificationsSeen: () => {
      const latest = notifications[0]?.createdAt ?? Date.now();
      setSeenAt(latest);
      if (seenKey) { try { localStorage.setItem(seenKey, String(latest)); } catch { /* the badge simply returns next visit */ } }
    },
    push: { support: readVapidKey() ? pushSupport() : 'not-configured', enabled: pushEnabled, busy: pushBusy, warning: pushWarning },
    enablePush: async () => {
      if (!config || !readVapidKey()) return 'Push is not configured in this build.';
      if (checking.current) return null;
      checking.current = true;
      setPushBusy(true);
      try {
        const subscription = await phoneSubscription('enable');
        const active = await usable();
        if (!active || active.userId !== session?.userId) return 'You are signed out.';
        if (!subscription) return 'Reconnect notifications on this phone.';
        await registerPush(active, subscription);
        if (isCurrent()) rememberPush(true);
        return null;
      } catch (e) { return (e as Error).message; } finally { if (isCurrent()) { checking.current = false; setPushBusy(false); } }
    },
    disablePush: async () => {
      if (!config || checking.current) return;
      checking.current = true;
      setPushBusy(true);
      try {
        const active = await usable();
        if (!active || active.userId !== session?.userId) return;
        await deleteCommunityPush(config, active, deviceId);
        if (isCurrent()) rememberPush(false);
      } catch (e) { if (isCurrent()) setPushWarning((e as Error).message); } finally { if (isCurrent()) { checking.current = false; setPushBusy(false); } }
    },
    signIn: async (email) => {
      if (!config || !profileId || !isCurrent()) return;
      const attempt = ++authAttempt.current;
      setError(null);
      setAuthBusy(true);
      pendingSignIn(profileId, email);
      try {
        await sendMagicLink(config, email.trim(), `${location.origin}${location.pathname}`);
        if (isCurrent() && attempt === authAttempt.current) setLinkSentTo(email.trim());
      } catch (e) {
        if (isCurrent() && attempt === authAttempt.current) { pendingSignIn(); setError((e as Error).message); }
      } finally { if (isCurrent() && attempt === authAttempt.current) setAuthBusy(false); }
    },
    verifyCode: async (code) => {
      if (!config || !linkSentTo || !profileId || !isCurrent()) return;
      const attempt = ++authAttempt.current;
      setError(null);
      setAuthBusy(true);
      try {
        const next = await verifyEmailCode(config, linkSentTo, code);
        if (!isCurrent() || attempt !== authAttempt.current) return;
        const verified = { profileId, session: next };
        pendingSignIn();
        saveLogin(verified);
        sessionRef.current = next;
        setLogin(verified);
        setLinkSentTo(null);
      } catch (e) {
        if (isCurrent() && attempt === authAttempt.current) setError((e as Error).message);
      } finally { if (isCurrent() && attempt === authAttempt.current) setAuthBusy(false); }
    },
    haveCode: (email) => { setError(null); setLinkSentTo(email.trim()); },
    cancelSignIn: () => { ++authAttempt.current; pendingSignIn(); setAuthBusy(false); setLinkSentTo(null); setError(null); },
    sessionForMessages: usable,
    signOut,
    refresh: () => void sync(),
    toggleLike: (id) => {
      const item = feed.find((entry) => entry.id === id);
      if (!config || !item || !isCurrent()) return;
      const liked = !item.likedByMe;
      // Optimistic: the count moves now and is corrected by the next refresh if the server refuses.
      setFeed((items) => items.map((entry) => (entry.id === id ? { ...entry, likedByMe: liked, likes: Math.max(0, entry.likes + (liked ? 1 : -1)) } : entry)));
      void (async () => {
        try {
          const active = await usable();
          if (active) await setLike(config, active, id, liked);
        } catch (e) { if (isCurrent()) { setError((e as Error).message); void syncRef.current(); } }
      })();
    },
    comments,
    loadComments: (activityId) => {
      if (!config) return;
      void (async () => {
        try {
          const active = await usable();
          if (!active) return;
          const list = await fetchComments(config, active, activityId);
          if (isCurrent()) setComments((all) => ({ ...all, [activityId]: list }));
        } catch (e) { if (isCurrent()) setError((e as Error).message); }
      })();
    },
    comment: async (activityId, body) => {
      if (!config) return 'Not connected.';
      if (!body.trim()) return 'Write a comment first.';
      try {
        const active = await usable();
        if (!active) return 'You are signed out. Sign in again to comment.';
        await addComment(config, active, activityId, body);
        if (!isCurrent()) return 'You are signed out.';
        // Show what the server actually holds, so a comment that did not stick cannot look posted.
        const list = await fetchComments(config, active, activityId);
        if (!isCurrent()) return 'You are signed out.';
        setComments((all) => ({ ...all, [activityId]: list }));
        setFeed((items) => items.map((entry) => (entry.id === activityId ? { ...entry, commentCount: list.length } : entry)));
        return null;
      } catch (e) { return (e as Error).message; }
    },
    removeComment: (activityId, commentId) => {
      if (!config || !isCurrent()) return;
      setComments((all) => ({ ...all, [activityId]: (all[activityId] ?? []).filter((item) => item.id !== commentId) }));
      setFeed((items) => items.map((entry) => (entry.id === activityId ? { ...entry, commentCount: Math.max(0, entry.commentCount - 1) } : entry)));
      void (async () => {
        try {
          const active = await usable();
          if (active) await deleteComment(config, active, commentId);
        } catch (e) { if (isCurrent()) { setError((e as Error).message); void syncRef.current(); } }
      })();
    },
    deletePost: (activityId) => {
      if (!config) return;
      setFeed((items) => items.filter((entry) => entry.id !== activityId));
      void (async () => {
        try {
          const active = await usable();
          if (active) {
            const sourceId = await removeActivityById(config, active, activityId);
            if (sourceId && isCurrent()) delivery.keepPrivate(sourceId);
          }
        } catch (e) { if (isCurrent()) { setError((e as Error).message); void syncRef.current(); } }
      })();
    },
  };
}

// The magic-link redirect must be consumed exactly once per page load, even under React strict mode.
let consumed: string | null | undefined;
function consumeAuthRedirectOnce(): string | null {
  if (consumed === undefined) consumed = consumeAuthRedirect();
  return consumed;
}
