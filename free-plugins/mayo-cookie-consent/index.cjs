// @ts-check
/**
 * Cookie Consent: asks Mayo for its cookie banner (extension-api §1.7, "Cookie consent").
 * Mayo builds the form from escaped text, posts it to its own consent route, keeps the choice in the
 * http-only `mayo_consent` cookie and shows the banner only until the visitor has chosen. Other plugins
 * read the choice as `context.consent` in their slot handlers.
 */

/** @type {Record<string, string>} */
const DEFAULTS = {
  text: 'We use cookies to see how the site is used. You can accept or decline them.',
  accept_label: 'Accept',
  decline_label: 'Decline',
  policy_url: '/privacy',
  policy_label: 'Privacy policy',
  settings_label: 'Cookie settings',
  position: 'bottom',
};

/**
 * A saved setting, or its default when it was never saved. An empty saved value stays empty, so the
 * owner can turn off the policy link or the settings button.
 * @param {{ options: { get(key: string): Promise<unknown> } }} ctx
 * @param {string} key
 */
async function setting(ctx, key) {
  const value = await ctx.options.get(key);
  return value === undefined || value === null ? DEFAULTS[key] : String(value).trim();
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    /** @param {'body:start' | 'body:end'} slot */
    const banner = (slot) => async () => {
      const position = (await setting(ctx, 'position')) === 'top' ? 'body:start' : 'body:end';
      if (position !== slot) return '';
      return {
        consentBanner: {
          // Mayo falls back to its own wording for an empty text or label.
          text: await setting(ctx, 'text'),
          acceptLabel: await setting(ctx, 'accept_label'),
          declineLabel: await setting(ctx, 'decline_label'),
          policyUrl: await setting(ctx, 'policy_url'),
          policyLabel: await setting(ctx, 'policy_label'),
          settingsLabel: await setting(ctx, 'settings_label'),
        },
      };
    };
    ctx.site.render('body:start', banner('body:start'));
    ctx.site.render('body:end', banner('body:end'));
  },
};
