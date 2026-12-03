# Practice

A calm professional-services theme for law firms, clinics, accountants and consultants: hero with "Book an appointment", services, about, team, client quotes, FAQ (opens without JavaScript), insights and an appointment section. Light and dark mode, accessible, no inline scripts, and it supports the visual **Theme Builder** (designed post/page layouts, header and footer).

## Content it uses

| Section | Source |
|---|---|
| Hero | Site tagline; excerpt of the page `home` |
| Services | Model `service` (`title`/`name`, `summary`/`description`) |
| About | Page `home` |
| Team | Model `team_member` (`name`, `role`, `bio`, `photo`) |
| Clients | Model `testimonial` (`quote`, `author`, `role`) |
| FAQ | Model `faq` (`question`, `answer`), else the page `faq` |
| Insights | The 3 newest posts |
| Appointments | Page `appointment` (else `contact`): add a Mayo form block for bookings |

Licence: commercial (see `premium-themes/LICENSE-COMMERCIAL`). Mayo theme code under the hood: MIT.
