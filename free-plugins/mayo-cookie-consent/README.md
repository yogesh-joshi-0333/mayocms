# Cookie Consent (free Mayo plugin, MIT)

A cookie notice for your Mayo site with **Accept** and **Decline** buttons. It remembers the visitor's choice and lets them change it later. No scripts, no outside service, nothing is sent anywhere.

## How it works

The plugin asks Mayo for its built-in cookie banner (extension API §1.7, "Cookie consent"):

- Mayo builds the notice as a plain form (it works without JavaScript) from your texts, escaped, so nothing you type can break the page.
- The buttons post to Mayo's own `POST /api/v1/consent`, which keeps the choice in the http-only `mayo_consent` cookie for about six months and sends the visitor back to the same page.
- The notice shows only until the visitor has chosen. After that, a small "Cookie settings" button (if you keep that label) lets them clear their choice, and the notice comes back.
- Mayo's page cache keeps one copy of each page per choice. If a CDN sits in front of Mayo, make it bypass or vary its cache on the `mayo_consent` cookie.

The plugin itself sets no cookie and stores nothing about visitors.

## Loading tracking only after "Accept"

Other plugins see the visitor's choice as `context.consent` (`'accepted'`, `'declined'` or `null`) in their `ctx.site.render` handlers. Load anything that needs consent only when it is `'accepted'`:

```js
ctx.site.render('head', (c) => (c.consent === 'accepted' ? '<meta name="example-stats" content="on">' : ''));
```

## Settings (Admin → Plugins → Cookie Consent → Settings)

| Setting | Default |
|---|---|
| Notice text | We use cookies to see how the site is used. You can accept or decline them. |
| Accept button | Accept |
| Decline button | Decline |
| Privacy policy link (`/privacy`, or a full `https://` address; empty for none) | `/privacy` |
| Privacy policy link text | Privacy policy |
| Button that lets visitors change their choice later (empty for none) | Cookie settings |
| Where the notice goes in the page (`bottom` or `top`) | bottom |

An empty notice text or button label falls back to Mayo's own wording.

## Styling

Mayo gives the notice the class `mayo-consent` (`.mayo-consent-text`, `.mayo-consent-actions`) and the change-my-choice button the class `mayo-consent-settings`. The default theme styles both; at the bottom the notice stays in view while the visitor scrolls. Other themes can style the same classes.

## Permissions

`site:render` (the notice), `options:own` (your settings), `admin:page` (the settings form).
