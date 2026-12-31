# Hosting Mayo

Mayo is one Node.js process (Node 24.11+ or 26.13+). Any host that can run
Node for a long time can host it. Plain shared hosting that only runs PHP
cannot.

This page is the short index. The full, per-host guides live in the docs
site under `docs/site/src/content/docs/deploy/` and are published at
<https://mayo.devyogesh.com/docs/deploy/>. Nothing below is marked "tested"
unless someone ran it on that live host; "not tested" means the files are
written and covered by automated tests only.

| Host | Disk kept | Database | Guide | Tested |
|---|---|---|---|---|
| Your own Ubuntu server | Yes | SQLite (default) or PostgreSQL/MySQL | deploy guide, "One command on Ubuntu" | Not tested |
| AWS Lightsail or EC2 | Yes | SQLite or PostgreSQL | `deploy/aws.mdx` | Not tested |
| Docker | With a volume | SQLite on the volume, or PostgreSQL | `deploy/docker.mdx` | Not tested |
| Render | Paid plan only | PostgreSQL | `deploy/render.mdx` | Not tested |
| Railway | With a volume | SQLite or PostgreSQL | `deploy/railway.mdx` | Not tested |
| Fly.io | With a volume | SQLite or PostgreSQL | `deploy/fly.mdx` | Not tested |
| DigitalOcean App Platform | No | PostgreSQL | `deploy/digitalocean.mdx` | Not tested |
| Vercel | No | PostgreSQL or MySQL | `deploy/vercel.mdx` | 2026-12-25, by the maintainer |
| AWS Amplify | No | PostgreSQL (managed) | `deploy/amplify.mdx` | Preview 2026-12-24, by the maintainer |

## Choosing

- **Simplest:** a small VPS or your own server with SQLite. Site data
  (database, uploads, themes, plugins, `.env`) lives in the site folder;
  back that folder up off the server.
- **Hosts that keep no files** (containers without a volume, serverless):
  use PostgreSQL/MySQL, object storage for media (`STORAGE_PROVIDER=s3` or
  the host's blob store), and `MAYO_PACKAGES_STORE=db` with a
  `MAYO_SECRET_KEY` of at least 32 characters so admin-added themes and
  plugins survive restarts. Scheduled work then needs an outside scheduler
  calling `POST /api/v1/jobs/run` (see "Health checks, metrics and cron"
  in the deploy guide).
- **More than one process:** set `MAYO_SHARED_STATE=db` on every copy and
  use PostgreSQL/MySQL across servers. Files are still not shared: use a
  shared disk or object storage.

PostgreSQL and MySQL/MariaDB are experimental: they pass the test suite in
CI and are not yet proven on real sites. Free plans and host limits change
often; check the host's current limits before you choose.

## After installing, whichever host

1. `mayo doctor` — Node, writable folders, disk, database, migrations,
   failed/stuck jobs and backup age.
2. Turn backups on and copy them off the host. A bundle
   (`mayo backup:bundle <folder>`) holds the database backup plus media,
   themes, plugins and config with a checksum manifest.
3. Put HTTPS in front (the host, Caddy, or Nginx) and set `TRUST_PROXY=1`
   behind a proxy.
4. Watch `/readyz` from your load balancer or uptime check, and `/metrics`
   (with `METRICS_TOKEN`) if you run Prometheus.
