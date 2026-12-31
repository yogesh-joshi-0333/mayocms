/**
 * @module services/shared/mayo-range.ts
 * @description The `"mayo"` range a plugin or theme manifest declares (e.g. `">=0.1.0 <2"`), so a package
 * is refused by a Mayo it was not made for. Comparators: `>=` `>` `<=` `<` `=` `^` `~` or a bare version,
 * with the usual semver meaning for partial versions (`1.2` is 1.2.x, `>1.2` starts at 1.3.0,
 * `^0.0.3` is only 0.0.3, `~1` is 1.x). A prerelease (`1.0.0-beta`) sorts before its release.
 */

import { getMayoVersion } from '../../config/version.js';

const COMPARATOR = /^(>=|<=|>|<|=|\^|~)?v?(0|[1-9]\d{0,5})(?:\.(0|[1-9]\d{0,5}))?(?:\.(0|[1-9]\d{0,5}))?$/;
const VERSION = /^v?(0|[1-9]\d{0,5})(?:\.(0|[1-9]\d{0,5}))?(?:\.(0|[1-9]\d{0,5}))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

type Version = [number, number, number];
/** A version plus whether it is a prerelease of that version (which sorts just before it). */
interface ParsedVersion {
  parts: Version;
  prerelease: boolean;
}

const compare = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const parts = (range: string) => range.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/);

function parseVersion(version: string): ParsedVersion | null {
  if (typeof version !== 'string' || version.length > 64) return null;
  const match = VERSION.exec(version.trim());
  if (!match) return null;
  return { parts: [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)], prerelease: match[4] !== undefined };
}

/** Order of a parsed version against a plain release: a prerelease of the same version is just below it. */
function orderAgainst(current: ParsedVersion, wanted: Version): number {
  const order = compare(current.parts, wanted);
  return order === 0 && current.prerelease ? -1 : order;
}

export const isMayoRange = (range: string): boolean =>
  typeof range === 'string' && range.length <= 120 && range.trim() !== '' && parts(range).length <= 8 && parts(range).every((p) => COMPARATOR.test(p));

export function satisfiesMayo(range: string, version: string = getMayoVersion()): boolean {
  if (!isMayoRange(range)) return false;
  const current = parseVersion(version);
  if (!current) return false;
  return parts(range).every((part) => {
    const match = COMPARATOR.exec(part)!;
    const [, op = '=', major, minor, patch] = match;
    const given = patch !== undefined ? 3 : minor !== undefined ? 2 : 1;
    const wanted: Version = [Number(major), Number(minor ?? 0), Number(patch ?? 0)];
    const order = orderAgainst(current, wanted);
    // The first version after the partial one: 1 -> 2.0.0, 1.2 -> 1.3.0.
    const afterPartial: Version = given === 1 ? [wanted[0] + 1, 0, 0] : [wanted[0], wanted[1] + 1, 0];
    if (op === '>=') return order >= 0;
    if (op === '>') return given === 3 ? order > 0 : orderAgainst(current, afterPartial) >= 0;
    if (op === '<=') return given === 3 ? order <= 0 : orderAgainst(current, afterPartial) < 0;
    if (op === '<') return order < 0;
    if (op === '^') {
      // Same major; while 0.x the minor is fixed too, and ^0.0.x is that patch only.
      const ceiling: Version =
        wanted[0] > 0 || given === 1 ? [wanted[0] + 1, 0, 0] : wanted[1] > 0 || given === 2 ? [0, wanted[1] + 1, 0] : [0, 0, wanted[2] + 1];
      return order >= 0 && orderAgainst(current, ceiling) < 0;
    }
    if (op === '~') return order >= 0 && orderAgainst(current, afterPartial) < 0;
    return given === 3 ? order === 0 : order >= 0 && orderAgainst(current, afterPartial) < 0;
  });
}

/** A sentence for the admin, or null when the package fits this Mayo (or declares nothing). */
export function incompatibility(name: string, range: string | undefined): string | null {
  if (!range || satisfiesMayo(range)) return null;
  const clean = (v: string) => v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120);
  return `${clean(name)} needs Mayo ${clean(range)}; this site runs ${getMayoVersion()}.`;
}
