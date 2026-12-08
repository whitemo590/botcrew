import { randomUUID } from "node:crypto";
import { z } from "zod";

/** Ids carry their kind, so a log line or a stray query is readable without a join. */
export const IdSchema = z
  .string()
  .regex(/^[a-z]{2,8}_[0-9a-f]{16,32}$/, "id");

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

export const TimestampSchema = z.number().int().nonnegative();

/**
 * Local identifiers inside a plan (deliverable ids, acceptance ids, step ids). These are slugs
 * authored by the coordinator, not global ids — pointing a plan at a global id would let it
 * reference rows it has no business referencing.
 */
export const SlugSchema = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/, "slug");
