# Syllabus

A free course site theme for Mayo (MIT): for a teacher, a coach, a small school or a workshop that sells
a handful of courses. Courses are normal posts with a few fact lines (level, duration, price) and an enrol
button, so it works today without a course plugin: the button goes to your payment link (for example a
Stripe Payment Link), your sign-up form, or the page where people enrol. The headings of a course become
its outline (modules and lessons). Course cards on the front page, students' quotes, common questions, a
blog, search, comments and members-only posts. It follows the visitor's light or dark setting, uses only
the fonts already on the device and loads nothing from another site.

Source: `free-themes/syllabus` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your courses in four steps

1. **Settings → General:** the site title (your name or school) and the tagline. The tagline is the big
   headline of the front page ("Learn to bake real bread at home").
2. **Posts → Categories:** a category with the address name `courses` (or `course`). Every post in it is a
   course; its archive (`/category/courses`) is the course list, and "Browse courses" on the front page
   goes there.
3. **One post per course**, in that category: a featured image, the title, a one-line excerpt, and in
   the text:
   - **facts**, each on its own line as `Label: value`, in a paragraph of their own (one per line with
     Shift+Enter, or one per paragraph): `Level: Beginner`, `Duration: 6 weeks`, `Lessons: 12`,
     `Starts: 3 March`, `Format: Online`, `Language: English`, `Certificate: Yes` and
     `Price: $49` (`Free`, `₹2,999`, `From £9`; a sale is `Price: $49 (was $79)`). Other labels are not
     facts and stay in the text. Without `Lessons`, the theme counts the lessons of the outline;
   - **the outline**: every level 2 heading is a module; its lessons are the level 3 headings under it,
     or, when it has none, the items of the first list under it. Write a lesson as a link to send
     students to its own post or page. "Course outline" at the top of the course links to each module;
   - **a button block** (Admin editor → Button) with your payment or sign-up link: its label becomes the
     enrol button ("Enrol now" when it has none). Without a button, the course shows **"Enrol"** to a
     page with the address name `enrol` (a form block from Admin → Forms), or "Ask about it" to the
     `contact` page; the course's address name is added to the link (`/enrol?course=bread-basics`).
   The fact lines and the button are shown in the course box and not repeated in the text.
4. Optional pages: `about` (the "Meet your teacher" button) and `home` (its excerpt under the headline
   and its text on the front page).

The free **FAQ and Testimonials** plugin (`free-plugins/mayo-faq`) adds up to three quotes under "What
students say" and up to four questions under "Common questions". Posts that are not courses are the
**blog** (news, tips, student stories).

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, the `home` excerpt, "Browse courses" and "Meet your teacher", the `home` page text, the newest six courses, "What students say", "Common questions", then the newest blog posts under "From the blog" with newer/older links. |
| Home, page 2 and on | The blog posts with newer/older links. |
| Courses (`/category/courses`) | "Courses", the category name and description, the course cards (picture, title, level, duration, lessons, excerpt, price), newer/older courses. |
| Course | Category, title, excerpt and the course box (facts, price and old price, the enrol button) beside the picture; then "Course outline", the rest of the post with anchors on its headings, topics (tags), plugin content after the post, comments and "More courses" (up to three). |
| Blog post | Title, excerpt, facts (category, date in the site time zone and date format, tags), the cover, every core block, plugin content, comments, then up to three more posts of the same category. |
| Page | Title, excerpt, cover and blocks. |
| Category, tag, archive | Heading, description and the cards (courses show their facts everywhere). |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |

Each section that has nothing to show (no course category, no courses, no outline, no plugin, no posts)
is left out, so the theme looks finished on a new site. A course without a picture gets a lettered card.
The front page reads Settings → Reading "posts per page" posts and leaves the courses out of the blog, so
a blog page can show fewer cards when courses are among the newest posts.

Members-only posts show a sign-in box to visitors who are not signed in (a members-only course shows it
in place of the course box, the outline and the text). A visual-editor layout (Admin → Theme Builder, or
a post's own design) replaces the post or course body.

Syllabus does not take payments or track progress: it presents courses and sends the visitor to the
place where they enrol. A course plugin with lessons and progress can come later; the courses stay
normal posts.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (buttons, links, module numbers; adjusted for 4.5:1 contrast in light and dark mode; Mayo's
  default blue keeps Syllabus's own deep blue), font (Settings → Appearance; the default is the device's
  system font).
- **Menus:** the `header` menu (items with children open as a small submenu), for example "Courses"
  (`/category/courses`), "About" (`/about`) and "Blog" (`/#blog`); a search link is always there. The
  `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation, visible focus outlines, menus that work with the
keyboard and without JavaScript, 4.5:1 contrast for text, links and buttons in both colour schemes, the
course facts as a description list, prices read as "Price: $49 Was $79", the enrol button announced with
the course name ("Enrol: Bread basics"), the outline as a labelled navigation of numbered lists, quotes
as `figure` with `blockquote` and `figcaption`, questions as disclosures that work without JavaScript,
and the small zoom on card pictures only when the visitor allows motion. The only script
(`public/syllabus/syllabus.js`) sends forms and comments to Mayo's API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/syllabus/syllabus.js` are copies of the free
themes kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see
its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
