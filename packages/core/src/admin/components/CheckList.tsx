import { useState } from 'react';

/** A long list gets a box to find a choice by name. */
const FIND_FROM = 12;

/** Choices as tick boxes. What is ticked stays in sight while you search. */
export function CheckList({ labelledBy, value, options, onChange, empty }: { labelledBy: string; value: string[]; options: Array<[id: string, label: string]>; onChange: (v: string[]) => void; empty: string }) {
  const [find, setFind] = useState('');
  if (options.length === 0) return <p className="text-xs text-slate-400">{empty}</p>;
  const wanted = find.trim().toLowerCase();
  const shown = options.filter(([id, label]) => !wanted || value.includes(id) || label.toLowerCase().includes(wanted));
  return (
    <div className="space-y-2">
      {options.length > FIND_FROM && (
        <input
          type="search"
          aria-label="Find in the list"
          placeholder={`Find in ${options.length}`}
          value={find}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} // it sits in a form: Enter must not save
          className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
        />
      )}
      <div role="group" aria-labelledby={labelledBy} className="max-h-56 overflow-y-auto space-y-1.5 rounded border border-slate-700 bg-slate-950 p-3">
        {shown.map(([id, label]) => (
          <label key={id} className="flex items-center gap-2 text-sm text-slate-200">
            <input type="checkbox" checked={value.includes(id)} onChange={(e) => onChange(e.target.checked ? [...value, id] : value.filter((x) => x !== id))} />
            {label}
          </label>
        ))}
        {shown.length === 0 && <p className="text-xs text-slate-400">Nothing with this name.</p>}
      </div>
    </div>
  );
}
