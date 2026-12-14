import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * One-command backup: a consistent SQLite snapshot plus (optionally) the workspace.
 *
 * `VACUUM INTO` is used instead of copying the database file: with WAL enabled, a plain copy
 * can miss the tail of the log. The snapshot is a normal SQLite file the app can open directly.
 */

const ROOT = resolve(import.meta.dirname, "..");
const DATA_DIR = resolve(process.env["DATA_DIR"] ?? join(ROOT, ".data"));
const WORKSPACE = resolve(process.env["WORKSPACE"] ?? join(ROOT, "workspace"));
const BACKUP_DIR = resolve(process.env["BACKUP_DIR"] ?? join(DATA_DIR, "backups"));
const DB_PATH = join(DATA_DIR, "botcrew.db");
const KEEP = Number(process.env["BACKUP_KEEP"] ?? 7);
const WITH_WORKSPACE = process.argv.includes("--with-workspace");

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
}

function main(): void {
  if (!existsSync(DB_PATH)) {
    console.error(`backup: database not found at ${DB_PATH}`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(BACKUP_DIR, { recursive: true });
  const name = `botcrew-${stamp()}`;
  const target = join(BACKUP_DIR, `${name}.db`);

  const db = new DatabaseSync(DB_PATH);
  try {
    // Single-quote escaping is enough for a generated path, but keep it explicit.
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }

  if (WITH_WORKSPACE) {
    cpSync(WORKSPACE, join(BACKUP_DIR, `${name}-workspace`), { recursive: true });
  }

  const backups = readdirSync(BACKUP_DIR)
    .filter((file) => file.startsWith("botcrew-") && file.endsWith(".db"))
    .map((file) => ({ file, time: statSync(join(BACKUP_DIR, file)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const old of backups.slice(Math.max(1, KEEP))) {
    rmSync(join(BACKUP_DIR, old.file), { force: true });
  }

  console.log(`backup: ${target}`);
  if (WITH_WORKSPACE) console.log(`backup: ${join(BACKUP_DIR, `${name}-workspace`)}`);
  console.log(`backup: kept ${Math.min(backups.length, Math.max(1, KEEP))} snapshot(s) in ${BACKUP_DIR}`);
}

main();
