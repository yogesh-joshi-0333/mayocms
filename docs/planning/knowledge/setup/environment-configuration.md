> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../../AGENTS.md), [docs/TASKS.md](../../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Environment Configuration Reference (environment-configuration.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details all supported environment variables. In adherence to our zero-config principle, all variables have safe defaults, allowing the application to run immediately without an initial `.env` file.

---

## 1. Environment Variable Reference

| Variable | Description | Default Value | Required? |
| :--- | :--- | :---: | :---: |
| **`PORT`** | Port number for Express HTTP listener | `4444` | No |
| **`HOST`** | Bind interface address | `0.0.0.0` | No |
| **`NODE_ENV`** | Execution mode (`development`, `production`, `test`) | `development` | No |
| **`SITE_URL`** | Public canonical base URL of the site | `http://localhost:4444` | No |
| **`CORS_ORIGIN`** | Comma-separated allowed CORS origins in production | `""` | No |
| **`DATABASE_PATH`** | SQLite database file path | `./data/mayo.db` | No |
| **`UPLOADS_DIR`** | Local directory for uploaded media assets | `./uploads` | No |
| **`MAX_UPLOAD_SIZE_MB`** | Max JSON/upload body size in MB | `10` | No |
| **`SESSION_COOKIE_NAME`** | HTTP-only session cookie name | `mayo_session` | No |
| **`SESSION_TTL_DAYS`** | Session expiration in days | `7` | No |
| **`LOGIN_RATE_LIMIT_MAX`** | Max failed logins per IP per 15 min (`0` disables) | `5` | No |
| **`LOG_LEVEL`** | Pino log level (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`) | `debug` (dev) / `info` (prod) | No |
| **`SMTP_HOST`** | Hostname of SMTP mail server for outbound notifications | `""` (Disabled by default) | Optional |
| **`SMTP_PORT`** | Port number for SMTP service | `587` | Optional |
| **`SMTP_USER`** | Username for SMTP authentication | `""` | Optional |
| **`SMTP_PASS`** | Password for SMTP authentication | `""` | Optional |
| **`SMTP_FROM`** | Default sender email address | `noreply@yourdomain.com` | Optional |
