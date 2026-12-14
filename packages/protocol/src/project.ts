import { z } from "zod";
import { IdSchema } from "./ids.ts";

/**
 * A project is the persistent container above jobs: instructions, a knowledge folder and the
 * jobs that share them. It is not an execution unit; plans still own execution.
 */
export const ProjectSchema = z.strictObject({
  id: IdSchema,
  name: z.string().min(1).max(40),
  description: z.string().max(200),
  instructions: z.string().max(2000),
  archived: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type Project = z.infer<typeof ProjectSchema>;
