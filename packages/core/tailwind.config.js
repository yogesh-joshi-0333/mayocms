/** @type {import('tailwindcss').Config} */
import defaultColors from 'tailwindcss/colors.js';

// Admin palette: `slate-*` and the light accent shades read tokens from src/admin/styles/index.css.
// The workspace uses a light scheme; the sidebar re-declares the tokens for its dark scheme.
const shades = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const accentShades = [200, 300, 400];
const accents = ['blue', 'emerald', 'red', 'amber', 'purple', 'sky'];
const tokenColor = (name, s) => `rgb(var(--${name}-${s}) / <alpha-value>)`;

export default {
  content: ['./src/admin/**/*.{html,ts,tsx}'],
  theme: {
    extend: {
      // Soft, rounded glass: `rounded` = controls and pills, `rounded-md` = rows, `rounded-3xl` = cards.
      // The radii are variables so an admin view can square the corners (see src/admin/admin-view.ts).
      borderRadius: { DEFAULT: 'var(--radius, 0.75rem)', md: 'var(--radius-md, 1rem)', '3xl': 'var(--radius-card, 1.5rem)' },
      colors: {
        slate: Object.fromEntries(shades.map((s) => [s, tokenColor('ink', s)])),
        ...Object.fromEntries(
          accents.map((a) => [a, { ...defaultColors[a], ...Object.fromEntries(accentShades.map((s) => [s, tokenColor(a, s)])) }])
        ),
      },
    },
  },
  plugins: [],
};
