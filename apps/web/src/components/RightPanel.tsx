import { useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { closeMobileDrawers, useStore } from "../store.ts";
import { ArtifactsTab } from "./ArtifactsTab.tsx";
import { AuditTab } from "./AuditTab.tsx";
import { GrantsTab } from "./GrantsTab.tsx";
import { MemoryTab } from "./MemoryTab.tsx";
import { ProjectTab } from "./ProjectTab.tsx";
import { SchedulesTab } from "./SchedulesTab.tsx";
import { SkillsTab } from "./SkillsTab.tsx";
import { TodoTab } from "./TodoTab.tsx";

const PRIMARY = [
  { id: "todo", label: "待办" },
  { id: "artifacts", label: "成果" },
  { id: "project", label: "项目" },
  { id: "memory", label: "记忆" },
] as const;
const MORE = [
  { id: "schedules", label: "定时" },
  { id: "skills", label: "技能" },
  { id: "audit", label: "记录" },
  { id: "grants", label: "权限" },
] as const;
type TabId = (typeof PRIMARY | typeof MORE)[number]["id"];

function tabFromHash(): TabId {
  return [...PRIMARY, ...MORE].find(item => item.id === location.hash.slice(1))?.id ?? "todo";
}

export function RightPanel() {
  const [tab, setTab] = useState<TabId>(tabFromHash);
  const approvals = useStore((state) => state.approvals);
  const plans = useStore((state) => state.plans);
  const artifacts = useStore((state) => state.artifacts);

  const counts = useMemo(() => {
    let todo = 0;
    for (const approval of Object.values(approvals)) {
      if (approval.status === "pending") todo += 1;
    }
    for (const plan of Object.values(plans)) {
      for (const step of plan.steps) {
        if (step.state === "blocked") todo += 1;
      }
    }
    return { todo, artifacts: artifacts.length };
  }, [approvals, plans, artifacts]);

  const extra = MORE.find(item => item.id === tab);
  const activeIndex = extra ? PRIMARY.length : PRIMARY.findIndex(item => item.id === tab);
  // The ink bar is positioned by a CSS variable, so the slide is pure CSS and never restarts.
  const barStyle = {
    "--tab-index": Math.max(activeIndex, 0),
    "--tab-count": PRIMARY.length + 1,
  } as CSSProperties;

  const mobileOpen = useStore((state) => state.mobilePanelOpen);
  return (
    <aside className={`right-panel${mobileOpen ? " is-mobile-open" : ""}`}>
      <div className="mobile-panel-head">
        <span>面板</span>
        <button type="button" className="icon-btn" aria-label="关闭面板" onClick={closeMobileDrawers}>
          ×
        </button>
      </div>
      <div className="tab-bar" role="group" aria-label="右侧面板" style={barStyle}>
        <span className="tab-ink" aria-hidden="true" />
        {PRIMARY.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={tab === entry.id}
            className={tab === entry.id ? "tab is-active" : "tab"}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
            {entry.id === "todo" && counts.todo > 0 ? (
              <span className="tab-count">{counts.todo}</span>
            ) : null}
            {entry.id === "artifacts" && counts.artifacts > 0 ? (
              <span className="tab-count">{counts.artifacts}</span>
            ) : null}
          </button>
        ))}
        <select className={extra ? "tab is-active panel-more" : "tab panel-more"}
          aria-label="更多面板" value={extra?.id ?? ""}
          onChange={event => setTab(event.target.value as TabId)}>
          <option disabled value="">更多</option>
          {MORE.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </div>

      <div className="right-body">
        {tab === "todo" ? <TodoTab /> : null}
        {tab === "artifacts" ? <ArtifactsTab /> : null}
        {tab === "schedules" ? <SchedulesTab /> : null}
        {tab === "skills" ? <SkillsTab /> : null}
        {tab === "project" ? <ProjectTab /> : null}
        {tab === "memory" ? <MemoryTab /> : null}
        {tab === "audit" ? <AuditTab /> : null}
        {tab === "grants" ? <GrantsTab /> : null}
      </div>
    </aside>
  );
}
