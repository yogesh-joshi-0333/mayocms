# Disaster recovery

How to bring a Mayo site back after losing the server, the disk, or the
database. Target: a working site within **30 minutes** of having a backup
file and a fresh machine (RTO). With the daily scheduled backup, at most
**24 hours** of changes are lost (RPO); an offsite copy (`BACKUP_S3_BUCKET`)
means the backup itself survives losing the server.

## What you need

- The newest backup file from `data/backups/` on the old server, or from the
  private offsite bucket (`BACKUP_S3_BUCKET` under `BACKUP_S3_PREFIX`).
  SQLite sites: `mayo-backup-*.db`. PostgreSQL/MySQL sites: `*.json.gz`.
  A full-site bundle (database + uploads/themes/plugins) is better when you
  have one; it also restores the uploaded files.
- The site's secrets, kept **outside** the backup: the `.env` / config values
  (database URL, mail, storage keys, `SESSION_SECRET` if set). Backups hold
  password hashes, so treat the file as a secret itself.
- Node.js 24 or 26 and a fresh copy of Mayo at the same version or newer.
  A backup made by a **newer** Mayo is refused (`BACKUP_TOO_NEW`): update
  Mayo first, then restore.

## Restore, step by step

1. Install Mayo on the new machine and run the setup wizard once, or point
   `MAYO_SITE_DIR` at a fresh site folder. Do not invite anyone yet.
2. Put the backup file in `<site>/data/backups/`.
3. Verify before you restore: Admin → Tools → Backups shows the file, or run
   the backup verify/restore dry-run from the CLI. A corrupt file is refused
   before anything is written; try the next-newest backup.
4. Restore from Admin → Tools → Backups (super-admin only) or the CLI.
   Mayo first takes a `pre-restore` safety backup of the current database
   and rolls back to it if the restore fails part-way. A backup from an
   older Mayo is migrated to the current schema during the restore.
5. If the site moved to a new address, set `SITE_URL` to the new origin and
   check Settings → General. Absolute links inside old content still point
   at the old origin until they are edited; redirects can cover the old
   paths while DNS moves.
6. Re-enter any secrets that lived only on the old server (mail password,
   storage keys). Check Settings → Email with a test message.
7. Smoke checks, in order: the home page loads, an old post opens with its
   pictures, you can sign in as super-admin, Admin → Site Health shows no
   backup problem, and a new manual backup succeeds.
8. Turn the daily backup back on if it is off, confirm `BACKUP_S3_BUCKET`
   is a **private** bucket (never the public media bucket), and watch the
   next scheduled backup land: `GET /api/v1/tools/backups` reports the
   destination health and any pending offsite copies.

## Retention and offsite copies

Scheduled backups are kept grandfather-father-son style: the newest of each
of the last 7 days and the oldest of each of the last 4 weeks and 6 months (at most 17), plus any backup an
update snapshot needs for rollback, any `pre-*` safety backup younger than
7 days, and any backup whose offsite copy is still pending. A failed
offsite upload is recorded and retried on the hourly scheduler check with
growing pauses; the local file is never deleted by an upload failure.

## When something goes wrong

| Problem | What it means | Do this |
| --- | --- | --- |
| `BACKUP_CORRUPT` / integrity check fails | The file is damaged | Restore the next-newest backup; check the disk |
| `BACKUP_TOO_NEW` | Backup is from a newer Mayo | Update Mayo, then restore |
| Wrong bundle passphrase | The bundle cannot be opened | There is no recovery without it; use another backup |
| Offsite bucket unreachable | Uploads are pending, local backups continue | Fix credentials/network; pending copies retry hourly |
| Restore fails part-way | Mayo rolled back to the `pre-restore` safety backup | Read the error, fix the cause, restore again |
| Pictures missing after restore | Database restored without uploads | Restore the full-site bundle, or copy `uploads/` from the old server |

## Practise it

Once a quarter, restore the newest backup into a throwaway site folder and
run the smoke checks. A backup nobody has restored is a hope, not a backup.
