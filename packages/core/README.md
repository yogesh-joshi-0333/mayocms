# Mayo CMS

An open-source CMS in modern JavaScript: install with a wizard, write posts and pages, switch themes, add plugins. One Node.js process and an SQLite database that needs no setup.

> **Beta.** Mayo is in active development. Do not rely on it for an important live site without your own backups and testing.

## Start

Needs [Node.js](https://nodejs.org) 24.11 or newer (24 LTS), or 26.13 or newer (26 LTS).

```bash
npm create mayo@latest my-site
cd my-site
npm start
```

Then open http://localhost:4444/setup and follow the wizard.

## What you get

- Admin with a block editor, media library, menus, users and roles, two-factor sign-in and your own branding
- Themes (Astro or plain HTML templates) and a theme builder
- Plugins that run in a separate, restricted process and only get the permissions you approve
- Your own content types and records, with REST API and admin screens
- REST API, a compatibility API and a content importer
- Backups, search, scheduled posts, webhooks, and AI tools whose changes need your approval

SQLite is the recommended database. PostgreSQL, MySQL and MariaDB are experimental. The plugin sandbox limits damage but is not full isolation: install only plugins you trust.

## Links

- Documentation: https://mayo.devyogesh.com/docs
- Source and issues: https://github.com/yogesh-joshi-0333/mayocms
- Security reports: https://github.com/yogesh-joshi-0333/mayocms/blob/main/SECURITY.md

MIT licensed.
