import { calculateSetLoad, resolveTrainingMax } from '../engine/jnt2Engine';
import type { ExerciseSlotPrescription, ProgramSetPrescription, UserProfile } from '../types';

function loadDescription(set: ProgramSetPrescription, slot: ExerciseSlotPrescription, profile: UserProfile): string {
  if (!set.percentage) return 'choose your load';
  const percent = Number((set.percentage * 100).toFixed(4)) + '%';
  const basis = set.loadBasis;
  if (basis.kind === 'achieved_rm') return `${percent} of today’s achieved RM load`;
  if (basis.kind !== 'training_max') return 'choose your load';
  const lift = basis.variationId ? slot.exerciseName : basis.key.replace('_', ' ');
  const { defaulted } = resolveTrainingMax(profile, basis.key, basis.block, basis.variationId);
  const source = `Block ${defaulted ? 1 : basis.block} ${lift} TM${defaulted ? ' (Block 2 default)' : ''}`;
  const load = calculateSetLoad(set, profile);
  return `${percent} of ${source} · ${load === null ? 'TM needed for loads' : load + ' ' + profile.unit}`;
}

/** Use the same set rows as the logger. The attempt never inherits a follow-up percentage. */
export function prescriptionSummary(slot: ExerciseSlotPrescription, profile: UserProfile): string[] {
  const sets = slot.prescribedSets;
  const first = sets[0];
  if (!first) return slot.notes ? [slot.notes] : [];
  const lines: string[] = [];
  if (first.type === 'straight') {
    const load = loadDescription(first, slot, profile);
    if (slot.swappedFrom && first.loadBasis.kind === 'user_selected') {
      return [`Custom replacement for ${slot.swappedFrom.exerciseName}`, `${sets.length} × ${first.prescribedReps} straight sets · ${load}`];
    }
    lines.push(`${sets.length} × ${first.prescribedReps} at ${load}`);
  } else {
    lines.push(`${first.prescribedReps}RM ${first.type === 'test' ? 'test' : 'attempt'} · choose your load`);
    const next = sets[1];
    if (next?.type === 'backoff') {
      const amrap = sets.at(-1)?.amrapOptional ? ' · optional AMRAP on the final set' : '';
      lines.push(`Then ${sets.length - 1} × ${next.prescribedReps} at ${loadDescription(next, slot, profile)}${amrap}`);
    } else if (next?.type === 'mrs') {
      lines.push(`Then ${sets.length - 1} additional MRS at the same load (${sets.length} logged sets)`);
    }
  }
  // Explain the standing source choices without changing either the prescription or credit.
  const { day, week, tier } = slot;
  if (day === 3 && tier === (week <= 6 ? 'T1' : 'T2a')) {
    lines.push('The program uses Back Squat here in place of the workbook’s Front Squat.');
  }
  if (day === 4 && tier === 'T2a' && week >= 2 && week <= 5) {
    lines.push('Both units follow the lb sheet here. The kg sheet lists 4 × 10.');
  }
  if (slot.ambiguity && first.type === 'test') {
    lines.push('Choosing rest here leaves the workout partial (½ credit if you log the main test).');
  }
  return lines;
}
