import type {
  ModelSettings,
  ModelTestResult,
  PermissionProfile,
  SettingsPatch,
  SettingsView,
} from "@botcrew/protocol";
import { createModelPort, type ModelConfig, type ModelPort } from "@botcrew/runtime";
import { PROFILES, isolationNote, type RuntimeKnobs } from "./config.ts";
import type { Db } from "./db.ts";

/**
 * Where the model configuration actually lives.
 *
 * Precedence is stored > environment, so a Settings save wins over `.env` without anyone having
 * to edit a file or restart the server. The port is rebuilt lazily: a run always starts with the
 * current configuration, an in-flight run keeps the one it started with.
 *
 * The API key is write-only: it is read here, used to build a port, and never leaves this module
 * except as `hasApiKey`.
 */

const DEFAULT_BASE: Record<string, string> = {
  openai: "https://api.openai.com",
  anthropic: "https://api.anthropic.com",
};

interface StoredModel {
  provider?: "openai" | "anthropic";
  model?: string;
  apiBase?: string;
  priceIn?: number;
  priceOut?: number;
}

interface StoredRuntime {
  permissionProfile?: PermissionProfile;
  budgetUsd?: number;
  confirmCostUsd?: number;
  dailyBudgetUsd?: number;
}

export interface ModelSource {
  /** Null when nothing is configured: callers must fail the run, not silently continue. */
  current(): ModelPort | null;
  /** A port for one bot's model override, using the same provider/base/key. */
  forModel(model: string): ModelPort | null;
  settings(): SettingsView;
  update(patch: SettingsPatch): SettingsView;
  test(): Promise<ModelTestResult>;
  /** Called once at startup so stored runtime knobs win over the environment defaults. */
  applyStoredRuntime(): void;
}

export function createModelSource(input: {
  db: Db;
  env: NodeJS.ProcessEnv;
  runtime: RuntimeKnobs;
  workspace: string;
  permissionProfile: PermissionProfile;
  /** Read-only settings: the UI must explain this instead of pretending the save failed. */
  lockSettings: boolean;
}): ModelSource {
  const { db, env, runtime } = input;
  let cached: { signature: string; port: ModelPort } | null = null;
  const modelPorts = new Map<string, ModelPort>();
  let storedProfile: PermissionProfile = input.permissionProfile;

  const readJson = <T>(key: string): T => {
    const raw = db.get(key);
    if (raw === null) return {} as T;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return {} as T;
    }
  };

  /**
   * `provider` is the wire protocol, not the vendor: every OpenAI-compatible gateway is
   * "openai" with a different API base. Coercing unknown values keeps a stray `.env` from
   * producing a settings payload the client cannot parse.
   */
  const normalizeProvider = (value: string | undefined): "openai" | "anthropic" =>
    value === "anthropic" ? "anthropic" : "openai";

  const num = (value: string | undefined): number | undefined => {
    if (value === undefined || value.trim() === "") return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  };

  function effective(): { config: ModelConfig | null; view: ModelSettings } {
    const stored = readJson<StoredModel>("settings.model");
    const provider = normalizeProvider(stored.provider ?? env["MODEL_PROVIDER"]);
    const model = (stored.model ?? env["MODEL_NAME"] ?? "").trim();
    const rawBase = (stored.apiBase ?? env["API_BASE"] ?? "").trim();
    const apiBase = (rawBase === "" ? DEFAULT_BASE[provider]! : rawBase).replace(/\/+$/, "");

    const priceIn = stored.priceIn ?? num(env["MODEL_PRICE_IN"]) ?? 0;
    const priceOut = stored.priceOut ?? num(env["MODEL_PRICE_OUT"]) ?? 0;

    const savedKey = db.get("settings.apiKey") ?? "";
    const envKey = env["API_KEY"] ?? env["OPENAI_API_KEY"] ?? env["ANTHROPIC_API_KEY"] ?? "";
    const apiKey = savedKey !== "" ? savedKey : envKey;
    const apiKeySource: ModelSettings["apiKeySource"] =
      savedKey !== "" ? "saved" : envKey !== "" ? "environment" : "none";

    const configured = apiKey !== "" && model !== "";

    return {
      config: configured
        ? {
            provider,
            model,
            apiBase,
            apiKey,
            priceInPerMTok: priceIn,
            priceOutPerMTok: priceOut,
          }
        : null,
      view: {
        provider,
        model,
        apiBase,
        priceIn,
        priceOut,
        hasApiKey: apiKey !== "",
        apiKeySource,
        configured,
      },
    };
  }

  function current(): ModelPort | null {
    const { config } = effective();
    if (config === null) return null;
    const signature = JSON.stringify([
      config.provider,
      config.model,
      config.apiBase,
      config.apiKey,
      config.priceInPerMTok,
      config.priceOutPerMTok,
    ]);
    if (cached === null || cached.signature !== signature) {
      cached = { signature, port: createModelPort(config) };
    }
    return cached.port;
  }

  function forModel(modelName: string): ModelPort | null {
    const trimmed = modelName.trim();
    if (trimmed === "") return current();
    const { config } = effective();
    if (config === null) return null;
    const override: ModelConfig = { ...config, model: trimmed };
    const signature = JSON.stringify([
      override.provider,
      override.model,
      override.apiBase,
      override.apiKey,
      override.priceInPerMTok,
      override.priceOutPerMTok,
    ]);
    const existing = modelPorts.get(signature);
    if (existing !== undefined) return existing;
    const port = createModelPort(override);
    modelPorts.set(signature, port);
    return port;
  }

  function settings(): SettingsView {
    return {
      model: effective().view,
      runtime: {
        permissionProfile: storedProfile,
        budgetUsd: runtime.budgetUsd,
        confirmCostUsd: runtime.confirmCostUsd,
        dailyBudgetUsd: runtime.dailyBudgetUsd,
      },
      workspace: input.workspace,
      isolationNote: isolationNote("whitelist"),
      locked: input.lockSettings,
    };
  }

  function applyRuntimePatch(patch: SettingsPatch): void {
    const stored = readJson<StoredRuntime>("settings.runtime");

    if (patch.permissionProfile !== undefined) {
      storedProfile = patch.permissionProfile;
      stored.permissionProfile = patch.permissionProfile;
    }
    if (patch.budgetUsd !== undefined) {
      runtime.budgetUsd = patch.budgetUsd;
      stored.budgetUsd = patch.budgetUsd;
    }
    if (patch.confirmCostUsd !== undefined) {
      runtime.confirmCostUsd = patch.confirmCostUsd;
      stored.confirmCostUsd = patch.confirmCostUsd;
    }
    if (patch.dailyBudgetUsd !== undefined) {
      runtime.dailyBudgetUsd = patch.dailyBudgetUsd;
      stored.dailyBudgetUsd = patch.dailyBudgetUsd;
    }

    // Mutating the shared knobs is deliberate: policy and plan creation read them per call.
    runtime.levels = PROFILES[storedProfile] ?? runtime.levels;
    db.set("settings.runtime", JSON.stringify(stored));
  }

  function update(patch: SettingsPatch): SettingsView {
    const stored = readJson<StoredModel>("settings.model");

    if (patch.provider !== undefined) stored.provider = patch.provider;
    if (patch.model !== undefined) stored.model = patch.model.trim();
    if (patch.apiBase !== undefined) {
      const base = patch.apiBase.trim();
      if (base !== "" && !/^https?:\/\//i.test(base)) {
        throw new Error("settings.invalid_api_base");
      }
      stored.apiBase = base;
    }
    if (patch.priceIn !== undefined) stored.priceIn = patch.priceIn;
    if (patch.priceOut !== undefined) stored.priceOut = patch.priceOut;

    db.set("settings.model", JSON.stringify(stored));

    if (patch.clearApiKey === true) {
      db.set("settings.apiKey", "");
    } else if (patch.apiKey !== undefined && patch.apiKey.trim() !== "") {
      db.set("settings.apiKey", patch.apiKey.trim());
    }

    applyRuntimePatch(patch);
    cached = null;
    modelPorts.clear();
    return settings();
  }

  async function test(): Promise<ModelTestResult> {
    const port = current();
    if (port === null) {
      return { ok: false, latencyMs: 0, message: "还没有填模型名或 API Key" };
    }

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      for await (const chunk of port.stream({
        messages: [{ role: "user", content: "只回复两个字：可用" }],
        tools: [],
        signal: controller.signal,
      })) {
        if (chunk.kind === "delta" || chunk.kind === "end") break;
      }
      return { ok: true, latencyMs: Date.now() - started, message: "连接正常" };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: describeModelError(error),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    current,
    forModel,
    settings,
    update,
    test,
    applyStoredRuntime() {
      const stored = readJson<StoredRuntime>("settings.runtime");
      if (stored.permissionProfile !== undefined) storedProfile = stored.permissionProfile;
      if (stored.budgetUsd !== undefined) runtime.budgetUsd = stored.budgetUsd;
      if (stored.confirmCostUsd !== undefined) runtime.confirmCostUsd = stored.confirmCostUsd;
      if (stored.dailyBudgetUsd !== undefined) runtime.dailyBudgetUsd = stored.dailyBudgetUsd;
      runtime.levels = PROFILES[storedProfile] ?? runtime.levels;
    },
  };
}

/**
 * Maps a failure onto something a person can act on. Never echoes the provider's body: it can
 * contain the request, and the request contains the prompt.
 */
export function describeModelError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("aborted") || message.includes("AbortError")) return "请求超时（20 秒）";
  const http = /model\.http_(\d{3})/.exec(message);
  if (http !== null) {
    const status = http[1];
    if (status === "401") return "密钥被拒绝（401），检查 API Key";
    if (status === "403") return "没有权限（403）";
    if (status === "404") return "接口地址或模型名不对（404）";
    if (status === "429") return "触发限流（429），稍后重试";
    return `请求失败（${status}）`;
  }
  if (message.includes("fetch failed") || message.includes("ENOTFOUND")) {
    return "连不上这个接口地址（网络或 DNS）";
  }
  return "请求失败，检查模型名、接口地址与密钥";
}
