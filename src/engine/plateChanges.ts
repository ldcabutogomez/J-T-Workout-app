import type { PlateStock } from './equipment';

export type Stack = { plate: number; countPerSide: number }[];
export type PlatePlan = { stack: Stack; total: number; exact: boolean };

/**
 * Balanced stacks with limited pairs. Find the fewest plates for an exact
 * total, or the nearest lower total. Integer ticks keep microplates exact.
 * One grid per denomination records how to reconstruct the selected stack.
 */
export function planPlates(target: number, bar: number, inventory: PlateStock[]): PlatePlan | null {
  if (!Number.isFinite(target) || target < bar || target > 5000 || !Number.isFinite(bar) || bar < 0) return null;
  const limit = Math.floor((target - bar) * 10 + 1e-7);
  const stock = [...inventory].sort((a, b) => b.plate - a.plate);
  const costs = new Uint16Array(limit + 1).fill(65535);
  costs[0] = 0;
  const take = stock.map(({ plate, pairs }) => {
    const tick = Math.round(plate * 20);
    const uses = new Uint8Array(limit + 1);
    // Binary bundles of 1, 2, 4, ... keep the bounded search small even
    // when a gym has many pairs. Keep larger plates on equal cost.
    for (let bundle = 1; pairs > 0; bundle *= 2) {
      const count = Math.min(bundle, pairs);
      pairs -= count;
      const weight = count * tick;
      for (let i = limit; i >= weight; i--) {
        if (costs[i - weight] + count < costs[i]) {
          costs[i] = costs[i - weight] + count;
          uses[i] = uses[i - weight] + count;
        }
      }
    }
    return uses;
  });
  let cursor = limit;
  while (cursor > 0 && costs[cursor] === 65535) cursor--;
  const total = Number((bar + cursor / 10).toFixed(6));
  const stack: Stack = [];
  for (let i = stock.length - 1; i >= 0; i--) {
    const countPerSide = take[i][cursor];
    if (!countPerSide) continue;
    stack.unshift({ plate: stock[i].plate, countPerSide });
    cursor -= Math.round(stock[i].plate * 20) * countPerSide;
  }
  return { stack, total, exact: Math.abs(total - target) < 1e-7 };
}

/** Actual off/on sequence including outer plates that must be put back. */
export function changesPerSide(current: Stack, target: Stack) {
  const expand = (stack: Stack) => stack.flatMap(p => Array<number>(p.countPerSide).fill(p.plate));
  const from = expand(current);
  const to = expand(target);
  let common = 0;
  while (common < Math.min(from.length, to.length) && from[common] === to[common]) common++;
  return { remove: from.slice(common).reverse(), add: to.slice(common) };
}
