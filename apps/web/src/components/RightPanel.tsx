import { useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { useStore } from "../store.ts";
import { AuditTab } from "./AuditTab.tsx";
import { GrantsTab } from "./GrantsTab.tsx";
import { TodoTab } from "./TodoTab.tsx";

type TabId = "todo" | "audit" | "grants";

const TABS: readonly { readonly id: TabId; readonly label: string }[] = [
  { id: "todo", label: "待办" },
  { id: "audit", label: "记录" },
  { id: "grants", label: "权限" },
];

/** `#audit` opens the panel on a given tab — handy for docs and for screenshotting each one. */
function tabFromHash(): TabId {
  const raw = window.location.hash.replace(/^#/, "");
  return raw === "audit" || raw === "grants" || raw === "todo" ? raw : "todo";
}

export function RightPanel() {
  const [tab, setTab] = useState<TabId>(tabFromHash);
  const approvals = useStore((state) => state.approvals);
  const plans = useStore((state) => state.plans);

  const todoCount = useMemo(() => {
    let count = 0;
    for (const approval of Object.values(approvals)) {
      if (approval.status === "pending") count += 1;
    }
    for (const plan of Object.values(plans)) {
      for (const step of plan.steps) {
        if (step.state === "blocked") count += 1;
      }
    }
    return count;
  }, [approvals, plans]);

  const activeIndex = TABS.findIndex((entry) => entry.id === tab);
  // The ink bar is positioned by a CSS variable, so the slide is pure CSS and never restarts.
  const barStyle = { "--tab-index": Math.max(activeIndex, 0) } as CSSProperties;

  return (
    <aside className="right-panel">
      <div className="tab-bar" role="tablist" aria-label="右侧面板" style={barStyle}>
        <span className="tab-ink" aria-hidden="true" />
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            className={tab === entry.id ? "tab is-active" : "tab"}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
            {entry.id === "todo" && todoCount > 0 ? (
              <span className="tab-count">{todoCount}</span>
            ) : null}
          </button>
        ))}
      </div>

      <div className="right-body">
        {tab === "todo" ? <TodoTab /> : null}
        {tab === "audit" ? <AuditTab /> : null}
        {tab === "grants" ? <GrantsTab /> : null}
      </div>
    </aside>
  );
}
