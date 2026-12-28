> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Troubleshooting & Resolution Runbook (troubleshooting.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This runbook catalogs known operational failure modes, root causes, and verified recovery procedures for Mayo.

---

## 1. Issue: "Site Stuck in Setup Loop" (`/setup`)

* **Symptom**: Visiting the site keeps redirecting to `/setup` even after installation completed.
* **Root Cause**: The file `data/installed.lock` was deleted, or the file permissions prevent the Node process from reading it.
* **Resolution**:
  1. Check if `data/mayo.db` exists.
  2. If the database is intact and contains users, re-create the lockfile:
     ```bash
     touch data/installed.lock
     chmod 644 data/installed.lock
     ```
  3. Restart the application: `pm2 restart mayo`.

---

## 2. Issue: "SQLITE_BUSY: database is locked"

* **Symptom**: API write requests fail with `503 DATABASE_LOCKED`.
* **Root Cause**: Multiple concurrent write transactions exceeded the 5,000ms `busy_timeout`, or an external process opened the `.db` file without WAL mode enabled.
* **Resolution**:
  1. Check for zombie Node.js processes holding locks:
     ```bash
     lsof data/mayo.db
     ```
  2. Verify WAL mode is active:
     ```bash
     sqlite3 data/mayo.db "PRAGMA journal_mode;"
     ```
     (Must output `wal`).
  3. Checkpoint WAL file:
     ```bash
     sqlite3 data/mayo.db "PRAGMA wal_checkpoint(TRUNCATE);"
     ```

---

## 3. Issue: "Uploaded Images Not Displaying on Frontend"

* **Symptom**: Uploads succeed in admin, but public pages show broken image icons.
* **Root Cause**: Nginx reverse proxy configuration does not alias the `/uploads/` path, or file permissions on `uploads/` prevent read access.
* **Resolution**:
  1. Ensure permissions are `755` for directories and `644` for files:
     ```bash
     chmod -R 755 uploads/
     ```
  2. Verify Express or Nginx location block aliases `/uploads/` to `./uploads/`.
