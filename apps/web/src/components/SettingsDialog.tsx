import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelProvider, PermissionProfile, SettingsView } from "@botcrew/protocol";
import {
  closeSettings,
  loadSettings,
  saveSettings,
  testModelSettings,
  useStore,
} from "../store.ts";

/**
 * Settings dialog.
 *
 * Two rules shape it:
 *  - the API key is write-only. The field starts empty, shows "已保存" when one exists, and the
 *    only actions are "replace" or "clear" — there is nothing to read back.
 *  - "测试连接" always tests what the *server* has saved, so a dirty form says so rather than
 *    quietly testing something the user has not committed.
 */

interface Draft {
  provider: ModelProvider;
  model: string;
  apiBase: string;
  priceIn: string;
  priceOut: string;
  permissionProfile: PermissionProfile;
  budgetUsd: string;
  confirmCostUsd: string;
}

const PROVIDERS: readonly { readonly id: ModelProvider; readonly label: string; readonly hint: string }[] = [
  {
    id: "openai",
    label: "OpenAI 兼容",
    hint: "任何兼容 /v1/chat/completions 的网关都选这个，把 API Base 换成网关地址即可。",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    hint: "使用 /v1/messages 协议。",
  },
];

const PROFILES: readonly { readonly id: PermissionProfile; readonly label: string; readonly hint: string }[] = [
  { id: "strict", label: "严格", hint: "读也归「询问」，几乎每步都会问你。" },
  { id: "balanced", label: "均衡", hint: "工作区内读放行；写、命令、联网按规则询问。" },
  { id: "open", label: "宽松", hint: "除危险操作外基本放行，适合自己用的机器。" },
];

const DEFAULT_BASE: Record<ModelProvider, string> = {
  openai: "https://api.openai.com",
  anthropic: "https://api.anthropic.com",
};

function draftFrom(settings: SettingsView): Draft {
  return {
    provider: settings.model.provider,
    model: settings.model.model,
    apiBase: settings.model.apiBase,
    priceIn: String(settings.model.priceIn),
    priceOut: String(settings.model.priceOut),
    permissionProfile: settings.runtime.permissionProfile,
    budgetUsd: String(settings.runtime.budgetUsd),
    confirmCostUsd: String(settings.runtime.confirmCostUsd),
  };
}

function toNumber(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function SettingsDialog() {
  const open = useStore((state) => state.settingsOpen);
  const settings = useStore((state) => state.settings);
  const busy = useStore((state) => state.settingsBusy);
  const test = useStore((state) => state.settingsTest);
  const connection = useStore((state) => state.connection);

  const [draft, setDraftState] = useState<Draft | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const firstFieldRef = useRef<HTMLInputElement | null>(null);

  // Opened before the socket was up (deep link, or a slow reconnect): fetch once it is online.
  useEffect(() => {
    if (open && settings === null && connection === "online") void loadSettings();
  }, [open, settings, connection]);

  // Re-seed the form whenever the dialog opens, or the stored values change underneath it.
  useEffect(() => {
    if (!open || settings === null) return;
    setDraftState(draftFrom(settings));
    setApiKey("");
    setClearKey(false);
    setFormError(null);
    setJustSaved(false);
    const timer = setTimeout(() => firstFieldRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent): void {
      if (event.key === "Escape") closeSettings();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const dirty = useMemo(() => {
    if (draft === null || settings === null) return false;
    return (
      draft.provider !== settings.model.provider ||
      draft.model !== settings.model.model ||
      draft.apiBase !== settings.model.apiBase ||
      draft.priceIn !== String(settings.model.priceIn) ||
      draft.priceOut !== String(settings.model.priceOut) ||
      draft.permissionProfile !== settings.runtime.permissionProfile ||
      draft.budgetUsd !== String(settings.runtime.budgetUsd) ||
      draft.confirmCostUsd !== String(settings.runtime.confirmCostUsd) ||
      apiKey.trim() !== "" ||
      clearKey
    );
  }, [draft, settings, apiKey, clearKey]);

  if (!open || settings === null || draft === null) return null;

  const providerHint = PROVIDERS.find((entry) => entry.id === draft.provider)?.hint ?? "";
  const profileHint = PROFILES.find((entry) => entry.id === draft.permissionProfile)?.hint ?? "";

  const patch = (next: Partial<Draft>): void => {
    setDraftState((current) => (current === null ? current : { ...current, ...next }));
    setJustSaved(false);
  };

  const onSave = async (): Promise<void> => {
    const model = draft.model.trim();
    if (model === "") {
      setFormError("模型名不能为空");
      return;
    }
    if (draft.apiBase.trim() !== "" && !/^https?:\/\//i.test(draft.apiBase.trim())) {
      setFormError("API Base 必须以 http:// 或 https:// 开头");
      return;
    }
    const budget = toNumber(draft.budgetUsd, settings.runtime.budgetUsd);
    if (budget <= 0) {
      setFormError("单计划预算必须大于 0");
      return;
    }

    setFormError(null);
    const ok = await saveSettings({
      provider: draft.provider,
      model,
      apiBase: draft.apiBase.trim(),
      priceIn: toNumber(draft.priceIn, 0),
      priceOut: toNumber(draft.priceOut, 0),
      permissionProfile: draft.permissionProfile,
      budgetUsd: budget,
      confirmCostUsd: toNumber(draft.confirmCostUsd, settings.runtime.confirmCostUsd),
      ...(apiKey.trim() === "" ? {} : { apiKey: apiKey.trim() }),
      ...(clearKey ? { clearApiKey: true } : {}),
    });
    if (ok) {
      setApiKey("");
      setClearKey(false);
      setJustSaved(true);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => closeSettings()}>
      <section
        className="modal settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <h2 id="settings-title">设置</h2>
            <p>模型与运行策略。改动立即生效，下一次运行就会用新配置。</p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={closeSettings}>
            ×
          </button>
        </header>

        <div className="modal-body">
          {settings.locked ? (
            <p className="settings-locked">
              这个实例的配置是<strong>只读</strong>的（公开演示模式）：可以查看当前状态，但不能修改模型或写入密钥。
              想自己配置，本机跑 <code>npm run dev</code>；容器则加 <code>PUBLIC_DEMO=0</code>
              或 <code>LOCK_SETTINGS=0</code> 后重启。
            </p>
          ) : null}
          <section className="settings-group">
            <h3>模型</h3>

            <div className="field-row">
              <div className="field">
                <label htmlFor="set-provider">接口协议</label>
                <select
                  id="set-provider"
                  value={draft.provider}
                  onChange={(event) => patch({ provider: event.target.value as ModelProvider })}
                >
                  {PROVIDERS.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="set-model">模型名</label>
                <input
                  id="set-model"
                  ref={firstFieldRef}
                  value={draft.model}
                  placeholder="例如 gpt-4o-mini / claude-sonnet-4"
                  onChange={(event) => patch({ model: event.target.value })}
                />
              </div>
            </div>
            <p className="field-hint">{providerHint}</p>

            <div className="field">
              <label htmlFor="set-base">API Base</label>
              <input
                id="set-base"
                value={draft.apiBase}
                placeholder={DEFAULT_BASE[draft.provider]}
                onChange={(event) => patch({ apiBase: event.target.value })}
              />
              <p className="field-hint">留空使用 {DEFAULT_BASE[draft.provider]}。自建网关填网关地址。</p>
            </div>

            <div className="field">
              <label htmlFor="set-key">API Key</label>
              <div className="field-inline">
                <input
                  id="set-key"
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  placeholder={
                    clearKey
                      ? "保存后会清除已存在的密钥"
                      : settings.model.hasApiKey
                        ? "已保存（只写不读，留空则不修改）"
                        : "还没有密钥"
                  }
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    setJustSaved(false);
                  }}
                />
                {settings.model.hasApiKey && !clearKey ? (
                  <button type="button" className="btn btn-small" onClick={() => setClearKey(true)}>
                    清除
                  </button>
                ) : null}
                {clearKey ? (
                  <button type="button" className="btn btn-small" onClick={() => setClearKey(false)}>
                    撤销
                  </button>
                ) : null}
              </div>
              <p className="field-hint">
                密钥只存在这台电脑的数据库里，不会回传到界面，也不会写进日志。
              </p>
            </div>

            <div className="field-row">
              <div className="field">
                <label htmlFor="set-price-in">输入价格 / 百万 token</label>
                <input
                  id="set-price-in"
                  inputMode="decimal"
                  value={draft.priceIn}
                  onChange={(event) => patch({ priceIn: event.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="set-price-out">输出价格 / 百万 token</label>
                <input
                  id="set-price-out"
                  inputMode="decimal"
                  value={draft.priceOut}
                  onChange={(event) => patch({ priceOut: event.target.value })}
                />
              </div>
            </div>
            <p className="field-hint">只用于按计划算预算。填 0 表示不计量，预算也就不会触发。</p>
          </section>

          <section className="settings-group">
            <h3>运行</h3>
            <div className="field-row">
              <div className="field">
                <label htmlFor="set-profile">权限档位</label>
                <select
                  id="set-profile"
                  value={draft.permissionProfile}
                  onChange={(event) =>
                    patch({ permissionProfile: event.target.value as PermissionProfile })
                  }
                >
                  {PROFILES.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="set-budget">单计划预算 / 美元</label>
                <input
                  id="set-budget"
                  inputMode="decimal"
                  value={draft.budgetUsd}
                  onChange={(event) => patch({ budgetUsd: event.target.value })}
                />
              </div>
            </div>
            <p className="field-hint">{profileHint}</p>

            <div className="field">
              <label htmlFor="set-confirm">需要确认的金额阈值 / 美元</label>
              <input
                id="set-confirm"
                inputMode="decimal"
                value={draft.confirmCostUsd}
                onChange={(event) => patch({ confirmCostUsd: event.target.value })}
              />
              <p className="field-hint">估算成本超过这个数，计划会先停下来等你点开始。</p>
            </div>

            <p className="settings-note">{settings.isolationNote}</p>
          </section>

          <section className="settings-status">
            <span
              className={
                settings.model.configured ? "dot dot-on" : "dot dot-off"
              }
              aria-hidden="true"
            />
            <span>
              {settings.model.configured
                ? `当前：${settings.model.provider} / ${settings.model.model}，密钥来自${
                    settings.model.apiKeySource === "saved" ? "本机设置" : "环境变量"
                  }`
                : "当前还没有可用的模型"}
            </span>
          </section>

          {test !== null ? (
            <p className={test.ok ? "test-result is-ok" : "test-result is-bad"}>
              {test.ok ? `连接正常 · ${test.latencyMs}ms` : test.message}
            </p>
          ) : null}
          {formError !== null ? <p className="field-error">{formError}</p> : null}
        </div>

        <footer className="modal-foot">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy || !settings.model.configured}
            title={dirty ? "测试的是已保存的配置，先保存再测" : undefined}
            onClick={() => {
              void testModelSettings();
            }}
          >
            测试连接
          </button>
          <span className="modal-foot-hint">
            {dirty ? "有未保存的改动" : justSaved ? "已保存" : ""}
          </span>
          <button type="button" className="btn" onClick={closeSettings}>
            关闭
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !dirty || settings.locked}
            title={settings.locked ? "公开演示模式下配置已锁定" : undefined}
            onClick={() => {
              void onSave();
            }}
          >
            {busy ? "保存中…" : "保存"}
          </button>
        </footer>
      </section>
    </div>
  );
}
