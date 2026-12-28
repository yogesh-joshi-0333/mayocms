# Permissions reference

<!-- Generated from packages/core/src/server/services/installer/seeder.ts. Do not edit by hand. -->

Permissions seeded on install, and which built-in role holds each. Custom roles can combine any of them.

| Permission | Description | super-admin | admin | editor | author | contributor | subscriber |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `posts:read` | Read posts and pages | yes | yes | yes | yes | yes | yes |
| `posts:create` | Create new posts and pages | yes | yes | yes | yes | yes |  |
| `posts:update` | Update existing posts and pages | yes | yes | yes | yes | yes |  |
| `posts:delete` | Delete posts and pages | yes | yes | yes |  |  |  |
| `posts:publish` | Publish or unpublish content | yes | yes | yes | yes |  |  |
| `posts:edit-others` | Edit, publish-manage and see every user's posts, not just your own | yes | yes | yes |  |  |  |
| `terms:manage` | Rename, merge, reorder and delete categories, tags and other terms | yes | yes | yes |  |  |  |
| `media:read` | Browse the media library | yes | yes | yes | yes | yes |  |
| `media:upload` | Upload and manage media assets | yes | yes | yes | yes |  |  |
| `media:delete` | Delete media assets | yes | yes | yes |  |  |  |
| `schema:manage` | Create and modify Custom Post Types and Fields | yes | yes |  |  |  |  |
| `users:manage` | Create, edit, and assign roles to users | yes | yes |  |  |  |  |
| `settings:manage` | Modify white-label branding and global settings | yes | yes |  |  |  |  |
| `settings:server` | See and change server settings (site address, email, storage, limits); can redirect password-reset mail | yes |  |  |  |  |  |
| `plugins:manage` | Install, activate, and configure plugins | yes |  |  |  |  |  |
| `comments:moderate` | Review, approve, edit and delete comments from everyone | yes | yes | yes |  |  |  |
| `forms:manage` | Build forms and read everyone's form submissions | yes | yes | yes |  |  |  |
| `audit:read` | Read, check and export the audit log | yes | yes |  |  |  |  |
| `payments:manage` | View orders and refund payments | yes | yes |  |  |  |  |

## Roles

- `super-admin` (Super Administrator): Full unrestricted access to all platform settings, plugins, and content.
- `admin` (Administrator): Manages site content, users, media, and appearance.
- `editor` (Editor): Can publish and manage all posts, pages, and media.
- `author` (Author): Can write, edit, and publish their own posts.
- `contributor` (Contributor): Can write and submit own posts for review (pending), cannot publish.
- `subscriber` (Subscriber): Read-only member profile access.
