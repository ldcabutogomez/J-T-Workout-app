import type { AppearanceMode, ColorTheme, SeasonalTheme } from '../types';

export const COLOR_THEMES: readonly ColorTheme[] = ['lavender', 'blue', 'vermilion', 'forest', 'rose'];
export const THEME_STORAGE_KEY = 'jnt2_color_theme';

/**
 * Picker swatches and browser-chrome colors. The real palettes live in index.css; tests/themes.test.ts
 * checks that `paper` and `accent` here match them.
 */
export const THEMES: Record<ColorTheme, { label: string; paper: string; accent: string; darkAccent: string }> = {
  lavender: { label: 'Lavender', paper: '#f3eff9', accent: '#7b4fc4', darkAccent: '#c5adff' },
  blue: { label: 'Blue', paper: '#f4f7fa', accent: '#00677d', darkAccent: '#89e5ff' },
  vermilion: { label: 'Vermilion', paper: '#f6f5f4', accent: '#d63d16', darkAccent: '#ff956e' },
  forest: { label: 'Forest', paper: '#eef4ee', accent: '#1f7a4a', darkAccent: '#81e1b1' },
  rose: { label: 'Rose', paper: '#f9eff3', accent: '#b8265f', darkAccent: '#ff9ac3' },
};

export const isColorTheme = (value: unknown): value is ColorTheme =>
  typeof value === 'string' && (COLOR_THEMES as readonly string[]).includes(value);

/** Profiles saved before accent choices existed keep their original colors. */
export function defaultThemeForId(profileId: string): ColorTheme {
  if (profileId === 'partner-1') return 'lavender';
  if (profileId === 'partner-2') return 'blue';
  return 'vermilion';
}

export function themeForProfile(profile: { id: string; colorTheme?: ColorTheme }): ColorTheme {
  return profile.colorTheme ?? defaultThemeForId(profile.id);
}

/** Switches the whole app by changing which set of CSS variables is active. */
export function applyTheme(theme: ColorTheme): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // The saved theme only prevents a flash on the next load; the app works without it.
  }
}

export function applyAppearance(profile: { id: string; wallpaper?: string; colorTheme?: ColorTheme; appearanceMode?: AppearanceMode; seasonalTheme?: SeasonalTheme }): void {
  document.documentElement.dataset.wallpaper = profile.wallpaper ?? 'shore';
  const theme = themeForProfile(profile);
  applyTheme(theme);
  const requested = profile.appearanceMode ?? 'system';
  const dark = requested === 'dark' || (requested === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.mode = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#080b0f' : THEMES[theme].paper);
  try { localStorage.setItem('jnt2_appearance', requested); } catch { /* Pre-paint hint only. */ }
  const seasonal = profile.seasonalTheme ?? 'none';
  if (seasonal === 'none') delete document.documentElement.dataset.seasonal;
  else document.documentElement.dataset.seasonal = seasonal;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', dark ? 'dark' : 'light');
}
