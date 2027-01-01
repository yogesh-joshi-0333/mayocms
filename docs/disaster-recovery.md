# Disaster recovery

How to bring a Mayo site back after losing the server, the disk, or the
database. Target: a working site within **30 minutes** of having a backup
file and a fresh machine (RTO). With the daily scheduled backup, at most
**24 hours** of changes are lost (RPO); take a manual backup before risky
changes to shrink that. An offsite copy (`BACKUP_S3_BUCKET`) means the
backup itself survives losing the server.

## What you need

- The newest backup file from `data/backups/` on the old server, or from the
  private offsite bucket (`BACKUP_S3_BUCKET` under `BACKUP_S3_PREFIX`).
  SQLite sites: `mayo-backup-*.db`. PostgreSQL/MySQL sites: `*.json.gz`.
  A full-site bundle (database + uploads/themes/plugins) is better when you
  have one; it also restores the uploaded files.
- The bundle passphrase, if the bundle was locked
  (`MAYO_BACKUP_PASSPHRASE`). It is never stored in the bundle, and there is
  no recovery without it.
- The site's secrets, kept **outside** the backup: the `.env` / config values
  (database URL, mail, storage keys, `SESSION_SECRET` if set). Backups hold
  password hashes, so treat the file as a secret itself.
- Node.js 24 or 26 and a fresh copy of Mayo at the same version or newer.
  A backup made by a **newer** Mayo is refused (`BACKUP_TOO_NEW`): update
  Mayo first, then restore.

## Restore, step by step

1. Install Mayo on the new machine, or point `MAYO_SITE_DIR` at a fresh
   site folder. Do not invite anyone yet, and do not run the setup wizard
   to completion if you are restoring a bundle over it.
2. Put the server settings back (`.env`): `SITE_URL` (the new address if
   it changed), database, mail and storage values.
3. Bundle first, when you have one: `mayo backup:bundle-check <folder>`
   (checks every part against its checksum), then
   `mayo backup:bundle-restore <folder> --yes`. This puts the files back
   and saves the bundle's database backup into `data/backups`. Without a
   bundle, put the backup file in `<site>/data/backups/` yourself.
4. Verify before you restore: Admin → Tools → Backups shows the file, or
   `mayo backup:list` plus the backup verify/restore dry-run from the CLI.
   A corrupt file is refused before anything is written; try the
   next-newest backup.
5. Restore from Admin → Tools → Backups (super-admin only) or
   `mayo backup:restore <fileName> --yes`. Mayo first takes a
   `pre-restore` safety backup of the current database and rolls back to
   it if the restore fails part-way. A backup from an older Mayo is
   migrated to the current schema during the restore.
6. New address? Rewrite stored addresses from the old origin to the new
   one: first
   `mayo backup:rewrite-origin https://old.example https://new.example --dry-run`
   to see the counts, then the same command with `--yes`. This updates
   settings, post content and canonical addresses, menus, redirects,
   media data, term fields and avatars; unrelated external addresses are
   untouched. Set `SITE_URL` to the new origin too (step 2).
7. Re-enter any secrets that lived only on the old server (mail password,
   storage keys). Check Settings → Email with a test message.
8. Smoke checks, in order: the home page loads, an old post opens with its
   pictures, you can sign in as super-admin, Admin → Site Health shows no
   backup problem, and a new manual backup succeeds.
9. Turn the daily backup back on if it is off, confirm `BACKUP_S3_BUCKET`
   is a **private** bucket (never the public media bucket), and watch the
   next scheduled backup land: `GET /api/v1/tools/backups` reports the
   destination health and any pending offsite copies.
10. Point DNS at the new machine last, once the checks above pass on the
    new address.

## Retention and offsite copies

Scheduled backups are kept grandfather-father-son style: the newest of each
of the last 7 days and the oldest of each of the last 4 weeks and 6 months
(at most 17), trimmed to the owner's **Backups kept** cap (default 10;
raise it to 17 for the full depth). Backups an update snapshot needs for
rollback and `pre-*` safety backups younger than 7 days are always kept,
even past the cap; a backup whose offsite copy is still pending is kept
ahead of plain older backups, within the cap. A failed offsite upload is
recorded and retried on the hourly scheduler check with growing pauses;
the local file is never deleted by an upload failure.

## When something goes wrong

| Problem | What it means | Do this |
| --- | --- | --- |
| `BACKUP_CORRUPT` / integrity check fails | The file is damaged | Restore the next-newest backup; check the disk |
| Bundle check fails | A part is missing, cut or changed | Use another bundle copy (offsite bucket); do not restore a bundle that fails its check |
| `BACKUP_TOO_NEW` | Backup is from a newer Mayo | Update Mayo, then restore |
| Wrong bundle passphrase | The bundle cannot be opened | There is no recovery without it; use another backup or the passphrase in your password manager |
| Offsite bucket unreachable | Uploads are pending, local backups continue | Fix credentials/network; pending copies retry hourly |
| Restore fails part-way | Mayo rolled back to the `pre-restore` safety backup | Read the error, fix the cause, restore again |
| Restored site shows the old address | Stored addresses still name the old origin | Run `backup:rewrite-origin` (step 6) and set `SITE_URL` |
| Pictures missing after restore | Database restored without uploads | Restore the full-site bundle, or copy `uploads/` from the old server |

## Practise it

Once a quarter, restore the newest backup or bundle into a throwaway site
folder, start Mayo against it on a spare port, and run the smoke checks
(home page and sign-in at least). Note how long it took; that is your real
RTO. A backup nobody has restored is a hope, not a backup.

The automated half of this practise runs with the test suite
(`packages/core/tests/unit/backup-dr-smoke.test.ts`): a real site is backed
up into a passphrase-locked bundle, the site folder is deleted, and the
bundle alone must bring back the database and the uploaded files, timed
against the RTO target, with anything written after the backup absent (the
RPO gap). It proves the restore path on a small site; the quarterly practise
above proves it on yours, at your size, with your passphrase and secrets.
