/**
 * Colour chooser: preset swatches plus a custom colour. With `allowMix`, the custom choice is two
 * colours mixed into a gradient (stored as "#aaaaaa,#bbbbbb").
 */
import { accentStyle } from '../../shared/contrast';

interface ColorPaletteProps {
  label: string;
  value: string;
  presets: Array<{ label: string; value: string }>;
  onChange: (value: string) => void;
  allowMix?: boolean;
  help?: string;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

export function ColorPalette({ label, value, presets, onChange, allowMix = false, help }: ColorPaletteProps) {
  const [first = '#111113', second] = value.split(',');
  const a = HEX.test(first) ? first : '#111113';
  const b = second && HEX.test(second) ? second : a;
  const isPreset = presets.some((p) => p.value === value);
  const swatch = (v: string) => {
    const s = accentStyle(v);
    return { backgroundColor: s.backgroundColor, backgroundImage: s.backgroundImage };
  };

  return (
    <fieldset>
      <legend className="block text-sm font-medium text-slate-200 mb-2">{label}</legend>
      <div className="grid grid-cols-5 gap-2.5 w-fit">
        {presets.map((p) => (
          <button
            key={p.value}
            type="button"
            aria-label={p.label}
            aria-pressed={p.value === value}
            title={p.label}
            onClick={() => onChange(p.value)}
            className={`w-9 h-9 rounded-full border border-black/10 shadow-sm ${
              p.value === value ? 'ring-2 ring-slate-100 ring-offset-2 ring-offset-white' : ''
            }`}
            style={swatch(p.value)}
          />
        ))}
      </div>
      <div className="flex items-center gap-2.5 mt-3 pt-3 border-t border-slate-800">
        <span
          aria-hidden="true"
          className={`w-9 h-9 rounded-full border border-black/10 shrink-0 ${!isPreset ? 'ring-2 ring-slate-100 ring-offset-2 ring-offset-white' : ''}`}
          style={swatch(allowMix ? `${a},${b}` : a)}
        />
        <span className="text-sm text-slate-300">{allowMix ? 'Mix your own' : 'Custom'}</span>
        <input
          type="color"
          aria-label={allowMix ? `${label}: first colour` : `${label}: custom colour`}
          value={a}
          onChange={(e) => onChange(allowMix && second ? `${e.target.value},${b}` : e.target.value)}
          className="h-9 w-10 rounded-full cursor-pointer bg-transparent border border-slate-700 p-0.5"
        />
        {allowMix && (
          <input
            type="color"
            aria-label={`${label}: second colour`}
            value={b}
            onChange={(e) => onChange(`${a},${e.target.value}`)}
            className="h-9 w-10 rounded-full cursor-pointer bg-transparent border border-slate-700 p-0.5"
          />
        )}
      </div>
      {help && <p className="text-xs text-slate-400 mt-2">{help}</p>}
    </fieldset>
  );
}
