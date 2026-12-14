import { z } from "zod";

/**
 * Model and runtime settings.
 *
 * The API key is write-only across the wire: it goes in, `hasApiKey` comes out. Nothing in the
 * UI, the logs or the audit trail ever sees the value once it is stored.
 */

export const ModelProviderSchema = z.enum(["openai", "anthropic"]);
export type ModelProvider = z.infer<typeof ModelProviderSchema>;

export const PermissionProfileSchema = z.enum(["strict", "balanced", "open"]);
export type PermissionProfile = z.infer<typeof PermissionProfileSchema>;

export const ModelSettingsSchema = z.strictObject({
  provider: ModelProviderSchema,
  model: z.string().max(120),
  apiBase: z.string().max(300),
  /** Per million tokens, used for the per-plan budget. Zero means "not tracked". */
  priceIn: z.number().min(0).max(1000),
  priceOut: z.number().min(0).max(1000),
  hasApiKey: z.boolean(),
  apiKeySource: z.enum(["saved", "environment", "none"]),
  configured: z.boolean(),
});
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;

export const RuntimeSettingsSchema = z.strictObject({
  permissionProfile: PermissionProfileSchema,
  budgetUsd: z.number().positive().max(100),
  confirmCostUsd: z.number().min(0).max(100),
  /** 0 means no daily cap. */
  dailyBudgetUsd: z.number().min(0).max(1000),
});
export type RuntimeSettings = z.infer<typeof RuntimeSettingsSchema>;

export const SettingsViewSchema = z.strictObject({
  model: ModelSettingsSchema,
  runtime: RuntimeSettingsSchema,
  workspace: z.string(),
  /** Surfaced verbatim in Settings so nobody believes Windows has command isolation. */
  isolationNote: z.string(),
  /** True when `settings.update` will be refused (public demo). The UI disables the form. */
  locked: z.boolean(),
});
export type SettingsView = z.infer<typeof SettingsViewSchema>;

export const SettingsPatchSchema = z.strictObject({
  provider: ModelProviderSchema.optional(),
  model: z.string().max(120).optional(),
  apiBase: z.string().max(300).optional(),
  /** Omit to keep the stored key; send an empty string with `clearApiKey` to remove it. */
  apiKey: z.string().max(400).optional(),
  clearApiKey: z.boolean().optional(),
  priceIn: z.number().min(0).max(1000).optional(),
  priceOut: z.number().min(0).max(1000).optional(),
  permissionProfile: PermissionProfileSchema.optional(),
  budgetUsd: z.number().positive().max(100).optional(),
  confirmCostUsd: z.number().min(0).max(100).optional(),
  dailyBudgetUsd: z.number().min(0).max(1000).optional(),
});
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export const ModelTestResultSchema = z.strictObject({
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  /** A short verdict, never containing the key or the provider's raw body. */
  message: z.string().max(200),
});
export type ModelTestResult = z.infer<typeof ModelTestResultSchema>;
