// Vita: shows the "Print or save as PDF" buttons and opens the browser's print dialog. Loaded with
// defer from layouts/Base.astro (no inline scripts, CSP script-src 'self'); without it the buttons stay
// hidden and the browser's own print command still uses the print styles.
(() => {
  for (const button of document.querySelectorAll('[data-vita-print]')) {
    button.hidden = false;
    button.addEventListener('click', () => window.print());
  }
})();
