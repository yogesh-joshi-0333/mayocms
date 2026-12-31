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
of the last 7 days and the oldest of each of the last 4 weeks and 6 months (at most 17), trimmed to the
owner's **Backups kept** cap (default 10; raise it to 17 for the full depth).
Backups an update snapshot needs for rollback and `pre-*` safety backups
younger than 7 days are always kept, even past the cap; a backup whose
offsite copy is still pending is kept ahead of plain older backups, within
the cap. A failed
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
How to bring a Mayo site back after the server, disk or database is lost.
Target: a restored site serving pages within **30 minutes** of having the
backup and a working machine (RTO). With the daily scheduler the newest
backup is at most about a day old, so at most about a day of changes can be
lost (RPO); take a manual backup before risky changes to shrink that.
- A whole-site bundle (`mayo backup:bundle <folder>`), or a database backup
  (`data/backups/*.db` on SQLite, `*.json.gz` on PostgreSQL/MySQL) plus a
  copy of `uploads/`, `themes/` and `plugins/`.
- The bundle passphrase, if the bundle was locked
  (`MAYO_BACKUP_PASSPHRASE`). It is never stored in the bundle.
- Your server settings (`.env` / `mayo.config`): `SITE_URL`, database
  connection, mail and storage secrets. Secrets are not in a database
  backup; keep them in your password manager.
- Node.js 24 or 26 and a fresh Mayo checkout/install.
Off-site copies: when `BACKUP_S3_BUCKET` (a private bucket, never the public
media bucket) is set, each scheduled backup is copied there. A failed copy
is recorded as pending and retried by the scheduler with growing pauses;
the local backup is never deleted because an upload failed. Retention keeps
a grandfather-father-son set (daily 7, weekly 4, monthly 6) within the
Backups-kept cap, so an old problem discovered late still has an older
backup to go back to.
1. Install Mayo on the new machine and point `MAYO_SITE_DIR` at the new
   site folder. Do not run the setup wizard to completion yet if you are
   restoring a bundle over it.
2. Put the server settings back (`.env`): `SITE_URL` (the new address if
   it changed), database, mail and storage values.
3. Bundle: `mayo backup:bundle-check <folder>` first (checks every part
   against its checksum), then `mayo backup:bundle-restore <folder> --yes`.
   This puts the files back and saves the bundle's database backup into
   `data/backups`.
4. Database: `mayo backup:list`, then
   `mayo backup:restore <fileName> --yes`. A safety backup of the current
   database is taken first, a backup from a newer Mayo is refused, and an
   older backup is migrated up to date during the restore.
5. New address? Rewrite stored addresses from the old origin to the new
   one: first `mayo backup:rewrite-origin https://old.example https://new.example --dry-run`
   to see the counts, then the same command with `--yes`. This updates
   settings, post content, menus, redirects and media data; unrelated
   external addresses are untouched.
6. Start Mayo and check: home page, one post, one uploaded picture,
   sign-in as an admin, Admin → Site Health, and that the next scheduled
   backup runs (or take one now with `mayo backup`).
7. Point DNS at the new machine last, once the checks above pass on the
   new address.
## When something is wrong
| Problem | What it means | What to do |
|---|---|---|
| Bundle check fails | A part is missing, cut or changed | Use another bundle copy (off-site bucket); do not restore a bundle that fails its check |
| Wrong passphrase | The bundle cannot be unlocked | The passphrase cannot be recovered from the bundle; use the copy in your password manager |
| Backup is from a newer Mayo | The backup's schema is ahead of this install | Update Mayo first, then restore |
| Off-site bucket is down | Uploads fail, local backups continue | Nothing is lost locally; pending copies retry automatically. Check credentials if it lasts days |
| Restored site shows the old address | Stored addresses still name the old origin | Run `backup:rewrite-origin` (step 5) and set `SITE_URL` |
| Restore fails half-way | The safety backup names the way back | Restore the `pre-restore-*` safety backup named in the error |
A backup that has never been restored is a hope, not a backup. Once per
quarter, restore the newest bundle into a throwaway folder, start Mayo
against it on a spare port, and check the home page and sign-in. Note how
long it took; that is your real RTO.
