import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

/** The contents of a logical backup (`*.json.gz`, format 2), with each table's batches joined. */
export function readBackupFile(path: string) {
  const lines = gunzipSync(readFileSync(path)).toString('utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  const header = lines[0] as { dialect: string; formatVersion: number };
  const end = lines.at(-1) as { tables: Record<string, number> };
  const data: { core: Record<string, Array<Record<string, unknown>>>; runtime: Record<string, Array<Record<string, unknown>>> } = { core: {}, runtime: {} };
  for (const line of lines.slice(1, -1) as { core?: string; table?: string; rows: Array<Record<string, unknown>> }[]) {
    const [section, table] = line.core ? [data.core, line.core] : [data.runtime, line.table!];
    (section[table] ??= []).push(...line.rows);
  }
  return { header, tables: end.tables, data };
}
