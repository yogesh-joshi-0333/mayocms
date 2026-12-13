/**
 * @module services/shared/mayo-range.ts
 * @description The `"mayo"` range a plugin or theme manifest declares (e.g. `">=0.1.0 <2"`), so a package
 * is refused by a Mayo it was not made for. Comparators: `>=` `>` `<=` `<` `=` `^` `~` or a bare version.
 */

import { getMayoVersion } from '../../config/version.js';

const COMPARATOR = /^(>=|<=|>|<|=|\^|~)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/;

type Version = [number, number, number];

const compare = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const parts = (range: string) => range.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/);

export const isMayoRange = (range: string): boolean => parts(range).every((p) => COMPARATOR.test(p));

export function satisfiesMayo(range: string, version: string = getMayoVersion()): boolean {
  const current = version.split(/[.+-]/).slice(0, 3).map(Number) as Version;
  return parts(range).every((part) => {
    const match = COMPARATOR.exec(part);
    if (!match) return false;
    const [, op = '=', major, minor, patch] = match;
    const wanted: Version = [Number(major), Number(minor ?? 0), Number(patch ?? 0)];
    const order = compare(current, wanted);
    if (op === '>=') return order >= 0;
    if (op === '>') return order > 0;
    if (op === '<=') return order <= 0;
    if (op === '<') return order < 0;
    // ^1.2 = same major (same minor while 0.x); ~1.2 = same minor.
    if (op === '^') return order >= 0 && current[0] === wanted[0] && (wanted[0] > 0 || current[1] === wanted[1]);
    if (op === '~') return order >= 0 && current[0] === wanted[0] && current[1] === wanted[1];
    return order === 0;
  });
}

/** A sentence for the admin, or null when the package fits this Mayo (or declares nothing). */
export function incompatibility(name: string, range: string | undefined): string | null {
  return !range || satisfiesMayo(range) ? null : `${name} needs Mayo ${range}; this site runs ${getMayoVersion()}.`;
}
