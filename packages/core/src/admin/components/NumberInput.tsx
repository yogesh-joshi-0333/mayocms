import { useRef, useState, type InputHTMLAttributes } from 'react';

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> {
  value: number;
  onChange: (value: number) => void;
}

/** What the form gets for the typed text: an empty box is "no answer yet", never 0 (0 often means "off"). */
export const typedNumber = (text: string, before: number): number => (text.trim() === '' || !Number.isFinite(Number(text)) ? before : Number(text));

/** A number box that can be emptied while typing. Left empty, it goes back to the number it had. */
export function NumberInput({ value, onChange, onFocus, onBlur, ...rest }: Props) {
  const [text, setText] = useState<string | null>(null);
  const before = useRef(value);
  return (
    <input
      {...rest}
      type="number"
      value={text ?? value}
      onFocus={(e) => { before.current = value; onFocus?.(e); }}
      onChange={(e) => { setText(e.target.value); onChange(typedNumber(e.target.value, before.current)); }}
      onBlur={(e) => { setText(null); onBlur?.(e); }}
    />
  );
}
