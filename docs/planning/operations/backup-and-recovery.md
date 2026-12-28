> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Backup & Disaster Recovery Guide (backup-and-recovery.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details automated backup procedures, point-in-time recovery, and emergency disaster restore protocols for Mayo.

---

## 1. Automated Nightly SQLite Backups

Because SQLite operates in WAL mode, copying the `.db` file directly while the server is active can result in an incomplete snapshot. Always use the SQLite `.backup` command or Node.js SQLite backup API:

### Automated Backup Script (`scripts/backup.sh`)
```bash
#!/bin/bash
set -euo pipefail

BACKUP_DIR="./data/backups"
TIMESTAMP=$(date +"%Y-%m-%d_%H%M%S")
DB_FILE="./data/mayo.db"
TARGET_FILE="${BACKUP_DIR}/mayo_${TIMESTAMP}.db.bak"

mkdir -p "${BACKUP_DIR}"

# Execute clean atomic online backup
sqlite3 "${DB_FILE}" ".backup '${TARGET_FILE}'"

# Compress backup
gzip -9 "${TARGET_FILE}"

# Retain only the last 14 days of backups
find "${BACKUP_DIR}" -name "*.db.bak.gz" -mtime +14 -delete

echo "Backup completed successfully: ${TARGET_FILE}.gz"
```

Configure via cron (`crontab -e`):
```cron
0 2 * * * ./scripts/backup.sh >> /var/log/mayo-backup.log 2>&1
```

---

## 2. Disaster Recovery & Restoration Protocol

In the event of database corruption or accidental data deletion:

1. **Stop the application process**:
   ```bash
   pm2 stop mayo
   ```
2. **Move corrupted database files to quarantine**:
   ```bash
   mv data/mayo.db data/mayo.db.corrupted_$(date +%s)
   rm -f data/mayo.db-wal data/mayo.db-shm
   ```
3. **Decompress and restore selected backup**:
   ```bash
   gunzip -c data/backups/mayo_2026-11-24_020000.db.bak.gz > data/mayo.db
   chmod 644 data/mayo.db
   ```
4. **Verify database integrity**:
   ```bash
   sqlite3 data/mayo.db "PRAGMA integrity_check;"
   ```
5. **Restart application**:
   ```bash
   pm2 restart mayo
   ```
