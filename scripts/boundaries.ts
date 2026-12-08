import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Architecture rules, executable.
 *
 * The lesson worth copying from a much larger project: a layer diagram that only exists in a
 * document rots in weeks. Two hundred lines of analysis in `npm run check` keeps it true, and a
 * violation fails the build instead of showing up in a review six months later.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface Pkg {
  name: string;
  dir: string;
  layer: string;
  deps: string[];
}

const RANK: Record<string, number> = { L1: 1, L2: 2, L3: 3, L4: 4, L5: 5 };

/** Spawning processes is a capability, not a convenience: only these two may do it. */
const CHILD_PROCESS_ALLOWED = new Set(["@botcrew/tools", "@botcrew/server"]);

/** Direct filesystem access, same idea. `memory` reads the knowledge base and nothing else. */
const FS_ALLOWED = new Set(["@botcrew/tools", "@botcrew/server", "@botcrew/memory"]);

const FORBIDDEN_EVERYWHERE = ["electron"];

function listPackages(): Pkg[] {
  const out: Pkg[] = [];
  for (const group of ["packages", "apps"]) {
    const base = join(ROOT, group);
    let entries: string[];
    try {
      entries = readdirSync(base);
    } catch {
      continue;
    }
    for (const name of entries) {
      const dir = join(base, name);
      const manifest = join(dir, "package.json");
      let raw: string;
      try {
        raw = readFileSync(manifest, "utf8");
      } catch {
        continue;
      }
      const parsed = JSON.parse(raw) as {
        name?: string;
        botcrew?: { layer?: string };
        dependencies?: Record<string, string>;
      };
      out.push({
        name: parsed.name ?? `${group}/${name}`,
        dir,
        layer: parsed.botcrew?.layer ?? "?",
        deps: Object.keys(parsed.dependencies ?? {}),
      });
    }
  }
  return out;
}

function walk(dir: string): string[] {
  const files: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }
    for (const name of entries) {
      const full = join(current, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (name === "node_modules" || name === "dist" || name === "test") continue;
        stack.push(full);
      } else if (/\.(ts|tsx)$/.test(name)) {
        files.push(full);
      }
    }
  }
  return files;
}

const IMPORT_RE = /(?:^|\n)\s*(?:import|export)[^;]*?from\s+["']([^"']+)["']/g;

function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = IMPORT_RE.exec(text)) !== null) found.push(match[1]!);
  return found;
}

function main(): void {
  const packages = listPackages();
  const byName = new Map(packages.map((p) => [p.name, p]));
  const problems: string[] = [];

  for (const pkg of packages) {
    if (pkg.layer === "?") {
      problems.push(`${pkg.name}: package.json is missing "botcrew": { "layer": ... }`);
      continue;
    }
    if (pkg.layer !== "cross" && RANK[pkg.layer] === undefined) {
      problems.push(`${pkg.name}: unknown layer "${pkg.layer}"`);
      continue;
    }

    for (const dep of pkg.deps) {
      const target = byName.get(dep);
      if (target === undefined) continue;
      if (!directionOk(pkg.layer, target.layer)) {
        problems.push(`${pkg.name} (${pkg.layer}) must not depend on ${target.name} (${target.layer})`);
      }
    }

    const sourceRoot = join(pkg.dir, "src");
    for (const file of walk(sourceRoot)) {
      const where = relative(ROOT, file).replace(/\\/g, "/");

      for (const spec of importsOf(file)) {
        if (FORBIDDEN_EVERYWHERE.includes(spec)) {
          problems.push(`${where}: imports "${spec}" (the brain must run under plain node)`);
        }

        if (spec.startsWith("node:") && spec === "node:child_process") {
          if (!CHILD_PROCESS_ALLOWED.has(pkg.name)) {
            problems.push(
              `${where}: "node:child_process" is only allowed in ${[...CHILD_PROCESS_ALLOWED].join(", ")}`,
            );
          }
        }

        if ((spec.startsWith("node:") && spec === "node:fs") || spec === "fs") {
          if (!FS_ALLOWED.has(pkg.name)) {
            problems.push(`${where}: "${spec}" is only allowed in ${[...FS_ALLOWED].join(", ")}`);
          }
        }

        if (spec.startsWith("@botcrew/")) {
          const target = byName.get(spec);
          if (target !== undefined && !directionOk(pkg.layer, target.layer)) {
            problems.push(`${where}: imports ${spec} (${target.layer}) from a ${pkg.layer} package`);
          }
        }

        // A relative import that escapes the package is a cross-package dependency in disguise.
        if (spec.startsWith(".")) {
          const resolved = resolve(dirname(file), spec);
          if (!resolved.startsWith(pkg.dir)) {
            problems.push(`${where}: relative import escapes the package ("${spec}")`);
          }
        }
      }
    }
  }

  if (problems.length > 0) {
    for (const p of problems) console.error(`FAIL ${p}`);
    console.error(`\nboundaries: ${problems.length} violation(s)`);
    process.exitCode = 1;
    return;
  }

  console.log(`boundaries ok: ${packages.length} packages`);
}

function directionOk(from: string, to: string): boolean {
  if (to === "cross") return true;
  if (from === "cross") return to === "cross" || to === "L1";
  const a = RANK[from];
  const b = RANK[to];
  if (a === undefined || b === undefined) return true;
  return b <= a;
}

main();
