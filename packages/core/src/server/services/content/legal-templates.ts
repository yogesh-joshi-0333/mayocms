/**
 * @module services/content/legal-templates.ts
 * @description Starter texts for a privacy policy, terms of use and a returns
 * and refunds policy (task 199). They are templates, not legal advice: the
 * admin inserts them as draft pages only, so nothing is ever published by
 * itself, and a page that already exists is never overwritten. The same texts
 * are shown on the docs site (guides/legal-templates); a test keeps the two
 * copies identical.
 */

import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { markdownToBlocks } from '../importer/generic-import.js';

export interface LegalTemplate {
  slug: string;
  title: string;
  markdown: string;
}

const WARNING =
  '> **Template, not legal advice.** Replace every `[PLACEHOLDER]`, remove the parts that do not apply, ' +
  'and have a lawyer check this page before you publish it. Delete this note when you are done.\n\n';

export const LEGAL_TEMPLATES: LegalTemplate[] = [
  {
    slug: 'privacy-policy',
    title: 'Privacy policy',
    markdown: "Last updated: [DATE]\n\nThis policy explains what personal data [SITE NAME] (\"we\", \"us\") collects at [SITE ADDRESS], why, and what you can do about it.\n\n## Who we are\n\n[SITE NAME] is run by [LEGAL NAME OF PERSON OR COMPANY], [POSTAL ADDRESS].\nContact for privacy questions: [PRIVACY EMAIL].\n[IF REQUIRED: Our data protection officer / EU or UK representative is [NAME, CONTACT].]\n\n## What we collect and why\n\n**If you create an account:** your username, email address, a scrambled (hashed) copy of your password, and your role on the site. If you turn on two-factor login or a passkey, we store what is needed to check it. We use this to let you sign in and to run your account. [LEGAL BASIS, e.g. \"performance of a contract\" or \"legitimate interest\"]\n\n**When you sign in:** your IP address and browser type, to keep you signed in and to protect your account (for example, to spot sign-ins from a new device). Sign-in records are kept for up to [AUDIT RETENTION, default 365 days].\n\n**If you leave a comment:** your name, email address, the comment and your IP address. Your name and comment are shown publicly. Your email address is not. We use your IP address to fight spam and abuse.\n\n**If you send us a form:** what you type into the form, and your IP address. We use it to answer you [AND FOR ANY OTHER PURPOSE, e.g. \"to send the newsletter you asked for\"].\n\n**If you buy something:** your email address, what you bought and the amount. Payment is handled by [Stripe / Razorpay], who receive your card or payment details directly. We do not see or store your full card number. See their privacy policy: [PROVIDER PRIVACY POLICY LINK].\n\n**Server logs:** our hosting provider, [HOSTING PROVIDER], keeps technical logs that can include your IP address, for [LOG RETENTION PERIOD], to keep the site running and secure.\n\n[ADD ANYTHING YOUR PLUGINS OR THEME COLLECT, e.g. newsletter sign-ups, analytics, embedded videos, maps.]\n\n## Cookies\n\nWe use these cookies:\n\n- `mayo_session`: keeps you signed in. Only set if you sign in. Lasts [SESSION LENGTH, default 7 days].\n- `mayo_consent`: remembers your choice in our cookie notice. Lasts about 6 months.\n- `mayo_consent_categories`: remembers which optional cookie categories you allowed. Lasts about 6 months.\n- `mayo_pw_[number]`: lets you read a password-protected post after you enter the password. Lasts 24 hours.\n- `mayo_visitor`: a random number that lets [PLUGIN, e.g. \"our shop\"] recognise you, for example to keep your cart. Lasts 30 days.\n\n[REMOVE COOKIES YOU DO NOT USE. ADD COOKIES YOUR PLUGINS OR EMBEDS SET.]\nWe do not use advertising cookies. [OR: describe them and how to opt out.]\n\n## Who we share data with\n\nWe do not sell your personal data. We share it only with:\n\n- [HOSTING PROVIDER], who hosts the site and its database.\n- [EMAIL PROVIDER], who sends our emails.\n- [PAYMENT PROVIDER], if you buy something.\n- [OTHER SERVICES, e.g. media storage, backups]\n- Authorities, when the law requires it.\n\n[IF DATA LEAVES YOUR COUNTRY OR THE EU/UK: say where it goes and what protects it.]\n\n## How long we keep data\n\n- Accounts: until you ask us to delete your account [OR: until [PERIOD] after your last sign-in].\n- Comments: as long as the comment is on the site.\n- Form submissions: [PERIOD, e.g. 12 months].\n- Orders: [PERIOD REQUIRED BY TAX LAW, e.g. 7 years].\n- Backups: copies of the above can stay in backups for up to [BACKUP RETENTION].\n\n## Your rights\n\nDepending on where you live, you can ask us to show you, correct, delete or hand over the personal data we hold about you, or object to how we use it. Email [PRIVACY EMAIL]. We answer within [30 DAYS / THE PERIOD YOUR LAW SETS].\nYou can also complain to [YOUR DATA PROTECTION AUTHORITY, WITH LINK].\n\n## Children\n\nThis site is not meant for children under [13 / 16]. We do not knowingly collect their data.\n\n## Changes\n\nWe will post any changes on this page and update the date at the top.",
  },
  {
    slug: 'terms-of-use',
    title: 'Terms of use',
    markdown: "Last updated: [DATE]\n\nThese terms apply when you use [SITE NAME] at [SITE ADDRESS], run by [LEGAL NAME], [POSTAL ADDRESS] (\"we\", \"us\"). By using the site, you accept them. If you do not accept them, do not use the site.\n\n## Using the site\n\nYou may read and share the content for personal, non-commercial use, with a link back. Do not copy large parts, sell it, or present it as your own without our written permission.\n\nYou agree not to:\n- break the law, or help anyone else break it, while using the site;\n- try to get into accounts, systems or data you are not allowed to;\n- overload, scrape or disrupt the site;\n- post spam, malware, or content that is illegal, hateful or infringes someone's rights.\n\n## Accounts\n\n[REMOVE IF VISITORS CANNOT REGISTER.]\nYou are responsible for your account and for keeping your password safe. Tell us at [CONTACT EMAIL] if you think someone else has used it. We may suspend or close accounts that break these terms.\n\n## Comments and other content you post\n\nYou keep the rights to what you post. You allow us to show, store and moderate it on the site. We may remove anything that breaks these terms. You are responsible for what you post.\n\n## Purchases\n\n[REMOVE IF YOU DO NOT SELL ANYTHING.]\nPrices are in [CURRENCY] and include / exclude [TAX]. Payment is taken by [PAYMENT PROVIDER]. An order is accepted when [WE SEND A CONFIRMATION EMAIL / PAYMENT SUCCEEDS]. See our [Returns and refunds policy](/[REFUNDS PAGE ADDRESS]).\n\n## Our content and trademarks\n\nThe site design, text, images and logos belong to us or are used with permission, unless stated otherwise.\n\n## Links to other sites\n\nWe are not responsible for sites we link to.\n\n## No guarantee\n\nWe try to keep the site accurate and available, but we provide it \"as is\". We do not promise that it will always be available, error-free or suitable for a particular purpose.\n\n## Limit of liability\n\nAs far as the law allows, we are not liable for indirect or consequential loss arising from your use of the site. Nothing in these terms limits liability that cannot be limited by law [e.g. for death or personal injury caused by negligence, or fraud].\n\n## Changes\n\nWe may change these terms. The date at the top shows when they last changed. If you keep using the site after a change, the new terms apply.\n\n## Law\n\nThese terms are governed by the law of [COUNTRY / STATE]. Disputes go to the courts of [PLACE], unless your local consumer law gives you the right to use your own courts.\n\n## Contact\n\n[CONTACT EMAIL]",
  },
  {
    slug: 'returns-and-refunds',
    title: 'Returns and refunds',
    markdown: "Last updated: [DATE]\n\nThis policy applies to purchases from [SITE NAME], run by [LEGAL NAME], [POSTAL ADDRESS].\n\n## Physical products\n\n[REMOVE IF YOU DO NOT SHIP GOODS.]\nYou can return an item within [14 / 30] days of delivery. It must be unused, in its original packaging, with proof of purchase.\nTo start a return, email [CONTACT EMAIL] with your order number. We will send you the return address.\nReturn shipping is paid by [YOU / US] [unless the item arrived damaged or wrong].\nThese items cannot be returned: [e.g. personalised items, perishable goods, opened hygiene products].\n\n## Digital products and downloads\n\n[REMOVE IF YOU DO NOT SELL DOWNLOADS.]\nBecause a download can't be returned, [we do not refund digital products once you have downloaded them / we refund within [7] days if you have not downloaded the file / we refund within [14] days if the product does not work as described].\n[EU/UK: by agreeing to download straight away, you accept that you lose your 14-day right to cancel. Make sure your checkout asks for this.]\n\n## Subscriptions and memberships\n\n[REMOVE IF YOU DO NOT SELL THEM.]\nYou can cancel at any time [in your account / by emailing [CONTACT EMAIL]]. Cancelling stops the next payment. [We do not refund the current period / We refund the unused part of the current period.]\n\n## Damaged, faulty or wrong items\n\nTell us within [NUMBER] days at [CONTACT EMAIL], with a photo if you can. We will replace the item or refund you in full, including shipping.\n\n## How refunds are paid\n\nRefunds go back to the original payment method through [PAYMENT PROVIDER], within [5\u201310] working days after we approve them. Your bank may take a few more days to show it.\nWe may refund part of the price if an item comes back used or damaged.\n\n## Your legal rights\n\nThis policy does not take away any rights you have under consumer law in your country.\n\n## Contact\n\n[CONTACT EMAIL]",
  },
];

export interface LegalTemplateInsert {
  added: Array<{ id: string; slug: string; title: string; status: 'draft' }>;
  skipped: string[];
}

/** Insert the starter texts as draft pages. Existing slugs are skipped, never overwritten. */
export async function insertLegalTemplates(db: MayoDB, authorId: string): Promise<LegalTemplateInsert> {
  const { posts } = schemaFor(db);
  const now = new Date().toISOString();
  const result: LegalTemplateInsert = { added: [], skipped: [] };
  await execTransaction(db, async (tx) => {
    for (const template of LEGAL_TEMPLATES) {
      const hit = await execGet(
        tx.select({ id: posts.id }).from(posts).where(and(eq(posts.postTypeSlug, 'page'), eq(posts.slug, template.slug))),
      );
      if (hit) {
        result.skipped.push(template.slug);
        continue;
      }
      const id = randomUUID();
      await execRun(tx.insert(posts).values({
        id,
        postTypeSlug: 'page',
        title: template.title,
        slug: template.slug,
        excerpt: null,
        contentBlocks: JSON.stringify(markdownToBlocks(WARNING + template.markdown)),
        authorId,
        status: 'draft',
        visibility: 'public',
        publishedAt: null,
        createdAt: now,
        updatedAt: now,
      }));
      result.added.push({ id, slug: template.slug, title: template.title, status: 'draft' });
    }
  });
  return result;
}
