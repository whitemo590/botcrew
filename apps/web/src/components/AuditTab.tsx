import { useEffect, useMemo, useState } from "react";
import type { UIEvent } from "react";
import { formatTime, isInternalAuditKind } from "../format.ts";
import { loadAudit, useStore } from "../store.ts";

export function AuditTab() {
  const items = useStore((state) => state.audit);
  const loading = useStore((state) => state.auditLoading);
  const loaded = useStore((state) => state.auditLoaded);
  const cursor = useStore((state) => state.auditCursor);
  const connection = useStore((state) => state.connection);
  const [showInternal, setShowInternal] = useState(false);

  /**
   * The store keeps loaded pages across tab switches, so this is a first-load only.
   * It waits for the socket: mounting earlier (deep link `#audit`) used to fire the request
   * while offline, and a failed first load never retried because `loaded` never changed.
   */
  useEffect(() => {
    if (!loaded && connection === "online") void loadAudit(true);
  }, [loaded, connection]);

  const internalCount = useMemo(
    () => items.filter((item) => isInternalAuditKind(item.kind)).length,
    [items],
  );
  const visible = showInternal
    ? items
    : items.filter((item) => !isInternalAuditKind(item.kind));

  function onScroll(event: UIEvent<HTMLDivElement>): void {
    const element = event.currentTarget;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 140) {
      void loadAudit(false);
    }
  }

  return (
    <div className="tab-pane audit-pane">
      <div className="audit-toolbar">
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
          <p className="empty-hint">还没有审计记录。</p>
        ) : null}
        {visible.map((item) => (
          <article key={item.id} className="audit-row">
            <time className="audit-time" dateTime={new Date(item.ts).toISOString()}>
              {formatTime(item.ts)}
            </time>
            <span className={`badge badge-audit badge-audit-${item.kind.split(".")[0] ?? "other"}`}>
              {item.kind}
            </span>
            <span className="audit-summary">{item.summary}</span>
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
