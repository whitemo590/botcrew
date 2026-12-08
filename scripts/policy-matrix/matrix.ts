import { createPolicy } from "@botcrew/policy";
import { ALL_REASON_CODES } from "@botcrew/policy";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { baseContext, CASES, PROFILES } from "./cases.ts";

/**
 * The policy matrix. Three permission profiles x every case, golden-compared.
 *
 * Two properties are checked beyond equality:
 *  1. a deny must be able to prove itself — its explanation has to contain the same reason code
 *  2. every code produced must exist in the closed vocabulary
 * Without (1) a passing matrix only proves "it said deny", not "it knew why".
 */

const here = dirname(fileURLToPath(import.meta.url));
const expectedPath = join(here, "expected.tsv");

function loadExpected(): Map<string, string> {
  const text = readFileSync(expectedPath, "utf8");
  const map = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line === "" || line.startsWith("#")) continue;
    const [id, profile, decision, code] = line.split("\t");
    if (!id || !profile || !decision || !code) {
      throw new Error(`expected.tsv: malformed line: ${line}`);
    }
    map.set(`${id}/${profile}`, `${decision} ${code}`);
  }
  return map;
}

function main(): void {
  const expected = loadExpected();
  const policy = createPolicy();
  const known = new Set<string>(ALL_REASON_CODES);

  const diffs: string[] = [];
  const failures: string[] = [];
  let rows = 0;

  for (const [profileName, levels] of Object.entries(PROFILES)) {
    for (const testCase of CASES) {
      rows += 1;
      const ctx = baseContext(levels);
      const overridden = testCase.apply ? { ...ctx, ...testCase.apply(ctx, levels) } : ctx;
      const result = policy.evaluate(testCase.request, overridden);
      const actual = `${result.decision} ${result.reasonCode}`;
      const key = `${testCase.id}/${profileName}`;
      const want = expected.get(key);

      if (want === undefined) {
        failures.push(`missing expected row: ${key} (actual: ${actual})`);
        continue;
      }
      if (want !== actual) {
        diffs.push(`${key}\n  expected: ${want}\n  actual:   ${actual}`);
        continue;
      }

      if (!known.has(result.reasonCode)) {
        failures.push(`${key}: reason code not in vocabulary: ${result.reasonCode}`);
      }

      // The self-proof rule.
      if (result.decision === "deny") {
        const proven = result.explanation.some((s) => s.code === result.reasonCode);
        if (!proven) {
          failures.push(
            `${key}: deny without a matching step (codes: ${result.explanation
              .map((s) => s.code)
              .join(",")})`,
          );
        }
      }
      if (result.decision === "ask" && result.explanation.length < 2) {
        failures.push(`${key}: ask with no causal chain`);
      }
    }
  }

  const unused = [...expected.keys()].filter((k) => {
    const [id] = k.split("/");
    return !CASES.some((c) => c.id === id);
  });
  for (const k of unused) failures.push(`expected row for unknown case: ${k}`);

  if (diffs.length > 0 || failures.length > 0) {
    for (const d of diffs) console.error(`DIFF ${d}`);
    for (const f of failures) console.error(`FAIL ${f}`);
    console.error(`\npolicy matrix: ${rows} rows, ${diffs.length} diffs, ${failures.length} failures`);
    process.exitCode = 1;
    return;
  }

  console.log(`policy matrix ok: ${rows} rows across ${Object.keys(PROFILES).length} profiles`);
}

main();
