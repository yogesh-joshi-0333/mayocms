# astro-press

A white-label CMS platform powered by Express.js and Astro SSR.

## Quick Start

```bash
npm install
npm run dev
```

Then visit `http://localhost:4444/setup` to complete the visual setup wizard.

## Development

```bash
npm run dev       # Start dev server with hot reload
npm run build     # Production build
npm run start     # Start production server
npm run typecheck # Type checking
npm run test      # Run tests
```

## Database Migrations

**Rule:** Never edit a migration file once it has been committed to `main` (or `master`). Always generate and add a new migration instead (`npx drizzle-kit generate`), and record new migration hashes in `src/server/db/migrations/migrations.lock.json`.

## License

MIT
