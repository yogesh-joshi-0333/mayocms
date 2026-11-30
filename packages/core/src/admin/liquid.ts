/**
 * Moves the glass sheen to the pointer: sets --mx/--my on the hovered .glass panel only
 * (never on a parent, so no style recalculation cascades to children).
 */
export function startLiquidSheen(): void {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let frame = 0;
  document.addEventListener(
    'pointermove',
    (e) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const panel = (e.target as Element | null)?.closest?.('.glass');
        if (!(panel instanceof HTMLElement)) return;
        const r = panel.getBoundingClientRect();
        panel.style.setProperty('--mx', `${e.clientX - r.left}px`);
        panel.style.setProperty('--my', `${e.clientY - r.top}px`);
      });
    },
    { passive: true }
  );
}
