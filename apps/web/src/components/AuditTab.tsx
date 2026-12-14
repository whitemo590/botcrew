import { useEffect, useMemo, useState } from "react";
import type { UIEvent } from "react";
import { formatTime, isInternalAuditKind } from "../format.ts";
import { loadAudit, useStore } from "../store.ts";

function downloadJson(items: unknown[]): void {
  const blob = new Blob([JSON.stringify(items, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `botcrew-audit-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function AuditTab() {
  const items = useStore((state) => state.audit);
  const loading = useStore((state) => state.auditLoading);
  const loaded = useStore((state) => state.auditLoaded);
  const cursor = useStore((state) => state.auditCursor);
  const connection = useStore((state) => state.connection);
  const [showInternal, setShowInternal] = useState(false);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  /**
   * The store keeps loaded pages across tab switches, so this is a first-load only.
   * It waits for the socket: mounting earlier (deep link `#audit`) used to fire the request
   * while offline, and a failed first load never retried because `loaded` never changed.
   */
  useEffect(() => {
    if (!loaded && connection === "online") void loadAudit(true);
  }, [loaded, connection]);

  const kinds = useMemo(
    () => [...new Set(items.map((item) => item.kind))].sort(),
    [items],
  );
  const internalCount = useMemo(
    () => items.filter((item) => isInternalAuditKind(item.kind)).length,
    [items],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter((item) => {
      if (!showInternal && isInternalAuditKind(item.kind)) return false;
      if (kind !== "" && item.kind !== kind) return false;
      if (needle === "") return true;
      const haystack = `${item.kind} ${item.summary} ${item.botId ?? ""} ${item.runId ?? ""}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [items, showInternal, kind, query]);

  function onScroll(event: UIEvent<HTMLDivElement>): void {
    const element = event.currentTarget;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 140) {
      void loadAudit(false);
    }
  }

  return (
    <div className="tab-pane audit-pane">
      <div className="audit-toolbar">
        <input
          className="input audit-search"
          value={query}
          placeholder="搜索摘要 / Bot / run"
          aria-label="搜索审计记录"
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          className="audit-kind"
          value={kind}
          aria-label="按类型过滤"
          onChange={(event) => setKind(event.target.value)}
        >
          <option value="">全部类型</option>
          {kinds.map((entry) => (
            <option key={entry} value={entry}>
              {entry}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-small"
          disabled={visible.length === 0}
          onClick={() => downloadJson(visible)}
        >
          导出
        </button>
      </div>

      <div className="audit-toolbar audit-toolbar-sub">
        <label className="switch">
          <input
            type="checkbox"
            checked={showInternal}
            onChange={(event) => setShowInternal(event.target.checked)}
          />
          <span>显示内部事件</span>
        </label>
        {!showInternal && internalCount > 0 ? (
          <span className="muted small">已隐藏 {internalCount} 条</span>
        ) : null}
      </div>

      <div className="audit-list" onScroll={onScroll}>
        {visible.length === 0 && !loading ? (
          <p className="empty-hint">没有匹配的审计记录。</p>
        ) : null}
        {visible.map((item) => (
          <article key={item.id} className="audit-row">
            <button
              type="button"
              className="audit-row-head"
              aria-expanded={expanded === item.id}
              onClick={() => setExpanded(expanded === item.id ? null : item.id)}
            >
              <time className="audit-time" dateTime={new Date(item.ts).toISOString()}>
                {formatTime(item.ts)}
              </time>
              <span className={`badge badge-audit badge-audit-${item.kind.split(".")[0] ?? "other"}`}>
                {item.kind}
              </span>
              <span className="audit-summary">{item.summary}</span>
            </button>
            {expanded === item.id ? (
              <div className="audit-detail">
                <p>
                  bot: {item.botId ?? "-"} · run: {item.runId ?? "-"}
                </p>
                {item.detail !== undefined ? (
                  <pre>{JSON.stringify(item.detail, null, 2)}</pre>
                ) : (
                  <p className="muted small">这条记录没有附加细节。</p>
                )}
              </div>
            ) : null}
          </article>
        ))}
        {loading ? <p className="muted small audit-loading">加载中…</p> : null}
        {!loading && cursor === null && loaded ? (
          <p className="muted small audit-end">没有更多记录了</p>
        ) : null}
      </div>
    </div>
  );
}
