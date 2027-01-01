/** Puts a Show/Hide button in every password box of the page. Without JavaScript the boxes work as before. */
export function addShowPasswordButtons(root: ParentNode = document): void {
  for (const input of root.querySelectorAll<HTMLInputElement>('input[type="password"]')) {
    const box = document.createElement('span');
    box.style.cssText = 'position:relative;display:block';
    input.replaceWith(box);
    input.style.paddingRight = '4rem';
    const button = document.createElement('button');
    button.type = 'button';
    button.style.cssText =
      'position:absolute;right:0;top:0;bottom:0;min-width:3.5rem;padding:0 0.75rem;border:0;background:none;color:#475569;font:inherit;font-size:0.82rem;font-weight:600;cursor:pointer';
    const show = (on: boolean) => {
      input.type = on ? 'text' : 'password';
      button.textContent = on ? 'Hide' : 'Show';
      button.setAttribute('aria-label', on ? 'Hide password' : 'Show password');
    };
    show(false);
    box.append(input, button);
    button.addEventListener('click', () => show(input.type === 'password'));
    // Hidden again on sending, so the browser offers to save it as a password and nobody reads it while waiting.
    input.form?.addEventListener('submit', () => show(false));
  }
}
