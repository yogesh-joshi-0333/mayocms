# Free themes shared kit (`free-themes/_shared`)

The parts every theme of the free collection (Margin, Press, Folio, Signal, Ember) has in common, written once:

| File here | Copied to (in each theme) | What it is |
|---|---|---|
| `components/Blocks.astro` | `components/shared/Blocks.astro` | Renders every core block (TipTap JSON) with plain classes. |
| `components/Comments.astro` | `components/shared/Comments.astro` | Comment list and form (sent by the theme script). |
| `components/MembersLock.astro` | `components/shared/MembersLock.astro` | "Members only" box with the sign-in link. |
| `components/Pager.astro` | `components/shared/Pager.astro` | Newer / older links; `noun` prop ("posts", "stories", "work"). |
| `components/Footer.astro` | `components/shared/Footer.astro` | Footer menu, footer text, newsletter sign-up, copyright. |
| `components/kit.ts` | `components/shared/kit.ts` | Helpers: route post, dates, reading time, cover, page links, `accentTokensFor`, `topTerms`. |
| `components/quotes.ts` | `components/shared/quotes.ts` | `toQuotes`: client or guest quotes from the free FAQ and Testimonials plugin (`mayo-faq`). |
| `components/anchors.ts` | `components/shared/anchors.ts` | `headingAnchors`: heading ids for an on-page contents list (`<Blocks anchors />` renders the same ids). |
| `pages/[...slug].astro` | `components/quotes.ts` | `components/shared/quotes.ts` | `toQuotes`: client or guest quotes from the free FAQ and Testimonials plugin (`mayo-faq`). |
| `pages/[...slug].astro` | The theme router (template hierarchy, members, previews, hreflang). |
| `public/forms.js` | `public/<slug>/<slug>.js` | The only script: forms, footer sign-up and comments to Mayo's API. |

An uploaded theme must be self-contained (it installs from its own folder or ZIP and may import only
`mayocms/theme`, `astro` and its own files), so **the copies are committed in each theme**. Each theme's
`components/lib.ts` re-exports `shared/kit.ts` and adds its own accent colour.

- **Edit the files here, never a theme's copy**, then run `node scripts/free-themes-sync.mjs`.
- `node scripts/free-themes-sync.mjs --check` lists copies that differ; `tests/unit/free-themes.test.ts`
  fails when a copy differs, so CI catches a forgotten sync.
- A new theme of the collection: add its slug to `KIT_THEMES` in the script and to `COLLECTION` in the
  test, run the script, and import the parts from `../components/shared/`.
