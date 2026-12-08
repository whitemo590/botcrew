import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `node:sqlite` is still flagged experimental, which is a real trade-off. It buys zero native
 * compilation, and it is contained in this one file: swapping in better-sqlite3 later means
 * editing here and nothing else.
 */

interface Statement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

const require = createRequire(import.meta.url);
const sqlite = require("node:sqlite") as { DatabaseSync: new (path: string) => SqliteDb };

export interface Db {
  raw: SqliteDb;
  /** Runs `fn` inside BEGIN/COMMIT. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T;
  get(key: string): string | null;
  set(key: string, value: string): void;
}

let depth = 0;

export function openDb(path: string): Db {
  const raw = new sqlite.DatabaseSync(path);
  // Pragmas are connection-level and some cannot run inside a transaction, so they are set here
  // rather than in a migration.
  raw.exec("PRAGMA journal_mode = WAL");
  raw.exec("PRAGMA foreign_keys = ON");

  const db: Db = {
    raw,
    transaction<T>(fn: () => T): T {
      if (depth > 0) {
        // Already inside a transaction: joining is what makes "one fact, one write" composable.
        return fn();
      }
      raw.exec("BEGIN IMMEDIATE");
      depth += 1;
      try {
        const result = fn();
        depth -= 1;
        raw.exec("COMMIT");
        return result;
      } catch (error) {
        depth -= 1;
        try {
          raw.exec("ROLLBACK");
        } catch {
          // A rollback failure must not mask the original error.
        }
        throw error;
      }
    },
    get(key) {
      const row = raw.prepare("SELECT v FROM kv WHERE k = ?").get(key);
      return row === undefined ? null : String(row["v"]);
    },
    set(key, value) {
      raw.prepare("INSERT INTO kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(
        key,
        value,
      );
    },
  };
  return db;
}

/** Append-only: migrations are never edited, only added. */
export function migrate(db: Db, dir: string): string[] {
  const applied = new Set<string>(
    db.raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'")
      .get() === undefined
      ? []
      : [],
  );
  void applied;

  const files = readdirSorted(dir);
  db.raw.exec(
    "CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );
  const done = new Set(
    db.raw.prepare("SELECT name FROM migrations").all().map((r) => String(r["name"])),
  );

  const ran: string[] = [];
  for (const file of files) {
    if (!file.endsWith(".sql") || done.has(file)) continue;
    const sql = readFileSync(join(dir, file), "utf8");
    db.transaction(() => {
      db.raw.exec(sql);
      db.raw
        .prepare("INSERT INTO migrations(name, applied_at) VALUES(?, ?)")
        .run(file, Date.now());
    });
    ran.push(file);
  }
  return ran;
}

function readdirSorted(dir: string): string[] {
  return (readFileSyncList(dir) ?? []).sort();
}

function readFileSyncList(dir: string): string[] {
  const fs = require("node:fs") as typeof import("node:fs");
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

export function migrationsDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
}
