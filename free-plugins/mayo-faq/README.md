# FAQ and Testimonials (free Mayo plugin, MIT)

Keep your frequently asked questions and customer quotes in the admin and show them anywhere on your Mayo site.

## What it does

- **Admin → FAQ → Questions**: question, answer, an optional topic and an order number. Edited on Mayo's own list and edit screens (search, paging, edit, delete).
- **Admin → FAQ → Testimonials**: the quote, the person's name, an optional role or company and an order number.
- **In posts and pages**: add **Plugin block → FAQ** or **Testimonials** in the editor, or write a shortcode as its own paragraph:
  - `[faq]`: every question; `[faq topic="Shipping"]`: one topic; `[faq limit="5"]`: the first five.
  - `[testimonials]`: the first three quotes; `[testimonials limit="6"]`.
- **`/faq`**: every question on one page inside your theme, grouped under a heading per topic (questions without a topic first). Turn it off or rename it in the plugin settings.
- **For theme authors** (`mayocms/theme`):
  - `getPluginPart('mayo-faq', 'faq', { topic, limit })` and `getPluginPart('mayo-faq', 'testimonials', { limit })` return ready, sanitised HTML (`''` when the plugin is off or there is nothing to show).
  - `getPluginData('mayo-faq', 'faq', { topic, limit })` returns `[{ question, answer, topic }]`, `getPluginData('mayo-faq', 'testimonials', { limit })` returns `[{ quote, name, role }]` (`null` when the plugin is off). Print the strings escaped.

The HTML is plain: `<div class="mayo-faq">` with an `<h3>` per question and its answer in paragraphs, and `<div class="mayo-testimonials">` with a `<blockquote>` per quote. Style those classes in your theme. No scripts, no cookies, no outside service. Lower order numbers come first; items without a number come last, oldest first. At most 100 of each are shown.

## Set up

1. Admin → Plugins → upload `mayo-faq.zip` and approve its permissions.
2. Add questions and testimonials under **FAQ**.
3. Put the blocks in your pages, or add `/faq` to a menu.

## Permissions

| Permission | Why |
|---|---|
| `models:own` | its own question and testimonial tables |
| `shortcodes` | the `[faq]` and `[testimonials]` shortcodes and editor blocks |
| `site:pages` | the `/faq` page |
| `site:data` | the HTML parts and data for themes |
| `options:own` | its settings |
| `admin:page` | the settings form and the help page in the admin |

## Limits

- The admin screens follow the model permissions (`model:mayo_faq_question:*`, `model:mayo_faq_testimonial:*`); by default the FAQ menu is shown to users who can manage settings.
- Answers are plain text: blank lines start a new paragraph. Links and formatting are not kept.
- Deactivating keeps the questions and testimonials; deleting the plugin asks whether to keep the data.
