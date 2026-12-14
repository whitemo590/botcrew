import { useEffect, useState } from "react";
import { loadSkills, readSkill, useStore } from "../store.ts";

function bytesLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * The model already has `skill_read` (and now `skill_list`); this tab is the human-facing index
 * of the same directory, so you can see what the crew can learn without guessing file names.
 */
export function SkillsTab() {
  const online = useStore(state => state.connection === "online");
  const skills = useStore((state) => state.skills);
  const texts = useStore((state) => state.skillTexts);
  const loading = useStore((state) => state.skillsLoading);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    if (online) void loadSkills();
  }, [online]);

  return (
    <div className="tab-pane skills-pane">
      <div className="schedule-list-head">
        <span className="artifacts-count">{skills.length} 个技能</span>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => {
            void loadSkills();
          }}
          disabled={loading}
        >
          {loading ? "刷新中…" : "刷新"}
        </button>
      </div>

      {skills.length === 0 && !loading ? (
        <p className="empty-hint">
          把 markdown 放进 <code>workspace/skills/&lt;name&gt;.md</code>，这里就会出现；模型也能用
          <code> skill_list </code>发现它。
        </p>
      ) : null}

      <ul className="skill-list">
        {skills.map((skill) => {
          const content = texts[skill.name];
          const open = expanded === skill.name;
          return (
            <li key={skill.name} className={`skill-item${open ? " is-open" : ""}`}>
              <button
                type="button"
                className="skill-row"
                onClick={() => {
                  if (open) {
                    setExpanded(null);
                    return;
                  }
                  setExpanded(skill.name);
                  void readSkill(skill.name);
                }}
              >
                <span className="skill-main">
                  <span className="skill-name">{skill.title}</span>
                  <span className="skill-meta">
                    {skill.name} · {bytesLabel(skill.bytes)}
                  </span>
                </span>
                <span className="skill-chevron">{open ? "−" : "+"}</span>
              </button>
              {open ? (
                <pre className="skill-content">
                  {content?.text ?? "正在读取…"}
                  {content?.truncated ? "\n\n… [truncated]" : ""}
                </pre>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
