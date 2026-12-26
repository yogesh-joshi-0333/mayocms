/**
 * @module server/services/shared/node-version.ts
 * @description Which Node.js versions Mayo supports. Keep in sync with `engines` in package.json and scripts/check-node.cjs.
 */

/** First supported minor of each supported major (the long-term-support lines). */
const SUPPORTED: Record<number, number> = { 24: 11, 26: 13 };

/** True for Node 24.11 and later 24.x, and 26.13 and later. Other lines (25, 27 and so on) are not supported. */
export function isSupportedNode(version: string): boolean {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number);
  if (major === undefined || minor === undefined || Number.isNaN(major) || Number.isNaN(minor)) return false;
  const first = SUPPORTED[major];
  return first !== undefined && minor >= first;
}
