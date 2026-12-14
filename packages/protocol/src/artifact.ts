import { z } from "zod";
import { IdSchema, TimestampSchema } from "./ids.ts";

/**
 * A file a plan actually produced. It points at a workspace path and carries the hash of the
 * bytes at capture time, so the UI can show "this is what the step delivered" and later notice
 * that the file changed underneath it.
 */

export const ArtifactKind = z.enum(["md", "html", "svg", "json", "other"]);
export type ArtifactKind = z.infer<typeof ArtifactKind>;

export const ArtifactSchema = z.strictObject({
  id: IdSchema,
  conversationId: IdSchema,
  planId: IdSchema,
  stepId: z.string().min(1).max(24),
  runId: IdSchema.nullable(),
  /** Workspace-relative, forward slashes. */
  path: z.string().min(1).max(1024),
  kind: ArtifactKind,
  bytes: z.number().int().nonnegative(),
  sha256: z.string().length(64),
  createdAt: TimestampSchema,
  /** The user marked this version as delivered. */
  acceptedAt: TimestampSchema.nullable(),
});
export type Artifact = z.infer<typeof ArtifactSchema>;

export const ArtifactReadSchema = z.strictObject({
  artifact: ArtifactSchema,
  /** Present for text-like kinds (md/html/svg/json/other textual files). */
  text: z.string().optional(),
  /** Present for binary kinds. */
  base64: z.string().optional(),
  truncated: z.boolean(),
  /** The file on disk no longer matches the captured hash. */
  stale: z.boolean(),
});
export type ArtifactRead = z.infer<typeof ArtifactReadSchema>;
