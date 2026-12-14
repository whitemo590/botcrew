import { useEffect, useState } from "react";
import { formatTime, grantCategoryLabel, scopeLabel } from "../format.ts";
import { loadGrants, revokeGrant, useStore } from "../store.ts";

export function GrantsTab() {
  const bots = useStore((state) => state.bots);
  const info = useStore((state) => state.info);
  const grantsByBot = useStore((state) => state.grants);
  const loading = useStore((state) => state.grantsLoading);
  const versions = useStore((state) => state.grantsVersion);

  const [botId, setBotId] = useState("");
  const [busyGrantId, setBusyGrantId] = useState<string | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);

  useEffect(() => {
    if (botId !== "" || bots.length === 0) return;
    const first = bots[0];
    if (first !== undefined) setBotId(first.id);
  }, [bots, botId]);

  // `grants.changed` carries only a botId, so it bumps a version instead of carrying data;
  // this effect turns that signal into a scoped re-fetch for the selected bot.
  const version = botId === "" ? 0 : (versions[botId] ?? 0);

  useEffect(() => {
    if (botId !== "") void loadGrants(botId, showRevoked);
  }, [botId, version, showRevoked]);

  const grants = botId === "" ? undefined : grantsByBot[botId];
  const visible = grants?.filter((grant) => showRevoked || grant.revokedAt === null) ?? [];

  async function revoke(grantId: string): Promise<void> {
    setBusyGrantId(grantId);
    try {
      await revokeGrant(botId, grantId);
    } finally {
      setBusyGrantId(null);
    }
  }

  return (
    <div className="tab-pane grants-pane">
      <div className="grants-toolbar">
        <label htmlFor="grants-bot">Bot</label>
        <select
          id="grants-bot"
          value={botId}
          onChange={(event) => setBotId(event.target.value)}
          disabled={bots.length === 0}
        >
          {bots.length === 0 ? <option value="">暂无 Bot</option> : null}
          {bots.map((bot) => (
            <option key={bot.id} value={bot.id}>
              {bot.name}
            </option>
          ))}
        </select>
        <label className="switch grants-switch">
          <input
            type="checkbox"
            checked={showRevoked}
            onChange={(event) => setShowRevoked(event.target.checked)}
          />
          <span>含已撤销</span>
        </label>
      </div>

      <div className="grants-scroll">
        {grants === undefined ? <p className="empty-hint">正在加载授权…</p> : null}
        {grants !== undefined && visible.length === 0 && !loading ? (
          <p className="empty-hint">这个 Bot 还没有授权记录。</p>
        ) : null}
        <ul className="grant-list">
          {visible.map((grant) => (
            <li key={grant.id} className="grant-item">
              <div className="grant-head">
                <span className={`badge badge-grant badge-grant-${grant.category}`}>
                  {grantCategoryLabel(grant.category)}
                </span>
                <span className="grant-scope">{scopeLabel(grant.scope)}</span>
              </div>
              <div className="grant-meta">
                <span>{grant.conversationId === null ? "对该 Bot 生效" : "仅本会话"}</span>
                <span>{formatTime(grant.createdAt)}</span>
                {grant.revokedAt === null ? (
                  <button
                    type="button"
                    className="btn btn-small btn-danger"
                    disabled={busyGrantId === grant.id}
                    onClick={() => {
                      void revoke(grant.id);
                    }}
                  >
                    撤销
                  </button>
                ) : (
                  <span className="badge badge-revoked">已撤销</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>

      <footer className="grants-note">
        <span className="grants-note-icon" aria-hidden="true">
          ⚠
        </span>
        <span>{info?.isolationNote ?? "正在获取环境隔离说明…"}</span>
      </footer>
    </div>
  );
}
