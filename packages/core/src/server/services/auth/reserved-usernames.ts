/**
 * Usernames nobody may take on a site they did not set up: system and route
 * names, and the words a visitor would read as "the site itself" (support,
 * official, security…). Public sign-up and an admin creating an account both
 * refuse them, so a member can never pose as the site team in comments or on
 * an author page. The person running setup is the owner and may still pick
 * `admin` or `support`; only route-collision names are refused there.
 */
const RESERVED = new Set([
  'admin',
  'administrator',
  'api',
  'wp-admin',
  'wp-json',
  'login',
  'logout',
  'register',
  'setup',
  'support',
  'help',
  'mayo',
  'system',
  'root',
  'anonymous',
  'deleted',
  'moderator',
  'staff',
  'official',
  'security',
  'abuse',
  'postmaster',
  'webmaster',
  'noreply',
  'no-reply',
  'info',
  'contact',
  'billing',
  'sales',
]);

/** Names refused even at setup: they collide with Mayo's own addresses or read as nobody. */
const RESERVED_AT_SETUP = new Set([
  'api',
  'wp-admin',
  'wp-json',
  'login',
  'logout',
  'register',
  'setup',
  'system',
  'anonymous',
  'deleted',
]);

export function isReservedUsername(username: string): boolean {
  return RESERVED.has(username.trim().toLowerCase());
}

export function isReservedAtSetup(username: string): boolean {
  return RESERVED_AT_SETUP.has(username.trim().toLowerCase());
}

export const RESERVED_USERNAME_MESSAGE = 'That username is reserved for the site itself. Choose another one.';
