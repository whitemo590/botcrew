import { useState } from "react";
import {
  deleteTemplate,
  exportTemplate,
  importTemplate,
  useStore,
} from "../store.ts";

const EXAMPLE = `{
  "name": "我的周报",
  "description": "收集要点并写一份周报",
  "topicLabel": "主题",
  "defaultTitle": "我的周报",
  "budgetUsd": 0.1,
  "steps": [
    {
      "id": "collect",
      "title": "收集",
      "owner": { "role": "researcher" },
      "task": "收集 {{topic}} 的要点，写入 {{dir}}/notes.md",
      "dependsOn": [],
      "inputs": [],
      "deliverables": [{ "id": "notes", "path": "{{dir}}/notes.md", "kind": "md" }],
      "acceptance": [{ "id": "a1", "check": "min_words", "target": "notes", "value": 80 }],
      "maxFixRounds": 1
    }
  ]
}`;

/**
 * Import/export is the marketplace seam: a template is just validated JSON with
 * {{topic}} / {{dir}} placeholders, so share can happen over a gist or a file before a hosted
 * marketplace exists.
 */
export function TemplateSettings({ locked }: { locked: boolean }) {
  const templates = useStore((state) => state.templates);
  const custom = templates.filter((template) => template.source === "custom");
  const [json, setJson] = useState(EXAMPLE);
  const [busy, setBusy] = useState(false);

  return (
    <section className="settings-group">
      <h3>模板导入 / 导出</h3>
      <p className="field-hint">
        模板用 <code>{"{{topic}}"}</code> / <code>{"{{dir}}"}</code> 占位；导入时会先跑
        validatePlan，owner 角色必须存在。
      </p>

      <ul className="mcp-list">
        {custom.map((template) => (
          <li key={template.id} className="mcp-item">
            <div className="mcp-row">
              <span className="mcp-main">
                <span className="mcp-name">{template.name}</span>
                <span className="mcp-meta">
                  {template.id} · ${template.budgetUsd.toFixed(2)}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-small"
                onClick={() => void exportTemplate(template.id)}
              >
                导出
              </button>
              <button
                type="button"
                className="btn btn-small btn-danger"
                disabled={locked}
                onClick={() => void deleteTemplate(template.id)}
              >
                删除
              </button>
            </div>
          </li>
        ))}
        {custom.length === 0 ? (
          <li className="muted small">还没有自定义模板；下面是导入示例。</li>
        ) : null}
      </ul>

      <div className="mcp-add">
        <label className="field">
          <span>模板 JSON</span>
          <textarea
            className="bot-norms"
            value={json}
            rows={10}
            onChange={(event) => setJson(event.target.value)}
            disabled={locked}
          />
        </label>
        <button
          type="button"
          className="btn btn-primary"
          disabled={locked || busy}
          onClick={() => {
            setBusy(true);
            void importTemplate(json).finally(() => setBusy(false));
          }}
        >
          {busy ? "导入中…" : "导入模板"}
        </button>
      </div>
    </section>
  );
}
