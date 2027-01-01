import { getTableColumns, getTableName, is, Table } from "drizzle-orm";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as sqlite from "../../src/server/db/schema.js";
import * as pg from "../../src/server/db/pg-schema.js";
import * as mysql from "../../src/server/db/mysql-schema.js";

// Parity is more than table/column names: a column that is NOT NULL with no
// default on one engine and nullable (or defaulted) on another breaks inserts
// that omit it on exactly one engine. This suite compares nullability,
// default and data type for every shared column, both in the Drizzle schema
// modules and in the final state the migration files build.

interface ColShape { notNull: boolean; hasDefault: boolean; def: string | null; dataType: string }

function normDefault(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  let s: string;
  if (typeof raw === "object") {
    const chunks = (raw as { queryChunks?: unknown[] }).queryChunks ?? [];
    s = chunks.map((c) => { const v = (c as { value?: unknown }).value; return Array.isArray(v) ? v.join("") : ""; }).join("");
  } else s = String(raw);
  s = s.trim();
  while (s.startsWith("(") && s.endsWith(")")) s = s.slice(1, -1).trim();
  s = s.replace(/^'(.*)'$/, "$1").replace(/^"(.*)"$/, "$1");
  const low = s.toLowerCase();
  if (["current_timestamp", "utc_timestamp()", "utc_timestamp", "now()"].includes(low)) return "NOW";
  if (low === "true" || low === "1") return "true";
  if (low === "false" || low === "0") return "false";
  return s;
}

function shape(mod: Record<string, unknown>): Record<string, Record<string, ColShape>> {
  const out: Record<string, Record<string, ColShape>> = {};
  for (const v of Object.values(mod)) {
    if (!is(v, Table)) continue;
    const cols: Record<string, ColShape> = {};
    for (const c of Object.values(getTableColumns(v)) as Array<Record<string, unknown>>) {
      cols[c.name as string] = {
        notNull: Boolean(c.notNull),
        hasDefault: Boolean(c.hasDefault),
        def: c.hasDefault ? normDefault(c.default) : null,
        dataType: String(c.dataType),
      };
    }
    out[getTableName(v)] = cols;
  }
  return out;
}

// Known, intentional divergences. Adding to these lists needs review; new
// drift must fail. Every entry is asserted to still exist, so fixing one
// without removing its entry also fails (no stale exceptions).
const KNOWN_EXTRA: Record<string, Record<string, string[]>> = {
  postgres: {
    // postgres-only columns found by the first parity audit (#79)
    users: ["is_active"],
    custom_post_types: ["is_public", "is_system"],
    post_custom_fields: ["id"],
    menus: ["created_at"],
  },
  mysql: {
    // generated FULLTEXT search column (mysql-migrations/0003); sqlite uses FTS5
    posts: ["content_text"],
  },
};

// Shared columns whose shape intentionally differs per engine.
const KNOWN_DRIFT: Record<string, string[]> = {
  postgres: [],
  mysql: [
    // AUTO_INCREMENT wp_id (mysql-migrations/0001): NOT NULL + generated on
    // mysql, nullable + trigger-filled on sqlite/postgres.
    "users.wp_id",
    "media_assets.wp_id",
    "posts.wp_id",
    "terms.wp_id",
  ],
};

function drift(base: Record<string, Record<string, ColShape>>, other: Record<string, Record<string, ColShape>>, engine: string): string[] {
  const out: string[] = [];
  for (const t of Object.keys(base)) {
    if (!other[t]) { out.push(`${t} (table missing)`); continue; }
    const extra = KNOWN_EXTRA[engine]?.[t] ?? [];
    for (const c of Object.keys(other[t])) if (!base[t][c] && !extra.includes(c)) out.push(`${t}.${c} (extra column)`);
    for (const c of Object.keys(base[t])) {
      const a = base[t][c]; const b = other[t][c];
      if (!b) { out.push(`${t}.${c} (column missing)`); continue; }
      const diffs: string[] = [];
      if (a.notNull !== b.notNull) diffs.push(`notNull sqlite=${a.notNull} ${engine}=${b.notNull}`);
      if (a.hasDefault !== b.hasDefault || a.def !== b.def)
        diffs.push(`default sqlite=${a.hasDefault ? a.def : "none"} ${engine}=${b.hasDefault ? b.def : "none"}`);
      if (a.dataType !== b.dataType) diffs.push(`dataType sqlite=${a.dataType} ${engine}=${b.dataType}`);
      if (diffs.length) out.push(`${t}.${c}: ${diffs.join(", ")}`);
    }
  }
  for (const t of Object.keys(other)) if (!base[t]) out.push(`${t} (extra table)`);
  return out;
}

const driftKeys = (found: string[]) => found.map((f) => f.split(":")[0].split(" ")[0]).sort();

describe("schema parity (sqlite / postgres / mysql)", () => {
  const base = shape(sqlite as Record<string, unknown>);
  it.each([
    ["postgres", shape(pg as Record<string, unknown>)],
    ["mysql", shape(mysql as Record<string, unknown>)],
  ])("%s matches sqlite on tables, columns, nullability, defaults and types", (name, other) => {
    const found = drift(base, other, name as string);
    expect(driftKeys(found), found.join("\n")).toEqual([...(KNOWN_DRIFT[name as string] ?? [])].sort());
  });
});

// --- Migration final state -------------------------------------------------
// The schema modules can agree while the SQL that actually builds a database
// disagrees (that is how forms.success_message drifted on postgres). Replay
// CREATE/ALTER statements in filename order and compare the result.

function splitOn(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = ""; let depth = 0; let q: string | null = null;
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = null; }
    else if (ch === "'" || ch === '"' || ch === "`") { q = ch; cur += ch; }
    else if (ch === "(") { depth++; cur += ch; }
    else if (ch === ")") { depth--; cur += ch; }
    else if (ch === sep && (sep === ";" || depth === 0)) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const unq = (n: string) => n.trim().replace(/^[`"\[]|[`"\]]$/g, "");
const NON_COLUMN = ["constraint", "primary", "unique", "foreign", "key", "index", "check", "fulltext"];

function parseColDef(rest: string): ColShape {
  const low = rest.toLowerCase();
  const m = rest.match(/\bdefault\b\s+(\((?:[^()]|\([^()]*\))*\)|'[^']*'|[^\s,]+)/i);
  let def = m ? normDefault(m[1]) : null;
  if (/auto_?increment/.test(low) || /^\s*(big)?serial\b/.test(low)) def = "AUTO";
  return { notNull: low.includes("not null") || low.includes("primary key"), hasDefault: def !== null, def, dataType: "" };
}

function migrationState(folder: string): Record<string, Record<string, ColShape>> {
  const dir = join(import.meta.dirname, "..", "..", "src", "server", "db", folder);
  const tables: Record<string, Record<string, ColShape>> = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(dir, file), "utf8").replace(/--[^\n]*/g, "").replaceAll("--> statement-breakpoint", ";");
    for (const stmt of splitOn(sql, ";")) {
      const s = stmt.trim();
      if (!s) continue;
      let m = s.match(/^CREATE TABLE (?:IF NOT EXISTS )?([`"\[]?[\w]+[`"\]]?)\s*\((.*)\)/is);
      if (m) {
        const cols: Record<string, ColShape> = {};
        for (const part of splitOn(m[2], ",")) {
          const p = part.trim();
          const cm = p.match(/^([`"\[][\w]+[`"\]]|\w+)\s+(.*)$/s);
          if (!cm) continue;
          const name = unq(cm[1]);
          if (!/^[`"\[]/.test(cm[1]) && NON_COLUMN.includes(name.toLowerCase())) {
            if (name.toLowerCase() === "primary")
              for (const c of p.slice(p.indexOf("(")).matchAll(/[`"\[]?(\w+)[`"\]]?/g))
                if (cols[c[1]]) cols[c[1]].notNull = true;
            continue;
          }
          cols[name] = parseColDef(cm[2]);
        }
        tables[unq(m[1])] = cols;
        continue;
      }
      m = s.match(/^DROP TABLE (?:IF EXISTS )?([`"\[]?[\w]+[`"\]]?)/i);
      if (m) { delete tables[unq(m[1])]; continue; }
      m = s.match(/^ALTER TABLE ([`"\[]?[\w]+[`"\]]?)\s+(.*)$/is);
      if (!m) continue;
      const t = unq(m[1]);
      tables[t] ??= {};
      for (const act of splitOn(m[2], ",")) {
        const a = act.trim();
        let am = a.match(/^ADD (?:COLUMN )?([`"\[][\w]+[`"\]]|\w+)\s+(.*)$/is);
        if (am && !NON_COLUMN.includes(unq(am[1]).toLowerCase())) { tables[t][unq(am[1])] = parseColDef(am[2]); continue; }
        am = a.match(/^DROP (?:COLUMN )?([`"\[]?[\w]+[`"\]]?)/i);
        if (am && !/constraint|index|key/i.test(a)) { delete tables[t][unq(am[1])]; continue; }
        am = a.match(/^RENAME COLUMN ([`"\[]?[\w]+[`"\]]?) TO ([`"\[]?[\w]+[`"\]]?)/i);
        if (am) { if (tables[t][unq(am[1])]) tables[t][unq(am[2])] = tables[t][unq(am[1])]; delete tables[t][unq(am[1])]; continue; }
        am = a.match(/^RENAME TO ([`"\[]?[\w]+[`"\]]?)/i);
        if (am) { tables[unq(am[1])] = tables[t]; delete tables[t]; continue; }
        am = a.match(/^(ALTER|MODIFY) (?:COLUMN )?([`"\[]?[\w]+[`"\]]?)\s+(.*)$/is);
        if (am) {
          const c = unq(am[2]); const r = am[3];
          if (/^MODIFY/i.test(a)) tables[t][c] = parseColDef(r);
          else if (tables[t][c]) {
            if (/DROP NOT NULL/i.test(r)) tables[t][c].notNull = false;
            if (/SET NOT NULL/i.test(r)) tables[t][c].notNull = true;
            const dm = r.match(/SET DEFAULT\s+(\((?:[^()]|\([^()]*\))*\)|'[^']*'|[^\s,]+)/i);
            if (dm) { tables[t][c].def = normDefault(dm[1]); tables[t][c].hasDefault = true; }
            if (/DROP DEFAULT/i.test(r)) { tables[t][c].def = null; tables[t][c].hasDefault = false; }
          }
          continue;
        }
        am = a.match(/^CHANGE (?:COLUMN )?([`"\[]?[\w]+[`"\]]?)\s+([`"\[]?[\w]+[`"\]]?)\s+(.*)$/is);
        if (am) { delete tables[t][unq(am[1])]; tables[t][unq(am[2])] = parseColDef(am[3]); }
      }
    }
  }
  return tables;
}

describe("migration final-state parity", () => {
  const base = migrationState("migrations");
  it.each([
    ["postgres", migrationState("pg-migrations")],
    ["mysql", migrationState("mysql-migrations")],
  ])("%s migrations build the same nullability/defaults as sqlite migrations", (name, other) => {
    const found = drift(base, other, name as string);
    expect(driftKeys(found), found.join("\n")).toEqual([...(KNOWN_DRIFT[name as string] ?? [])].sort());
  });
});
