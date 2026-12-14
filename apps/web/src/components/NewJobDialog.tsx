import { useDismiss } from "./useDismiss.ts";
import { useEffect, useMemo, useState } from "react";
import { closeNewJob, createJob, useStore } from "../store.ts";

/**
 * The product's front door: pick a delivery shape, type a topic, get a real plan card without
 * touching a model. The plan still needs confirmation and the steps still need a model to run.
 */
export function NewJobDialog() {
  const open = useStore((state) => state.newJobOpen);
  const allTemplates = useStore((state) => state.templates);
  const templates = useMemo(() => allTemplates.filter(t => t.id !== "project-weekly"), [allTemplates]);
  const projects = useStore((state) => state.projects);
  const activeProjectId = useStore((state) => state.activeProjectId);
  const busy = useStore((state) => state.newJobBusy);
  const error = useStore((state) => state.newJobError);
  const [templateId, setTemplateId] = useState("");
  const [topic, setTopic] = useState("");
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState("");

  useEffect(() => {
    if (!open) return;
    if (templates.length && !templates.some(item => item.id === templateId)) {
      setTemplateId(templates[0]!.id);
    }
  }, [open, templates, templateId]);

  // Seed once per opening. An empty selection is an explicit opt-out.
  useEffect(() => {
    if (open) setProjectId(activeProjectId ?? "");
  }, [open, activeProjectId]);

  const dismiss = useDismiss(open, busy, !!(topic.trim() || title.trim()), () => {
    setTopic("");
    setTitle("");
    closeNewJob();
  });
  if (!open) return null;

  const selected = templates.find((template) => template.id === templateId) ?? null;
  const canSubmit = selected !== null && topic.trim() !== "" && !busy;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div className="modal new-job" role="dialog" aria-modal="true" aria-label="新建任务">
        <header className="modal-head">
          <div>
            <h2>新建任务</h2>
            <p>选择模板并填写主题，先预览执行计划。</p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" disabled={busy} onClick={dismiss}>
            ×
          </button>
        </header>

        <div className="modal-body">
          <div className="template-grid" role="radiogroup" aria-label="交付模板">
            {templates.map((template) => (
              <button
                key={template.id}
                type="button"
                role="radio"
                aria-checked={template.id === templateId}
                className={`template-card${template.id === templateId ? " is-selected" : ""}`}
                onClick={() => setTemplateId(template.id)}
              >
                <span className="template-name">{template.name}</span>
                <span className="template-desc">{template.description}</span>
                <span className="template-meta">预算 ${template.budgetUsd.toFixed(2)}</span>
              </button>
            ))}
            {templates.length === 0 ? <p className="muted small">正在加载模板…</p> : null}
          </div>

          <label className="field">
            <span>项目（可选）</span>
            <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">不归属项目</option>
              {projects
                .filter((project) => !project.archived)
                .map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
            </select>
          </label>

          <label className="field">
            <span>{selected?.topicLabel ?? "主题"}</span>
            <input
              value={topic}
              maxLength={200}
              placeholder={templateId === "competitor-weekly" ? "例如：团队协作工具" :
                templateId === "release-notes" ? "例如：v2.1 搜索与导出改进" :
                templateId === "tech-brief" ? "例如：Node.js 内置 SQLite" : selected?.topicLabel}
              onChange={(event) => setTopic(event.target.value)}
              autoFocus
            />
          </label>

          <label className="field">
            <span>任务标题（可选）</span>
            <input
              value={title}
              maxLength={80}
              placeholder={selected?.defaultTitle ?? "留空则自动生成"}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>

          {error !== null ? <p className="field-error">{error}</p> : null}
          {busy ? <p className="muted small">正在生成计划…</p> : null}
        </div>

        <footer className="modal-foot">
          <span className="modal-foot-hint">
            确认计划后才会调用模型。
          </span>
          <div className="modal-foot-actions">
            <button type="button" className="btn" onClick={dismiss} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canSubmit}
              onClick={() => {
                if (selected === null) return;
                void createJob({
                  templateId: selected.id,
                  topic: topic.trim(),
                  title: title.trim() === "" ? undefined : title.trim(),
                  projectId: projectId === "" ? null : projectId,
                }).then((outcome) => {
                  if (outcome.ok) {
                    setTopic("");
                    setTitle("");
                  }
                });
              }}
            >
              {busy ? "生成中…" : "预览计划"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
