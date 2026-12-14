import { useEffect, useState } from "react";
import { editProject, showSettingsPage, selectConversation, setActiveProject, useStore } from "../store.ts";

/**
 * A read/write home for one project: instructions, jobs and the KB drop path. Job execution
 * still happens in the chat/plan view; this is the project's index, not a second executor.
 */
export function ProjectTab() {
  const projects = useStore((state) => state.projects);
  const activeProjectId = useStore((state) => state.activeProjectId);
  const jobs = useStore((state) => state.jobs);
  const [draft, setDraft] = useState("");
  const active = projects.find((project) => project.id === activeProjectId) ?? null;

  useEffect(() => {
    setDraft(active?.instructions ?? "");
  }, [active?.id, active?.instructions]);

  if (active === null) {
    return (
      <div className="project-page">
        <p className="field-hint">选择一个项目查看它的指令、任务和知识库。</p>
        <div className="project-settings-list">
          {projects.map((project) => (
            <button
              key={project.id}
              type="button"
              className="project-row"
              onClick={() => setActiveProject(project.id)}
            >
              <span className="project-row-main">
                <span className="project-row-name">{project.name}</span>
                <span className="muted small">{project.description || "暂无说明"}</span>
              </span>
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-small" onClick={() => showSettingsPage("项目")}>
          新建 / 管理项目
        </button>
      </div>
    );
  }

  const projectJobs = jobs.filter((job) => job.projectId === active.id);

  return (
    <div className="project-page">
      <header className="project-page-head">
        <div>
          <h3>{active.name}</h3>
          <p className="muted small">{active.description || "暂无说明"}</p>
        </div>
        <span className="badge badge-scope">{projectJobs.length} 个任务</span>
      </header>

      <label className="field">
        <span>项目指令（每个任务都会带上）</span>
        <textarea
          className="bot-norms"
          rows={4}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      <div className="card-actions">
        <button
          type="button"
          className="btn btn-primary btn-small"
          onClick={() => {
            void editProject(active.id, { instructions: draft });
          }}
        >
          保存指令
        </button>
        <button type="button" className="btn btn-small" onClick={() => showSettingsPage("项目")}>
          项目设置
        </button>
      </div>

      <p className="field-hint">
        项目知识库：<code>workspace/projects/{active.id}/kb/</code>，放进去的 `.md` 会参与检索。
      </p>

      <ul className="project-job-list">
        {projectJobs.slice(0, 20).map((job) => (
          <li key={job.id}>
            <button type="button" className="link-button" onClick={() => void selectConversation(job.conversationId)}>
              {job.title}
            </button>
            <span className="muted small">{job.status}</span>
          </li>
        ))}
        {projectJobs.length === 0 ? <li className="muted small">这个项目还没有任务。</li> : null}
      </ul>
    </div>
  );
}
