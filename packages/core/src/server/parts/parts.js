/* Mayo page parts: the cart drawer, the number on the cart link, quantity buttons and product pictures.
   Everything here is an extra: without JavaScript the same forms and links work as normal pages. */
(() => {
  if (window.mayoParts) return;
  window.mayoParts = true;
  document.documentElement.classList.add('mv-js');

  const SEEN = 'mayo-cart';
  const remember = (count) => { try { if (count) localStorage.setItem(SEEN, '1'); else localStorage.removeItem(SEEN); } catch { /* private mode */ } };
  const seen = () => { try { return localStorage.getItem(SEEN) === '1'; } catch { return true; } };
  const cartLinks = () => document.querySelectorAll('header a[href="/cart"], nav a[href="/cart"], a[data-mayo-cart-link]');
  const onCartPages = () => /^\/cart(\/|$)/.test(location.pathname);

  function badge(count) {
    remember(count);
    for (const link of cartLinks()) {
      let b = link.querySelector('.mv-badge');
      if (!count) { b?.remove(); continue; }
      if (!b) { b = document.createElement('b'); b.className = 'mv-badge'; link.append(b); }
      b.textContent = String(count);
    }
  }

  /** The visitor's cart, or null when no plugin has one or it cannot be read. */
  async function load() {
    try {
      const res = await fetch('/__mayo/cart', { cache: 'no-store' });
      if (!res.ok) return null;
      const cart = await res.json();
      badge(cart.count);
      return cart;
    } catch { return null; }
  }

  let drawer;
  function show(cart) {
    if (!drawer) {
      drawer = document.createElement('dialog');
      drawer.className = 'mv mv-drawer';
      drawer.setAttribute('aria-labelledby', 'mv-drawer-title');
      drawer.innerHTML = '<div class="mv-drawer-head"><h2 class="mv-h2" id="mv-drawer-title" tabindex="-1" role="status"></h2><button type="button" class="mv-close" aria-label="Close the cart"><svg class="mv-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div><div class="mv-drawer-content"></div>';
      drawer.addEventListener('click', (e) => { if (e.target === drawer || e.target.closest('.mv-close')) drawer.close(); });
      document.body.append(drawer);
    }
    const label = drawer.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    drawer.querySelector('#mv-drawer-title').textContent = cart.count ? `Your cart (${cart.count})` : 'Your cart';
    drawer.querySelector('.mv-drawer-content').innerHTML = cart.html; // printed and escaped by Mayo (plugin-views.ts)
    if (!drawer.open) drawer.showModal(); // traps focus, closes on Escape, gives focus back
    if (label !== null) ([...drawer.querySelectorAll('[aria-label]')].find((el) => el.getAttribute('aria-label') === label) ?? drawer.querySelector('#mv-drawer-title')).focus();
  }

  async function send(form) {
    if (form.getAttribute('aria-busy') === 'true') return;
    form.setAttribute('aria-busy', 'true');
    try {
      const res = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) });
      if (!res.ok || new URL(res.url).pathname !== '/cart') {
        location.assign(res.ok ? res.url : '/cart'); // e.g. an option is needed: the plugin's own answer
        return;
      }
      const here = document.querySelector('main .mv-cart, main .mv.mv-cart');
      const fresh = here && !drawer?.open ? new DOMParser().parseFromString(await res.text(), 'text/html').querySelector('.mv-cart') : null;
      if (fresh) {
        const label = document.activeElement?.getAttribute('aria-label');
        here.replaceWith(fresh);
        badge(Number(fresh.querySelector('[data-mayo-count]')?.dataset.mayoCount) || 0);
        if (label) [...fresh.querySelectorAll('[aria-label]')].find((el) => el.getAttribute('aria-label') === label)?.focus();
        return;
      }
      const cart = await load();
      if (cart) show(cart);
      else location.assign('/cart');
    } catch {
      location.assign('/cart');
    } finally {
      form.removeAttribute('aria-busy');
    }
  }

  document.addEventListener('submit', (e) => {
    if (!e.target.matches('form[data-mayo-cart]')) return;
    e.preventDefault();
    void send(e.target);
  });

  let wait;
  document.addEventListener('change', (e) => {
    const form = e.target.closest?.('.mv [data-auto]') ? e.target.form : null;
    if (!form) return;
    clearTimeout(wait);
    wait = setTimeout(() => form.requestSubmit(), 350); // several quick taps are one change
  });

  document.addEventListener('click', async (e) => {
    const step = e.target.closest?.('.mv [data-step]');
    if (step) {
      const input = step.parentElement.querySelector('input');
      const next = Math.min(Number(input.max) || 99, Math.max(Number(input.min) || 0, (Number(input.value) || 0) + Number(step.dataset.step)));
      if (String(next) === input.value) return;
      input.value = String(next);
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const thumb = e.target.closest?.('[data-mayo-gallery] .mv-pic:not(:first-child) a');
    if (thumb) {
      e.preventDefault();
      const main = thumb.closest('[data-mayo-gallery]').querySelector('.mv-pic a');
      const [x, y] = [main.querySelector('img'), thumb.querySelector('img')];
      [x.src, y.src, x.alt, y.alt, main.href, thumb.href] = [y.src, x.src, y.alt, x.alt, thumb.href, main.href];
      return;
    }
    const link = e.target.closest?.('a');
    if (link && !onCartPages() && [...cartLinks()].includes(link)) {
      e.preventDefault();
      const cart = await load();
      if (cart) show(cart);
      else location.assign(link.href);
    }
  });

  // Click-to-load embeds: nothing third-party loads until the visitor clicks.
  // The placeholder URL is re-checked against the same allow-list the server uses
  // (services/content/embeds.ts) before framing, so a stray or injected
  // data-mayo-embed in page markup can never frame an arbitrary site; the frame
  // policy is derived from the validated host, never read from the DOM.
  const EMBED_HOSTS = {
    'www.youtube-nocookie.com': { path: /^\/embed\/[A-Za-z0-9_-]+$/, allow: 'autoplay; encrypted-media; picture-in-picture', style: 'aspect-ratio:16/9' },
    'player.vimeo.com': { path: /^\/video\/[0-9]+$/, allow: 'autoplay; encrypted-media; picture-in-picture', style: 'aspect-ratio:16/9' },
    'open.spotify.com': { path: /^\/embed\/(track|album|playlist|episode|show|artist)\/[A-Za-z0-9]+$/, allow: 'autoplay; encrypted-media; picture-in-picture', style: null },
    'www.google.com': { path: /^\/maps(?:\/embed)?$/, allow: null, style: 'aspect-ratio:4/3' },
    'www.openstreetmap.org': { path: /^\/export\/embed\.html$/, allow: null, style: 'aspect-ratio:4/3' },
  };
  document.addEventListener('click', (e) => {
    const button = e.target.closest?.('.mayo-embed-load');
    const box = button?.closest('[data-mayo-embed]');
    if (!box) return;
    let url;
    try { url = new URL(box.dataset.mayoEmbed); } catch { return; }
    const policy = url.protocol === 'https:' && !url.username && !url.password && !url.port
      ? EMBED_HOSTS[url.hostname.toLowerCase()] : undefined;
    if (!policy || !policy.path.test(url.pathname)) return;
    const frame = document.createElement('iframe');
    frame.src = url.toString();
    frame.title = box.dataset.mayoEmbedTitle || 'Embedded content';
    frame.loading = 'lazy';
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups');
    if (policy.allow) frame.setAttribute('allow', policy.allow);
    frame.allowFullscreen = true;
    const spotifyKind = url.pathname.split('/')[2];
    const style = policy.style ?? `height:${spotifyKind === 'track' || spotifyKind === 'episode' ? 152 : 352}px`;
    frame.style.cssText = `display:block;width:100%;border:0;${style}`;
    box.replaceChildren(frame);
    frame.focus(); // the button is gone; keep keyboard/screen-reader place
  });

  if (matchMedia('(max-width: 760px)').matches) for (const d of document.querySelectorAll('.mv details[open]')) d.open = false;
  const own = document.querySelector('[data-mayo-count]');
  if (own) badge(Number(own.dataset.mayoCount) || 0);
  else if (seen() && cartLinks().length) void load();
})();
