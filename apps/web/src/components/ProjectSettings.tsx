import { useEffect, useState } from "react";
import {
  createProject,
  editProject,
  setActiveProject,
  useStore,
} from "../store.ts";

/**
 * Projects are the persistent context layer above jobs. Creating one here also creates its
 * `workspace/projects/<id>/kb` folder, so project knowledge is just a file drop away.
 */
export function ProjectSettings({ locked }: { locked: boolean }) {
  const projects = useStore((state) => state.projects);
  const activeProjectId = useStore((state) => state.activeProjectId);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [editInstructions, setEditInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  const active = projects.find((project) => project.id === activeProjectId) ?? null;

  useEffect(() => {
    setEditInstructions(active?.instructions ?? "");
  }, [active?.id, active?.instructions]);

  return (
    <section className="settings-group">
      <h3>项目 / 空间</h3>
      <p className="field-hint">
        项目会把指令、知识库（workspace/projects/&lt;id&gt;/kb）和任务放在一起；新任务会自动继承项目指令与项目记忆。
      </p>

      <div className="project-settings-list">
        {projects.length === 0 ? <p className="muted small">还没有项目。</p> : null}
        {projects.map((project) => (
          <button
            key={project.id}
            type="button"
            className={project.id === activeProjectId ? "project-row is-active" : "project-row"}
            onClick={() => setActiveProject(project.id)}
          >
            <span className="project-row-main">
              <span className="project-row-name">{project.name}</span>
              <span className="muted small">
                {project.archived ? "已归档 · " : ""}
                {project.instructions.slice(0, 40) || "暂无项目指令"}
              </span>
            </span>
          </button>
        ))}
      </div>

      {active !== null ? (
        <div className="project-editor">
          <label className="field">
            <span>项目指令（每个任务都会带上）</span>
            <textarea
              className="bot-norms"
              rows={4}
              value={editInstructions}
              onChange={(event) => setEditInstructions(event.target.value)}
              disabled={locked}
            />
          </label>
          <div className="card-actions">
            <button
              type="button"
              className="btn btn-primary btn-small"
              disabled={locked}
              onClick={() => {
                void editProject(active.id, {
                  instructions: editInstructions,
                });
              }}
            >
              保存项目指令
            </button>
            <button
              type="button"
              className="btn btn-small"
              disabled={locked}
              onClick={() => void editProject(active.id, { archived: !active.archived })}
            >
              {active.archived ? "恢复项目" : "归档项目"}
            </button>
          </div>
        </div>
      ) : null}

      <div className="project-create">
        <span className="memory-section-label">新建项目</span>
        <label className="field">
          <span>名称</span>
          <input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} disabled={locked} />
        </label>
        <label className="field">
          <span>说明（可选）</span>
          <input
            value={description}
            maxLength={200}
            onChange={(event) => setDescription(event.target.value)}
            disabled={locked}
          />
        </label>
        <label className="field">
          <span>项目指令（可选）</span>
          <textarea
            className="bot-norms"
            rows={3}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            disabled={locked}
          />
        </label>
        <button
          type="button"
          className="btn btn-primary"
          disabled={locked || busy || name.trim() === ""}
          onClick={() => {
            setBusy(true);
            void createProject({
              name: name.trim(),
              description: description.trim(),
              instructions: instructions.trim(),
            }).then((ok) => {
              setBusy(false);
              if (ok) {
                setName("");
                setDescription("");
                setInstructions("");
              }
            });
          }}
        >
          {busy ? "创建中…" : "创建项目"}
        </button>
      </div>
    </section>
  );
}
