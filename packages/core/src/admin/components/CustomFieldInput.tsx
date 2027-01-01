/**
 * Editor input for one custom field. Every field type gets a real control:
 * select/multiselect use the field's options, relation lists posts of the linked post type
 * (options[0]), repeater uses options as its column names, json is validated as you type.
 */
import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { CustomFieldDefinition } from '../types';
import { isPictureUrl } from '../../shared/picture-url';

const input = 'w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs';

export function fieldOptions(field: Pick<CustomFieldDefinition, 'optionsJson'>): string[] {
  try {
    const parsed = JSON.parse(field.optionsJson ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

interface Props {
  field: CustomFieldDefinition;
  value: unknown;
  onChange: (value: unknown) => void;
  /** Opens the media library; the chosen asset comes back through onChange. */
  onBrowseMedia: () => void;
}

function RelationInput({ field, value, onChange }: Pick<Props, 'field' | 'value' | 'onChange'>) {
  const target = fieldOptions(field)[0] ?? 'post';
  const [posts, setPosts] = useState<Array<{ id: string; title: string }>>([]);
  useEffect(() => {
    void fetch(`/api/v1/content/${encodeURIComponent(target)}?limit=100`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { data?: { items: Array<{ id: string; title: string }> } } | null) => setPosts(j?.data?.items ?? []));
  }, [target]);
  const selected = Array.isArray(value) ? (value as string[]) : typeof value === 'string' && value ? [value] : [];
  if (posts.length === 0) return <p className="text-xs text-slate-400">No published {target} items to link yet.</p>;
  return (
    <div role="group" aria-labelledby={`cf-${field.fieldKey}-label`} className="max-h-40 overflow-y-auto space-y-1 rounded border border-slate-700 bg-slate-950 p-2">
      {posts.map((p) => (
        <label key={p.id} className="flex items-center gap-2 text-xs text-slate-200">
          <input
            type="checkbox"
            checked={selected.includes(p.id)}
            onChange={(e) => onChange(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))}
          />
          {p.title}
        </label>
      ))}
    </div>
  );
}

function RepeaterInput({ field, value, onChange }: Pick<Props, 'field' | 'value' | 'onChange'>) {
  const columns = fieldOptions(field).length ? fieldOptions(field) : ['value'];
  const rows = Array.isArray(value) ? (value as Array<Record<string, string>>) : [];
  const setCell = (r: number, col: string, v: string) => onChange(rows.map((row, i) => (i === r ? { ...row, [col]: v } : row)));
  return (
    <div role="group" aria-labelledby={`cf-${field.fieldKey}-label`} className="space-y-2">
      {rows.map((row, r) => (
        <div key={r} className="flex gap-2 items-center">
          {columns.map((col) => (
            <input key={col} type="text" aria-label={`${field.fieldLabel} row ${r + 1} ${col}`} placeholder={col} value={row[col] ?? ''} onChange={(e) => setCell(r, col, e.target.value)} className={input} />
          ))}
          <button type="button" aria-label={`Remove row ${r + 1}`} onClick={() => onChange(rows.filter((_, i) => i !== r))} className="p-1.5 rounded text-slate-400 hover:text-red-400">
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rows, Object.fromEntries(columns.map((c) => [c, '']))])} className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200">
        <Plus className="w-3 h-3" aria-hidden="true" /> Add row
      </button>
    </div>
  );
}

function JsonInput({ field, value, onChange }: Pick<Props, 'field' | 'value' | 'onChange'>) {
  const [text, setText] = useState(() => (value === undefined || value === '' ? '' : JSON.stringify(value, null, 2)));
  const [bad, setBad] = useState(false);
  return (
    <>
      <textarea
        id={`cf-${field.fieldKey}`}
        rows={5}
        value={text}
        aria-invalid={bad}
        onChange={(e) => {
          setText(e.target.value);
          if (!e.target.value.trim()) return (setBad(false), onChange(''));
          try {
            onChange(JSON.parse(e.target.value) as unknown);
            setBad(false);
          } catch {
            setBad(true);
          }
        }}
        className={`${input} font-mono`}
      />
      {bad && <p className="text-xs text-red-300 mt-1">Not valid JSON yet; the last valid value is kept.</p>}
    </>
  );
}

/** What was chosen: the picture, or the file's name (a `media` field stores only the id). */
function ChosenFile({ value }: { value: string }) {
  const [asset, setAsset] = useState<{ id: string; url: string } | null>(null);
  const isId = /^[\w-]{10,}$/.test(value);
  useEffect(() => {
    if (!isId) return;
    let live = true;
    void fetch(`/api/v1/media/${value}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { data?: { id: string; url: string } } | null) => live && setAsset(j?.data ?? null))
      .catch(() => live && setAsset(null));
    return () => {
      live = false;
    };
  }, [value, isId]);
  const url = isId ? (asset?.id === value ? asset.url : '') : value;
  const picture: boolean = isPictureUrl(url);
  if (!url) return null;
  return picture ? <img src={url} alt="" className="h-10 w-12 rounded object-cover shrink-0" /> : <span className="text-xs text-slate-300 truncate max-w-[40%]">{url.split('/').pop()}</span>;
}

export function CustomFieldInput({ field, value, onChange, onBrowseMedia }: Props) {
  const id = `cf-${field.fieldKey}`;
  const str = value === undefined || value === null ? '' : String(value);
  switch (field.fieldType) {
    case 'boolean':
      return <input id={id} type="checkbox" checked={value === true || value === 'true'} onChange={(e) => onChange(e.target.checked)} />;
    case 'textarea':
      return <textarea id={id} rows={4} required={field.isRequired} value={str} onChange={(e) => onChange(e.target.value)} className={input} />;
    case 'number':
      return <input id={id} type="number" required={field.isRequired} value={str} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} className={input} />;
    case 'date':
      return <input id={id} type="date" required={field.isRequired} value={str} onChange={(e) => onChange(e.target.value)} className={input} />;
    case 'select':
      return (
        <select id={id} required={field.isRequired} value={str} onChange={(e) => onChange(e.target.value)} className={input}>
          <option value="">— Choose —</option>
          {fieldOptions(field).map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
      );
    case 'multiselect': {
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div role="group" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-3">
          {fieldOptions(field).map((o) => (
            <label key={o} className="flex items-center gap-1.5 text-xs text-slate-200">
              <input type="checkbox" checked={selected.includes(o)} onChange={(e) => onChange(e.target.checked ? [...selected, o] : selected.filter((v) => v !== o))} />
              {o}
            </label>
          ))}
        </div>
      );
    }
    case 'image':
    case 'media':
      return (
        <div className="flex gap-2 items-center">
          <ChosenFile value={str} />
          <input id={id} type="text" value={str} onChange={(e) => onChange(e.target.value)} placeholder={field.fieldType === 'image' ? '/uploads/...' : 'Media asset ID'} className={`flex-1 ${input}`} />
          <button type="button" onClick={onBrowseMedia} className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200">
            Browse
          </button>
        </div>
      );
    case 'relation':
      return <RelationInput field={field} value={value} onChange={onChange} />;
    case 'repeater':
      return <RepeaterInput field={field} value={value} onChange={onChange} />;
    case 'json':
      return <JsonInput field={field} value={value} onChange={onChange} />;
    default:
      return <input id={id} type="text" required={field.isRequired} value={str} onChange={(e) => onChange(e.target.value)} className={input} />;
  }
}
