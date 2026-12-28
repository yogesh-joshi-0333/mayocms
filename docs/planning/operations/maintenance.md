> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Maintenance & Upgrade Procedures (maintenance.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details routine database maintenance, platform upgrades, vacuuming, and log rotation for Mayo.

---

## 1. Routine SQLite Database Vacuuming

Over time, frequent edits, draft updates, and revision deletions leave fragmented empty pages in the SQLite database file. Reclaim unallocated space monthly:

```bash
# Force full database vacuum and optimize
sqlite3 ./data/mayo.db "VACUUM; PRAGMA optimize;"
```

---

## 2. Platform Upgrade Procedure

When upgrading to a new release:

1. **Create pre-upgrade backup**:
   ```bash
   ./scripts/backup.sh
   ```
2. **Pull latest source code**:
   ```bash
   git pull origin main
   ```
3. **Install updated dependencies**:
   ```bash
   npm ci
   ```
4. **Execute database migrations**:
   ```bash
   npm run db:migrate
   ```
5. **Rebuild production assets**:
   ```bash
   npm run build
   ```
6. **Reload application process**:
   ```bash
   pm2 reload mayo
   ```
7. **Verify health check**:
   ```bash
   curl -f http://127.0.0.1:4444/api/v1/health
   ```
