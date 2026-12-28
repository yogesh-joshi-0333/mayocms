> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Production Monitoring & Diagnostics (monitoring.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details health probes, log monitoring, memory inspection, and alert rules for production Mayo deployments.

---

## 1. Automated Health Check Probe

Configure your uptime monitoring service (e.g., UptimeRobot, BetterStack, Datadog) to probe:
* **URL**: `https://yourdomain.com/api/v1/health`
* **Method**: `GET`
* **Frequency**: Every 60 seconds
* **Expected Status**: `200 OK`
* **Alert Threshold**: Trigger PagerDuty/Email alert if 2 consecutive probes fail.

---

## 2. Inspecting Production Logs

Using PM2:
```bash
# Stream live application logs in JSON
pm2 logs mayo --json

# Filter error logs only
pm2 logs mayo --err
```

Using systemd journal:
```bash
journalctl -u mayo -f -p err
```

---

## 3. SQLite Database Health Diagnostics

Check WAL checkpoint status and file size:
```bash
sqlite3 data/mayo.db "PRAGMA wal_checkpoint;"
sqlite3 data/mayo.db "PRAGMA integrity_check;"
ls -lh data/mayo.db*
```
If `integrity_check` returns anything other than `ok`, proceed immediately to [operations/backup-and-recovery.md](backup-and-recovery.md).
