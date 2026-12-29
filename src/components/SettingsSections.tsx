import { createContext, useContext, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

type Display = { all?: boolean; sections: Record<string, boolean> };
const Categories = createContext<{
  display: Display;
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

export function SettingsSections({ profileId, children }: { profileId: string; children: ReactNode }) {
  const key = 'jnt2_settings_sections:' + profileId;
  const [display, setDisplay] = useState(() => readDisplay(key));
  function save(value: Display) {
    setDisplay(value);
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Device preference only. */ }
  }
  return (
    <Categories.Provider value={{ display, save }}>
      <div className="settings-title">
        <h1 className="coast-title">Settings</h1>
        <div role="group" aria-label="Settings categories">
          <button type="button" onClick={() => save({ all: false, sections: {} })}>Collapse all</button>
          <button type="button" onClick={() => save({ all: true, sections: {} })}>Expand all</button>
        </div>
      </div>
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
  return { open, toggle };
}

interface SectionProps {
  id: string;
  title: string;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function SettingsSection({ id, title, icon, className = '', children }: SectionProps) {
  const { open, toggle } = useSettingsSection(id);
  return (
    <section id={id} className={'card settings-section ' + className} aria-label={title}>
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
