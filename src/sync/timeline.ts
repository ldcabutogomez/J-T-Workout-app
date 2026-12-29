import { countResults, deriveHighlights, volumeInUnit } from '../engine/achievements';
import { programExercises } from '../engine/extras';
import { completedSetCount, validCompleted } from '../engine/sessionValidity';
import { isJpegDataUrl } from '../lib/avatar';
import { workoutElapsedMs } from '../lib/workoutTimer';
import type { WorkoutSession } from '../types';
import { getDeviceId, loadPairing, readCloudConfig } from './cloud';

const MAX_CHARS = 220_000;
const OWNER = 'jnt2_timeline_owner';

export interface Recap {
  title: string;
  sets: number;
  volumeLb: number;
  minutes: number;
  prs: number;
  performedAt: number;
}

type Contribution = { id: string; caption?: string; photo?: string; recap?: Recap };
export type TimelineItem = Contribution & { createdAt: string; mine: boolean; device: string };
type Pair = { profileId: string; code: string };
type Action = { action: 'list'; before?: string } | { action: 'delete'; id: string } | ({ action: 'share' } & Contribution);

export function recapTitle(session: WorkoutSession) {
  const name = session.workoutKind === 'custom' ? session.customName : programExercises(session)[0]?.exerciseName;
  return (name?.trim() || 'Workout').slice(0, 72);
}

// Deliberately enumerate six fields. Never serialize notes, set logs, profile IDs
// or an existing Activity post into a timeline item.
export function recapFor(session: WorkoutSession, history: WorkoutSession[]): Recap | undefined {
  if (!validCompleted(session) || !session.completedTime || !completedSetCount(session)) return;
  const records = deriveHighlights(history.filter(row => row.profileId === session.profileId)).get(session.sessionId);
  return {
    title: recapTitle(session),
    sets: completedSetCount(session),
    volumeLb: Math.round(volumeInUnit(session, 'lb')),
    minutes: Math.round(workoutElapsedMs(session, session.completedTime) / 60_000),
    prs: countResults(records?.results ?? [], 'all_time_pr'),
    performedAt: session.completedTime,
  };
}

/** Re-encode pixels only. Preserve the photo's aspect ratio and remove EXIF metadata. */
export async function timelinePhoto(file: File) {
  if (!/^image\/(jpeg|png|webp|heic|heif|avif)$/i.test(file.type) || file.size > 25_000_000) {
    throw new Error('Choose a photo under 25 MB.');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    for (const edge of [960, 720, 480]) {
      const scale = Math.min(1, edge / longest);
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) break;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.86, 0.72, 0.56]) {
        const data = canvas.toDataURL('image/jpeg', quality);
        if (isJpegDataUrl(data, MAX_CHARS)) return data;
      }
    }
  } catch { /* Unsupported files do not leave this browser. */ }
  finally { URL.revokeObjectURL(url); }
  throw new Error('Could not read this photo. Try a JPEG or PNG.');
}

function isItem(value: unknown): value is TimelineItem {
  if (!value || typeof value !== 'object') return false;
  const { id, device, createdAt, mine, caption, photo, recap } = value as TimelineItem;
  if (typeof id !== 'string' || !id || typeof device !== 'string' || typeof mine !== 'boolean'
    || typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))
    || (caption != null && (typeof caption !== 'string' || caption.length > 240))
    || (photo != null && !isJpegDataUrl(photo, MAX_CHARS))) return false;
  if (recap != null && (!recap || typeof recap.title !== 'string' || recap.title.length > 72
    || ![recap.sets, recap.volumeLb, recap.minutes, recap.prs, recap.performedAt].every(n => Number.isSafeInteger(n) && n >= 0)
    || !Number.isFinite(new Date(recap.performedAt).getTime()))) return false;
  return !!(photo || recap);
}

export function stillPaired({ code, profileId }: Pair) {
  const now = loadPairing();
  return !!code && now.code === code && now.profileId === profileId;
}

// Unlike the public device ID, this credential is local to the installation.
// Refuse to post if storage cannot persist it for a future delete.
function getOwnerKey() {
  try {
    let key = localStorage.getItem(OWNER);
    if (!key) {
      key = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(OWNER, key);
    }
    if (/^[a-f0-9]{32}$/.test(key) && localStorage.getItem(OWNER) === key) return key;
  } catch { /* No storage. */ }
  throw new Error('Allow device storage to open your private timeline.');
}

export async function timelineRequest(pair: Pair, request: Action, signal: AbortSignal) {
  const config = readCloudConfig();
  if (!config || !stillPaired(pair)) throw new Error('Check your partner link on this phone.');
  const ownerKey = getOwnerKey();
  const response = await fetch(config.url + '/functions/v1/partner-timeline', {
    method: 'POST', signal, cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers: {
      'Content-Type': 'application/json', apikey: config.anonKey,
      ...(config.anonKey.startsWith('eyJ') ? { Authorization: 'Bearer ' + config.anonKey } : {}),
    },
    body: JSON.stringify({ ...request, code: pair.code, device: getDeviceId(), ownerKey }),
  });
  const result = response.ok ? await response.json() : null;
  if (!result?.ok || !stillPaired(pair) || signal.aborted) throw new Error('Timeline unavailable.');
  if (request.action !== 'list') return;
  if (!Array.isArray(result.items) || typeof result.more !== 'boolean') throw new Error('Invalid timeline.');
  const items: TimelineItem[] = result.items.filter(isItem);
  return { items, more: result.more && items.length > 0 };
}
