import type { UserProfile, WorkoutSession } from '../types';
import { countResults, deriveHighlights, volumeInUnit } from './achievements';
import { addMonths, isDateKey, monthStartOf, todayKey } from './schedule';
import { trainingHistory } from './training';
import { validCompleted } from './sessionValidity';

/** Local to this pairing. Presence means the lifter explicitly enabled calendar and recap sharing. */
export interface PartnerPlan {
  proposedAt?: number;
  /** The proposed workout time being declined, so a new time starts a fresh invitation. */
  declinedAt?: number;
  encouragement?: { text: string; at: number };
}

export interface MonthRecap {
  month: string;
  days: number[];
  workouts: number;
  volumeLb: number;
  records: number;
}

export interface SharedPlan extends PartnerPlan {
  goal: number;
  current: MonthRecap;
  previous: MonthRecap;
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 8.64e15;
}

export function cleanPartnerPlan(input: unknown): PartnerPlan | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const { proposedAt, declinedAt, encouragement } = input as PartnerPlan;
  const result: PartnerPlan = {};
  if (timestamp(proposedAt)) result.proposedAt = proposedAt;
  else if (timestamp(declinedAt)) result.declinedAt = declinedAt;
  if (encouragement && timestamp(encouragement.at) && typeof encouragement.text === 'string') {
    const text = encouragement.text.trim();
    if (text.length && text.length <= 80 && !/[\x00-\x1f<>]/.test(text)) result.encouragement = { text, at: encouragement.at };
  }
  return result;
}

function currentPlan(plan: PartnerPlan | undefined, now: number): PartnerPlan {
  const current = cleanPartnerPlan(plan) ?? {};
  if (current.proposedAt && current.proposedAt <= now) delete current.proposedAt;
  if (current.declinedAt && current.declinedAt <= now) delete current.declinedAt;
  return current;
}

export type MeetingState =
  | { kind: 'idle'; mine?: never; other?: never }
  | { kind: 'offered' | 'declinedByPartner'; mine: number; other?: never }
  | { kind: 'incoming' | 'declinedByMe'; mine?: never; other: number }
  | { kind: 'confirmed' | 'alternatives'; mine: number; other: number };

/** Each lifter owns one response. Only two matching future times confirm a workout. */
export function meetingState(mine: PartnerPlan | undefined, other: PartnerPlan | undefined, now: number): MeetingState {
  const local = currentPlan(mine, now);
  const remote = currentPlan(other, now);
  const myTime = local.proposedAt;
  const theirTime = remote.proposedAt;
  if (myTime && theirTime) {
    return { kind: myTime === theirTime ? 'confirmed' : 'alternatives', mine: myTime, other: theirTime };
  }
  if (myTime) return { kind: remote.declinedAt === myTime ? 'declinedByPartner' : 'offered', mine: myTime };
  if (theirTime) return { kind: local.declinedAt === theirTime ? 'declinedByMe' : 'incoming', other: theirTime };
  return { kind: 'idle' };
}

function cleanMonth(input: unknown): MonthRecap | undefined {
  if (!input || typeof input !== 'object') return;
  const { month, workouts, days, volumeLb, records } = input as MonthRecap;
  if (!isDateKey(month) || !month.endsWith('-01') || !Array.isArray(days) || days.length > 31
    || days.some((day, i) => !Number.isInteger(day) || day < 1 || day > 31 || (i > 0 && day <= days[i - 1])
      || !isDateKey(month.slice(0, 8) + String(day).padStart(2, '0')))
    || ![workouts, volumeLb, records].every(value => Number.isSafeInteger(value) && value >= 0)
    || workouts < days.length || (workouts > 0 && !days.length)) return;
  return { month, workouts, days, volumeLb, records };
}

export function parseSharedPlan(input: unknown): SharedPlan | undefined {
  const plan = cleanPartnerPlan(input);
  if (!plan) return;
  const data = input as SharedPlan;
  const { goal } = data;
  const current = cleanMonth(data.current);
  const previous = cleanMonth(data.previous);
  if (!current || !previous || previous.month !== addMonths(current.month, -1)
    || !Number.isInteger(goal) || goal < 1 || goal > 28) return;
  return { ...plan, current, previous, goal };
}

export function sharedPlan(profile: UserProfile, history: WorkoutSession[], now: number, plan: PartnerPlan,
  highlights?: ReturnType<typeof deriveHighlights>): SharedPlan {
  const sessions = trainingHistory(history, profile.id, now).filter(validCompleted);
  const results = highlights ?? deriveHighlights(sessions);
  const month = monthStartOf(todayKey(now));
  function recap(start: string): MonthRecap {
    let volume = 0;
    let workouts = 0;
    let records = 0;
    const days = new Set<number>();
    for (const session of sessions) {
      const day = todayKey(session.completedTime!);
      if (monthStartOf(day) !== start) continue;
      days.add(Number(day.slice(-2)));
      workouts++;
      volume += volumeInUnit(session, 'lb');
      records += countResults(results.get(session.sessionId)?.results ?? [], 'all_time_pr');
    }
    return { month: start, days: [...days].sort((a, b) => a - b), volumeLb: Math.round(volume), records, workouts };
  }
  const proposal = currentPlan(plan, now);
  const goal = profile.training?.monthlyGoal ?? Math.min(28, 4 * (profile.weeklyGoalSessions ?? 4));
  return { ...proposal, goal, current: recap(month), previous: recap(addMonths(month, -1)) };
}

export function partnerMilestones(mine: SharedPlan, other?: SharedPlan) {
  if (!other || mine.current.month !== other.current.month) return [];
  const count = mine.current.days.filter(day => other.current.days.includes(day)).length;
  const matchedGoal = mine.goal === other.goal && Math.min(mine.current.days.length, other.current.days.length) >= mine.goal;
  return [
    { label: 'Same day', description: 'Both trained on one date', earned: count >= 1 },
    { label: 'Four together', description: 'Four matching dates', earned: count >= 4 },
    { label: 'Goal partners', description: 'Both reached the shared goal', earned: matchedGoal },
  ];
}
