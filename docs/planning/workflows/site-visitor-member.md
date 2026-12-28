> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Workflow Guide: Site Visitor & Member (site-visitor-member.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Actor Profile & Responsibilities
The **Site Visitor & Member** represents the public end-user accessing the published website. Activities include reading articles, browsing custom post type archives (e.g., portfolios, product catalogs), submitting contact or inquiry forms, and accessing authenticated member-only content.

---

## 2. Core User Workflows

### 2.1 Browsing Public Content
```
[ Visitor enters URL: https://example.com/post/latest-update ]
                             |
                             v
[ Express routes request to Astro SSR Middleware ]
                             |
                             v
[ Astro loads compiled HTML & CSS (< 80ms TTFB) ]
                             |
                             v
[ Zero JavaScript executed on client; instant LCP render ]
```

### 2.2 Submitting an Interactive Form
1. Visitor navigates to a page containing an embedded form (e.g., `/contact`).
2. Fills out form fields: Name, Email, Subject, Message.
3. Clicks **Submit**.
4. The client island sends `POST /api/v1/forms/:formId/submit`.
5. If the hidden Honeypot field is empty and fields validate:
   * The response returns `{ success: true, message: "Thank you!" }`.
   * Form UI replaces inputs with a styled success banner without a full-page reload.
   * Server asynchronously dispatches an alert email to the site owner.

### 2.3 Member Authentication & Paywall / Restricted Content
1. Visitor navigates to a member-protected article at `/members/exclusive-guide`.
2. Astro checks for an active session cookie:
   * **If Unauthenticated**: Renders an excerpt teaser with a "Login to read full article" call to action.
   * **If Authenticated**: Renders full article blocks.
