/** Plain words for the audit log and for the list of sessions. */

export const AUDIT_ACTIONS: Record<string, string> = {
  'auth.login': 'Signed in',
  'auth.login_failed': 'Sign-in failed',
  'auth.logout': 'Signed out',
  'auth.email_verified': 'Verified an email address',
  'user.registered': 'Signed up',
  'auth.password_reset': 'Reset the password',
  'auth.totp_enabled': 'Turned on two-factor sign-in',
  'auth.totp_disabled': 'Turned off two-factor sign-in',
  'account.updated': 'Changed their account',
  'account.email_change': 'Asked for a new email address',
  'account.recovery_codes': 'Made new recovery codes',
  'account.signed_out_others': 'Signed out another device',
  'app_password.created': 'Created an application password',
  'app_password.revoked': 'Revoked an application password',
  'api_token.created': 'Created an API token',
  'api_token.rotated': 'Rotated an API token',
  'api_token.revoked': 'Revoked an API token',
  'app_password.renamed': 'Renamed an application password',
  'app_password.expired_cleared': 'Cleared expired application passwords',
  'user.invite_cancelled': 'Cancelled an invitation',
  'user.password_reset_sent': 'Sent a password-reset link',
  'app_password.rotated': 'Replaced an application password token',
  'app_password.extended': 'Extended an application password',
  'passkey.created': 'Added a passkey',
  'passkey.deleted': 'Removed a passkey',
  'passkey.renamed': 'Renamed a passkey',
  'user.created': 'Created a user',
  'user.invited': 'Invited a user',
  'user.invite_resent': 'Sent the invitation again',
  'auth.mfa_policy_updated': 'Changed which roles must use two-factor sign-in',
  'user.updated': 'Changed a user',
  'user.role_changed': 'Changed the role of a user',
  'user.username_changed': 'Changed the username of a user',
  'user.deleted': 'Deleted a user',
  'user.unlocked': 'Unlocked sign-in for a user',
  'user.exported': 'Exported the user list',
  'user.imported': 'Imported users',
  'user.bulk_updated': 'Changed several users at once',
  'user.two_factor_reset': 'Reset two-factor sign-in for a user',
  'user.credentials_revoked': 'Ended sign-in methods for a user',
  'user.invites_resent': 'Sent invitations again',
  'account.email_change_cancelled': 'Cancelled an email change',
  'user.content_transferred': 'Moved a user\'s content to another account',
  'privacy.exported': 'Exported a person\'s data',
  'privacy.erased': 'Erased a person\'s data',
  'role.created': 'Created a role',
  'role.updated': 'Changed a role',
  'role.deleted': 'Deleted a role',
  'role.cloned': 'Copied a role',
  'role.imported': 'Imported roles from a file',
  'settings.updated': 'Changed settings',
  'jobs.history_pruned': 'Deleted old finished jobs',
  'jobs.type_paused': 'Paused a kind of background job',
  'jobs.type_resumed': 'Resumed a kind of background job',
  'settings.languages': 'Changed the languages',
  'server_settings.updated': 'Changed a server setting',
  'ai.policy_updated': 'Changed the AI rules',
  'ai.assistant_updated': 'Changed the AI assistant settings',
  'model.created': 'Created a model',
  'model.updated': 'Changed a model',
  'model.deleted': 'Deleted a model',
  'content_type.created': 'Created a content type',
  'content_type.updated': 'Changed a content type',
  'content_type.deleted': 'Deleted a content type',
  'field.created': 'Added a field',
  'field.updated': 'Changed a field',
  'field.deleted': 'Deleted a field',
  'route.created': 'Created a route',
  'route.updated': 'Changed a route',
  'route.deleted': 'Deleted a route',
  'webhook.created': 'Created a webhook',
  'webhook.updated': 'Changed a webhook',
  'webhook.deleted': 'Deleted a webhook',
  'webhook.secret_rotated': 'Changed a webhook secret',
  'webhook.redelivered': 'Sent a webhook delivery again',
  'webhook.test_queued': 'Queued a webhook test',
  'job.retried': 'Queued a job again',
  'job.cancelled': 'Cancelled a job',
  'job.deleted': 'Deleted a job',
  'job.purged_completed': 'Removed finished jobs',
  'job.purged_dead': 'Removed dead jobs',
  'redirect.imported': 'Imported redirects',
  'plugin.installed': 'Installed a plugin',
  'plugin.activated': 'Turned on a plugin',
  'plugin.deactivated': 'Turned off a plugin',
  'plugin.deleted': 'Deleted a plugin',
  'plugin.rolled_back': 'Went back to an earlier plugin version',
  'plugin.settings_updated': 'Changed plugin settings',
  'marketplace.installed': 'Installed from the marketplace',
  'licence.removed': 'Removed a licence',
  'theme.installed': 'Installed a theme',
  'theme.rolled_back': 'Went back to an earlier theme version',
  'theme.sample_content_added': 'Added sample content of a theme',
  'theme.sample_content_removed': 'Removed sample content of a theme',
  'theme.activated': 'Switched the theme',
  'theme.deleted': 'Deleted a theme',
  'theme.file_changed': 'Changed a theme file',
  'theme.file_restored': 'Restored a theme file',
  'theme.customized': 'Published theme changes',
  'theme.risk_confirmed': 'Accepted a theme that Mayo cannot verify',
  'content.published': 'Published a page or post',
  'content.unpublished': 'Took a page or post off the site',
  'content.exported': 'Exported content',
  'content.imported': 'Imported content',
  'backup.created': 'Made a backup',
  'backup.downloaded': 'Downloaded a backup',
  'backup.deleted': 'Deleted a backup',
  'backup.restored': 'Restored a backup',
  'backup.pruned': 'Deleted old backups',
  'cache.purged': 'Cleared the page cache',
  'jobs.recurring_run': 'Ran a maintenance job now',
  'maintenance.changed': 'Changed maintenance mode',
  'jobs.recovered_stale': 'Recovered stuck background jobs',
  'maintenance.scheduled': 'Planned a maintenance window',
  'maintenance.schedule_cleared': 'Cancelled the planned maintenance window',
  'jobs.pause_changed': 'Paused or resumed background jobs',
  'audit.retention_run': 'Purged old audit log entries',
  'diagnostics.downloaded': 'Downloaded the diagnostics bundle',
  'update.started': 'Started an update',
  'update.rolled_back': 'Went back to the version before the update',
  'payment.refunded': 'Refunded an order',
  'payment.unmatched_dismissed': 'Dismissed an unmatched payment',
  'payment.subscription_cancelled': 'Cancelled a subscription',
  'audit.exported': 'Exported the audit log',
};

const REASONS: Record<string, string> = {
  AUTH_INVALID_CREDENTIALS: 'wrong email or password',
  AUTH_RATE_LIMITED: 'too many attempts',
  AUTH_ACCOUNT_DISABLED: 'account is not active',
  INVALID_TOTP_CODE: 'wrong two-factor code',
};

/** `site_tagline`, `siteTagline` and `some.code` as words. */
const words = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._]+/g, ' ').toLowerCase();

export function auditAction(action: string): string {
  if (AUDIT_ACTIONS[action]) return AUDIT_ACTIONS[action];
  const text = action.startsWith('content.bulk.') ? `bulk action: ${words(action.slice(13))}` : words(action);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function auditDetails(details: unknown): string {
  if (details === null || typeof details !== 'object') return details == null ? '' : String(details);
  const { from, to, ...rest } = details as Record<string, unknown>;
  const parts = from !== undefined && to !== undefined ? [`from ${String(from)} to ${String(to)}`] : [];
  for (const [key, value] of Object.entries(rest)) {
    if (value === null || value === undefined) continue;
    if (key === 'fields' || key === 'keys') parts.push(`fields: ${(value as unknown[]).map((v) => words(String(v))).join(', ')}`);
    else if (key === 'reason') parts.push(REASONS[String(value)] ?? words(String(value)));
    else if (key === 'ip') parts.push(`from address ${String(value)}`);
    else parts.push(`${words(key)}: ${Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value)}`);
  }
  return parts.join('; ');
}

const BROWSERS: Array<[RegExp, string]> = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS)\//, 'Chrome'],
  [/\bSafari\//, 'Safari'],
];
const SYSTEMS: Array<[RegExp, string]> = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/CrOS/, 'ChromeOS'],
  [/Mac OS X|Macintosh/, 'Mac'],
  [/Linux/, 'Linux'],
];

/** "Chrome on Windows" for a browser's user agent; anything else (a script, an app) as it is. */
export function deviceName(userAgent: string): string {
  const browser = BROWSERS.find(([re]) => re.test(userAgent))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(userAgent))?.[1];
  return browser && system ? `${browser} on ${system}` : (browser ?? system ?? userAgent);
}
