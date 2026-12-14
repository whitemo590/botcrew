import { useEffect, useState } from "react";
import {
  createApiKey,
  loadApiKeys,
  revokeApiKey,
  useStore,
} from "../store.ts";

/**
 * Machine credentials. The secret is shown once; the list keeps only a short prefix. Each key can
 * have its own daily spend cap, enforced against usage attributed to jobs created with that key.
 */
export function ApiKeySettings({ locked }: { locked: boolean }) {
  const apiKeys = useStore((state) => state.apiKeys);
  const [name, setName] = useState("");
  const [budget, setBudget] = useState("0");
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void loadApiKeys();
  }, []);

  return (
    <section className="settings-group">
      <h3>API Keys</h3>
      <p className="field-hint">
        给脚本/CI 用；key 只能看到一个 key 自己创建的任务。每日预算 0 表示不单独限制。
      </p>

      <ul className="mcp-list">
        {apiKeys.map((key) => (
          <li key={key.id} className="mcp-item">
            <div className="mcp-row">
              <span className="mcp-main">
                <span className="mcp-name">
                  {key.name} · <code>{key.prefix}…</code>
                </span>
                <span className="mcp-meta">
                  每日 ${key.dailyBudgetUsd.toFixed(2)}
                  {key.lastUsedAt === null
                    ? " · 未使用"
                    : ` · 上次 ${new Date(key.lastUsedAt).toLocaleString("zh-CN")}`}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-small btn-danger"
                disabled={locked}
                onClick={() => {
                  void revokeApiKey(key.id);
                }}
              >
                撤销
              </button>
            </div>
          </li>
        ))}
        {apiKeys.length === 0 ? <li className="muted small">还没有 API key。</li> : null}
      </ul>

      <div className="mcp-add">
        <div className="field-row">
          <div className="field">
            <label htmlFor="api-key-name">名字</label>
            <input
              id="api-key-name"
              value={name}
              maxLength={40}
              placeholder="例如：ci"
              onChange={(event) => setName(event.target.value)}
              disabled={locked}
            />
          </div>
          <div className="field">
            <label htmlFor="api-key-budget">每日预算 / 美元（0 = 不限）</label>
            <input
              id="api-key-budget"
              inputMode="decimal"
              value={budget}
              onChange={(event) => setBudget(event.target.value)}
              disabled={locked}
            />
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={locked || name.trim() === ""}
          onClick={() => {
            const parsed = Number(budget);
            void createApiKey(
              name.trim(),
              Number.isFinite(parsed) && parsed >= 0 ? parsed : 0,
            ).then((created) => {
              if (created !== null) {
                setSecret(created.secret);
                setName("");
                setBudget("0");
              }
            });
          }}
        >
          创建 API key
        </button>
        {secret !== null ? (
          <div className="api-key-secret">
            <span className="field-hint">复制 key（只显示这一次）：</span>
            <code>{secret}</code>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => {
                void navigator.clipboard.writeText(secret).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2_000);
                });
              }}
            >
              {copied ? "已复制" : "复制"}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
