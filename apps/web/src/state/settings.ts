import type { ApiKeyCreated, SettingsPatch, SettingsView } from "@botcrew/protocol";
import { rpc } from "../peer.ts";
import { state, set, fail } from "./core.ts";
import { describeRpcError } from "../format.ts";
import { download } from "./download.ts";

let usageLoadToken = 0;
let usageRefreshTimer: ReturnType<typeof setTimeout> | null = null;
export async function loadSkills(): Promise<void> {
  set({ skillsLoading: true });
  try {
    const skills = await rpc("skills.list", {});
    set({ skills, skillsLoading: false });
  } catch {
    set({ skillsLoading: false });
  }
}

export async function readSkill(name: string): Promise<void> {
  if (state.skillTexts[name] !== undefined) return;
  try {
    const content = await rpc("skills.read", { name });
    set({ skillTexts: { ...state.skillTexts, [name]: content } });
  } catch (error) {
    fail(error);
  }
}

export async function loadMcpServers(): Promise<void> {
  set({ mcpLoading: true });
  try {
    const servers = await rpc("mcp.servers.list", {});
    set({ mcpServers: servers, mcpLoading: false });
  } catch {
    set({ mcpLoading: false });
  }
}

export async function addMcpServer(input: {
  name: string;
  command: string;
  args: string[];
  readOnlyTools: string[];
}): Promise<boolean> {
  try {
    await rpc("mcp.servers.add", input);
    await loadMcpServers();
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

export async function removeMcpServer(id: string): Promise<void> {
  try {
    await rpc("mcp.servers.remove", { id });
    const nextTools = { ...state.mcpTools };
    delete nextTools[id];
    set({
      mcpServers: state.mcpServers.filter((server) => server.id !== id),
      mcpTools: nextTools,
    });
  } catch (error) {
    fail(error);
  }
}

export async function loadMcpTools(serverId: string): Promise<void> {
  set({ mcpLoading: true });
  try {
    const tools = await rpc("mcp.tools.list", { serverId });
    set({
      mcpTools: { ...state.mcpTools, [serverId]: tools },
      mcpLoading: false,
    });
  } catch (error) {
    set({ mcpLoading: false });
    fail(error);
  }
}

export async function loadApiKeys(): Promise<void> {
  try {
    const apiKeys = await rpc("apiKeys.list", {});
    set({ apiKeys });
  } catch {
    // The panel is secondary; a failure must not block Settings.
  }
}

export async function createApiKey(
  name: string,
  dailyBudgetUsd: number,
): Promise<ApiKeyCreated | null> {
  try {
    const created = await rpc("apiKeys.create", { name, dailyBudgetUsd });
    set({ apiKeys: [created.key, ...state.apiKeys] });
    return created;
  } catch (error) {
    fail(error);
    return null;
  }
}

export async function revokeApiKey(id: string): Promise<void> {
  try {
    await rpc("apiKeys.revoke", { keyId: id });
    set({ apiKeys: state.apiKeys.filter((key) => key.id !== id) });
  } catch (error) {
    fail(error);
  }
}

export async function loadUsage(): Promise<void> {
  const token = ++usageLoadToken;
  try {
    const usage = await rpc("usage.summary", {});
    if (token !== usageLoadToken) return;
    set({ usage });
  } catch {
    // Usage is a secondary badge; a failed refresh must not surface as a blocking error.
  }
}

export async function exportUsage(): Promise<void> {
  try {
    const report = await rpc("usage.export", {});
    const blob = new Blob([report.csv], { type: "text/csv;charset=utf-8" });
    download(blob, report.filename);
  } catch (error) {
    fail(error);
  }
}

export function scheduleUsageRefresh(): void {
  if (usageRefreshTimer !== null) clearTimeout(usageRefreshTimer);
  usageRefreshTimer = setTimeout(() => {
    usageRefreshTimer = null;
    void loadUsage();
  }, 500);
}

/* ---------------------------------------------------------------- settings */

/**
 * Settings live next to `info` because the sidebar reads its model line from `info`. Keeping the
 * two in sync here means a save and a broadcast touch exactly one place.
 */
export function applySettings(settings: SettingsView): void {
  const info = state.info;
  set({
    settings,
    info:
      info === null
        ? info
        : {
            ...info,
            model: {
              provider: settings.model.provider,
              name: settings.model.model,
              configured: settings.model.configured,
            },
          },
  });
}

export function openSettings(): void {
  showSettingsPage("模型");
}

export function showSettingsPage(settingsPage: typeof state.settingsPage): void {
  set({ settingsOpen: true, settingsPage, settingsTest: null });
  if (state.settings === null) void loadSettings();
  void loadUsage();
}

export function closeSettings(): void {
  set({ settingsOpen: false, settingsTest: null });
}

export async function loadSettings(): Promise<void> {
  try {
    applySettings(await rpc("settings.get", {}));
  } catch (error) {
    set({ error: describeRpcError(error) });
  }
}

export async function saveSettings(patch: SettingsPatch): Promise<boolean> {
  set({ settingsBusy: true });
  try {
    applySettings(await rpc("settings.update", patch));
    set({ settingsBusy: false, settingsTest: null });
    return true;
  } catch (error) {
    set({ settingsBusy: false, error: describeRpcError(error) });
    return false;
  }
}

export async function testModelSettings(): Promise<void> {
  set({ settingsBusy: true, settingsTest: null });
  try {
    const result = await rpc("settings.testModel", {});
    set({ settingsTest: result, settingsBusy: false });
  } catch (error) {
    set({
      settingsBusy: false,
      settingsTest: { ok: false, latencyMs: 0, message: describeRpcError(error) },
    });
  }
}

export function changeSettingsPage(settingsPage: typeof state.settingsPage): void {
  set({ settingsPage });
}
