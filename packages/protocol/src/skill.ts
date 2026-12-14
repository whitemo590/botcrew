import { z } from "zod";
import { TimestampSchema } from "./ids.ts";

/** A markdown skill in the configured skill directory. Content is read on demand. */
export const SkillInfoSchema = z.strictObject({
  name: z.string().min(1).max(40),
  title: z.string().max(120),
  bytes: z.number().int().nonnegative(),
  updatedAt: TimestampSchema,
});
export type SkillInfo = z.infer<typeof SkillInfoSchema>;

export const SkillContentSchema = z.strictObject({
  name: z.string().min(1).max(40),
  title: z.string().max(120),
  text: z.string(),
  bytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type SkillContent = z.infer<typeof SkillContentSchema>;
