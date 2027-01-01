# Settings reference

<!-- Generated from packages/core/src/server/services/system/site-settings-schema.ts. Do not edit by hand. -->

Every site setting `PUT`/`PATCH /api/v1/settings` accepts (and settings import validates the same way).
Environment variables are on the Configuration page of the docs site.

| Setting | What it does |
| --- | --- |
| `siteTitle` |  |
| `siteTagline` |  |
| `brandName` |  |
| `primaryColor` |  |
| `logoUrl` |  |
| `faviconUrl` |  |
| `footerText` |  |
| `helpUrl` | Help links in the admin: empty = Mayo docs, "off" = hidden, or an https address of your own docs. |
| `fontFamily` |  |
| `adminColor` | Colour of the admin's primary buttons; separate from the public site's primaryColor. |
| `postsPerPage` |  |
| `blogPublic` |  |
| `registrationOpen` |  |
| `commentsEnabled` |  |
| `commentModeration` |  |
| `revisionsPerPost` |  |
| `mediaQuotaMb` | Media library size limit in MB; 0 (default) = no limit. Uploads over it are refused (task 64). |
| `aiCrawlersAllowed` | Task 128: may AI crawlers read the public site (robots.txt rules)? |
| `formSubmissionRetentionDays` | Task 127: delete form submissions after this many days (0 = keep forever). |
| `aiCrawlersBlocked` | Task 128: AI crawlers blocked one by one in robots.txt (master switch above blocks all). |
| `commentIpRetentionDays` | Task 120/127: clear comment IP addresses after this many days (0 = keep forever). |
| `commentSpamRetentionDays` | Task 120/127: delete spam/trash comments after this many days (0 = keep forever). |
| `trashRetentionDays` | Days trashed content is kept before the daily purge deletes it for good: 7, 30 (default), 90, or 0 = keep forever. |
| `embedsClickToLoad` | Embeds load only after a visitor clicks (default on); a post/page can override it. |
| `webhookAutoDisableAfter` | Turn a webhook off after this many exhausted deliveries in a row: 5, 10 (default), 20, or 0 = never. |
| `aiMonthlyBudgetTokens` | Monthly AI assistant token cap; 0 (default) = no cap. Warn at 80%, stop at 100%. |
| `jobWorkerConcurrency` | Background jobs the worker runs at once: 1 (default), 2, 3, 4, 6 or 8. |
| `jobStaleMinutes` | Minutes a job may stay "running" before it counts as cut off: 5, 15 (default), 30 or 60. |
| `jobDefaultMaxAttempts` | Tries a new background job gets when its caller does not say: 1, 3 (default), 5 or 10. |
| `jobRetryBackoffCapSeconds` | Longest wait between job tries, in seconds: 30, 60 (default), 300 or 900. |
| `jobDeadNoticeHours` | Hours between "job gave up" mails for one job type: 1 (default), 6, 24, or 0 = never mail. |
| `settingsHistoryKeep` | Settings import/reset/revert history entries kept: 5, 20 (default), 50 or 100. |
| `requireAltText` | When on, the editor blocks publishing while an image has no description and is not decorative. Off by default: a warning only. |
| `sitemapExcludedPostTypes` | Post type slugs left out of sitemap.xml, comma-separated; empty lists every public type. |
| `jobsOldestPendingAlertMinutes` | Warn on the jobs card when the oldest waiting job is older than this; 0 = no warning. |
| `publicCacheSMaxAge` | Shared-cache lifetime for public pages in seconds (task 121); 0 = do not share-cache. |
| `pageCacheMaxEntries` | Pages kept in the public page cache: 0 turns it off, otherwise 10 to 5000 (default 200). |
| `pageCacheTtlMinutes` | Minutes a cached page may be served before rendering again: 1 to 1440 (default 10). |
| `backupIntervalHours` | Hours between scheduled backups: 6, 12, 24 (default), 72, 168, or 0 = off. |
| `backupRetentionCount` | Backups kept when a new one is made: 3 to 100 (default 10). |
| `jobHistoryRetentionDays` | Days finished background jobs are kept as history: 0 (forever), 7 (default), 30, 90 or 180. |
| `backupAgeAlertDays` | Site Health warns when the newest backup is older than this: 0 (never), 1, 3, 7 (default), 14 or 30 days. |
| `defaultCategoryId` | Category a new post gets when none is chosen; empty = the seeded Uncategorized category. |
| `timezone` |  |
| `dateFormat` |  |
| `hiddenAdminMenus` | White-label: admin menu ids to hide, comma separated (dashboard/settings/account never hide). |
| `layoutLockedRoles` | Client limits: role ids that may change words/pictures but not page layout, comma separated. |
| `auditRetentionDays` | Audit entries kept for this many days: 0 (forever), 30, 90, 180, 365 (default) or 730. AUDIT_RETENTION_DAYS in the environment wins over this. |
