# Spam Guard (free Mayo plugin, MIT)

Checks every new comment on your Mayo site **before it is saved** and sends the junk to spam or to your moderation queue. Everything happens on your own server: no outside service, no cookies, no scripts. Mayo never gives the plugin the commenter's email or IP address.

## What it does

A new comment is checked in this order (the first match wins):

1. A **spam word** in the name or the text: **spam**.
2. A web address in the **name** (on by default): **spam**.
3. More **links** than allowed (default 2): waits for approval, or **spam** if you choose that.
4. A **hold word** in the name or the text: waits for approval.

Otherwise the comment keeps the status Mayo gave it (waiting when comment moderation is on, approved when it is off). Spam Guard only makes a status stricter, never looser. Spam comments are kept under **Comments → Spam** so you can rescue a good one; their sender sees the usual "awaiting moderation" message and the post's author gets no mail.

Words and phrases match whole words, in any case (`casino` catches "CASINO" but not "occasional"). Comments from signed-in users are not checked, unless you turn that off.

## Settings (Admin → Plugins → Spam Guard → Settings)

| Setting | Default |
|---|---|
| Spam words (one word or phrase per line, or comma separated; up to 500) | empty |
| Hold words (same format) | empty |
| Most links allowed in a comment | 2 |
| Send comments with too many links to spam instead | off |
| Send comments with a web address in the name to spam | on |
| Do not check comments from signed-in users | on |

## Set up

1. Admin → Plugins → upload `mayo-spam-guard.zip` and approve its permissions.
2. Open its **Settings**, add your word lists and save.

## Permissions

| Permission | Why |
|---|---|
| `hooks:pre_comment_approved` | decide a new comment's status before it is saved |
| `options:own` | read its own settings |
| `admin:page` | the settings form |

## Licence

MIT, see `LICENSE`.
