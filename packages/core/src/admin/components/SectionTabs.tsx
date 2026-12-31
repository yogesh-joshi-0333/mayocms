import { brandStyle } from '../ui';

interface Props<T extends string> {
  /** Names the group for screen readers, e.g. "Tools sections". */
  label: string;
  tabs: ReadonlyArray<readonly [T, string]>;
  active: T;
  onSelect: (id: T) => void;
  color?: string;
}

/** The row of section buttons on a long screen (Settings, Tools). */
export function SectionTabs<T extends string>({ label, tabs, active, onSelect, color }: Props<T>) {
  return (
    <div className="flex gap-2 flex-wrap" role="group" aria-label={label}>
      {tabs.map(([id, name]) => (
        <button
          key={id}
          type="button"
          aria-pressed={active === id}
          onClick={() => onSelect(id)}
          className={`px-3.5 py-1.5 rounded text-xs font-semibold transition ${
            active === id ? 'text-white' : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
          }`}
          style={active === id ? brandStyle(color) : undefined}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
