# Bistro

A warm restaurant and café theme for Mayo: hero with "Book a table", a priced menu grouped by category, your story, guest reviews, a journal and a visit / reservations section. Light and dark mode, accessible, no inline scripts, and it supports the visual **Theme Builder** (designed post/page layouts, header and footer).

## Content it uses

| Section | Source |
|---|---|
| Hero | Site tagline; excerpt of the page `home` |
| Our story | Page `home` |
| Menu | A Model Builder model `menu_item` (fields `name`, `price`, `description`, `category`), else the page `menu` |
| Reviews | Model `testimonial` (`quote`, `author`) |
| Journal | The 3 newest posts |
| Visit & reservations | Page `visit` (else `contact`): add the address, opening hours and a Mayo form block for bookings |

Licence: commercial (see `premium-themes/LICENSE-COMMERCIAL`). Mayo theme code under the hood: MIT.
