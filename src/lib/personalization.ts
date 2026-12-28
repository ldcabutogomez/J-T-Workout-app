export const WALLPAPERS = {
  shore: 'Shore Acres', alpine: 'Alpine', pacific: 'Pacific', evergreen: 'Evergreen', dusk: 'Dusk', minimal: 'Minimal',
} as const;
export type Wallpaper = keyof typeof WALLPAPERS;
export const CARDS = {
  plan: 'Next workout', outlook: 'Session outlook', week: 'Training week', goal: 'Weekly goal',
  runs: 'Running', prescription: 'Workbook prescription',
} as const;
export type DashboardCard = keyof typeof CARDS;
export const DEFAULT_CARDS = Object.keys(CARDS) as DashboardCard[];

export function cleanWallpaper(value: unknown) {
  return typeof value === 'string' && Object.hasOwn(WALLPAPERS, value) ? value as Wallpaper : undefined;
}

export function cleanDashboardOrder(value: unknown): DashboardCard[] | undefined {
  if (!Array.isArray(value) || value.length !== DEFAULT_CARDS.length || new Set(value).size !== value.length) return;
  if (value.every(key => typeof key === 'string' && Object.hasOwn(CARDS, key))) return value.slice();
}

export function moveCard(order: DashboardCard[], from: number, delta: 1 | -1) {
  const copy = [...order];
  const to = from + delta;
  if (copy[from] && copy[to]) [copy[from], copy[to]] = [copy[to], copy[from]];
  return copy;
}
