import { getTableColumns, getTableName, is, Table } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as sqlite from "../../src/server/db/schema.js";
import * as pg from "../../src/server/db/pg-schema.js";
import * as mysql from "../../src/server/db/mysql-schema.js";

function shape(mod: Record<string, unknown>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const v of Object.values(mod)) {
    if (is(v, Table))
      out[getTableName(v)] = Object.values(getTableColumns(v))
        .map((c) => c.name)
        .sort();
  }
  return out;
}

// Known, intentional divergences. Adding to this list needs review; new drift must fail.
// postgres-only columns found by the first parity audit (#79); tracked for cleanup in a follow-up.
const KNOWN_EXTRA: Record<string, Record<string, string[]>> = {
  postgres: {
    users: ["is_active"],
    custom_post_types: ["is_public", "is_system"],
    post_custom_fields: ["id"],
    menus: ["created_at"],
  },
};

describe("schema parity (sqlite / postgres / mysql)", () => {
  const base = shape(sqlite as Record<string, unknown>);
  it.each([
    ["postgres", shape(pg as Record<string, unknown>)],
    ["mysql", shape(mysql as Record<string, unknown>)],
  ])("%s has the same tables and columns as sqlite", (name, other) => {
    expect(Object.keys(other).sort()).toEqual(Object.keys(base).sort());
    for (const t of Object.keys(base)) {
      const extra = KNOWN_EXTRA[name as string]?.[t] ?? [];
      const actual = (other[t] ?? []).filter((c) => !extra.includes(c));
      expect(actual, `columns of table ${t}`).toEqual(base[t]);
    }
  });
});
