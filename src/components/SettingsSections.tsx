import { createContext, useContext, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

type Display = { all?: boolean; sections: Record<string, boolean> };
const Categories = createContext<{
  display: Display;
  matches?: string[];
  save: (value: Display) => void;
} | null>(null);

function readDisplay(key: string): Display {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (value?.sections && typeof value.sections === 'object' && !Array.isArray(value.sections)
        && Object.values(value.sections).every(open => typeof open === 'boolean')
        && (value.all === undefined || typeof value.all === 'boolean')) return value;
  } catch { /* The controls still work when storage is unavailable. */ }
  return { sections: {} };
}

/** Preserve existing lifters' choices. Start new profiles in the compact view. */
export function initializeSettingsDisplay(profileId: string) {
  try {
    const key = 'jnt2_settings_sections:' + profileId;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ all: false, sections: {} }));
  } catch { /* Device preference only. */ }
}

// Search the available controls, including collapsed sections, without remounting forms.
function matchingSections(query: string) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const synonyms: Record<string, string> = {
    appearance: 'background wallpaper color accent dashboard',
    'training-days': 'calendar reschedule',
    notifications: 'alerts reminders push',
    backups: 'restore export import',
    'gym-profiles': 'machines dumbbells plates',
    'feedback-rewards': 'vibration sound',
    'system-status': 'system version update offline',
  };
  return [...document.querySelectorAll<HTMLElement>('.preferences [data-setting]')].filter(section => {
    const text = (section.textContent + ' ' + (synonyms[section.id] ?? '')).toLowerCase();
    return words.every(word => text.includes(word));
  }).map(section => section.id);
}

export function SettingsSections({ profileId, children }: { profileId: string; children: ReactNode }) {
  const key = 'jnt2_settings_sections:' + profileId;
  const [display, setDisplay] = useState(() => readDisplay(key));
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<string[]>();
  const [filtered, setFiltered] = useState<Display>({ all: true, sections: {} });
  function search(text: string) {
    setQuery(text);
    setFiltered({ all: true, sections: {} });
    setMatches(text.trim() ? matchingSections(text) : undefined);
  }
  function save(value: Display) {
    if (matches) { setFiltered(value); return; }
    setDisplay(value);
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Device preference only. */ }
  }
  return (
    <Categories.Provider value={{ display: matches ? filtered : display, matches, save }}>
      <div className="settings-title">
        <h1 className="coast-title">Settings</h1>
        <div role="group" aria-label="Settings categories">
          <button type="button" onClick={() => save({ all: false, sections: {} })}>Collapse all</button>
          <button type="button" onClick={() => save({ all: true, sections: {} })}>Expand all</button>
        </div>
      </div>
      <div className="settings-search">
        <input className="field" type="search" aria-label="Search settings" placeholder="Search settings"
          value={query} onChange={event => search(event.target.value)} />
        {query && <button type="button" id="clear-settings-search" onClick={() => search('')}>Clear</button>}
      </div>
      {matches && <p role="status" className="text-sm text-muted">{matches.length
        ? `${matches.length} matching ${matches.length === 1 ? 'category' : 'categories'}`
        : 'No settings found. Try another search.'}</p>}
      {children}
    </Categories.Provider>
  );
}

export function useSettingsSection(id: string, initiallyOpen = true) {
  const context = useContext(Categories);
  const [local, setLocal] = useState(initiallyOpen);
  const open = context?.display.sections[id] ?? context?.display.all ?? local;
  function toggle() {
    if (!context) return setLocal(!open);
    const { display, save } = context;
    save({ ...display, sections: { ...display.sections, [id]: !open } });
  }
  return { open, toggle, hidden: !!context?.matches && !context.matches.includes(id) };
}

interface SectionProps {
  id: string;
  title: string;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function SettingsSection({ id, title, icon, className = '', children }: SectionProps) {
  const { open, toggle, hidden } = useSettingsSection(id);
  return (
    <section id={id} data-setting hidden={hidden} className={'card settings-section ' + className} aria-label={title}>
      <h2>
        <button type="button" aria-expanded={open} aria-controls={id + '-body'} onClick={toggle}>
          {icon}{title}<ChevronDown size={19} className="settings-chevron" aria-hidden />
        </button>
      </h2>
      {/* Leave unfinished forms and ongoing status checks mounted across toggles. */}
      <div id={id + '-body'} className="space-y-3" hidden={!open}>{children}</div>
    </section>
  );
}

/** Follow a prompt even if its destination was previously collapsed. */
export function revealSetting(id: string) {
  const clear = document.getElementById('clear-settings-search');
  if (clear) {
    clear.click();
    requestAnimationFrame(() => revealSetting(id));
    return;
  }
  const heading = document.getElementById(id)?.querySelector<HTMLButtonElement>('h2 button');
  if (!heading) return;
  if (heading.getAttribute('aria-expanded') === 'false') heading.click();
  requestAnimationFrame(() => {
    heading.focus({ preventScroll: true });
    heading.closest('section')?.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'start',
    });
  });
}
