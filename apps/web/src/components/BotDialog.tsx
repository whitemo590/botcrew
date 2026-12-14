import { useDismiss } from "./useDismiss.ts";
import { useEffect, useState } from "react";
import type { Bot } from "@botcrew/protocol";
import { roleLabel } from "../format.ts";
import {
  closeBotEditor,
  saveBot,
  setBotArchived,
  useStore,
} from "../store.ts";

const ROLES: Bot["role"][] = [
  "coordinator",
  "researcher",
  "writer",
  "designer",
  "critic",
  "builder",
];

/**
 * A bot is three things the coordinator cares about: a role (what it may own), a persona
 * (norms), and an optional model name. Editing here changes the crew, not a hard-coded seed.
 */
export function BotDialog() {
  const open = useStore((state) => state.botDialogOpen);
  const editingBotId = useStore((state) => state.editingBotId);
  const bots = useStore((state) => state.bots);
  const busy = useStore((state) => state.botBusy);
  const error = useStore((state) => state.botError);
  const existing = bots.find((bot) => bot.id === editingBotId) ?? null;
  const [name, setName] = useState("");
  const [role, setRole] = useState<Bot["role"]>("writer");
  const [model, setModel] = useState("");
  const [norms, setNorms] = useState("");

  useEffect(() => {
    if (!open) return;
    setName(existing?.name ?? "");
    setRole(existing?.role ?? "writer");
    setModel(existing?.model ?? "");
    setNorms(existing?.norms ?? "");
  }, [open, existing]);

  const dirty = name !== (existing?.name ?? "") || role !== (existing?.role ?? "writer") ||
    model !== (existing?.model ?? "") || norms !== (existing?.norms ?? "");
  const dismiss = useDismiss(open, busy, dirty, closeBotEditor);
  if (!open) return null;
  const creating = existing === null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div className="modal bot-dialog" role="dialog" aria-modal="true" aria-label="Bot 设置">
        <header className="modal-head">
          <div>
            <h2>{existing === null ? "新建 Bot" : `编辑 ${existing.name}`}</h2>
            <p>角色决定可承担的任务，角色说明用于指导它如何工作。</p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" disabled={busy} onClick={dismiss}>
            ×
          </button>
        </header>

        <div className="modal-body">
          <label className="field">
            <span>名字</span>
            <input
              value={name}
              maxLength={40}
              placeholder="例如：Researcher"
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </label>
          <label className="field">
            <span>角色</span>
            <select
              value={role}
              onChange={(event) => setRole(event.target.value as Bot["role"])}
            >
              {ROLES.map((entry) => (
                <option key={entry} value={entry}>
                  {roleLabel(entry)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>模型（可选，留空继承全局）</span>
            <input
              value={model}
              maxLength={120}
              placeholder="例如：deepseek-chat"
              onChange={(event) => setModel(event.target.value)}
            />
          </label>
          <label className="field">
            <span>角色说明</span>
            <textarea
              className="bot-norms"
              value={norms}
              maxLength={2000}
              rows={6}
              onChange={(event) => setNorms(event.target.value)}
            />
          </label>
          {error !== null ? <p className="field-error">{error}</p> : null}
        </div>

        <footer className="modal-foot">
          <span className="modal-foot-hint">
            {creating ? "创建后可在「我的团队」中查看。" : "归档保留历史，不删计划。"}
          </span>
          <div className="modal-foot-actions">
            {!creating && existing !== null ? (
              <button
                type="button"
                className={existing.archived ? "btn" : "btn btn-danger"}
                disabled={busy}
                onClick={() => {
                  void setBotArchived(existing.id, !existing.archived);
                }}
              >
                {existing.archived ? "恢复" : "归档"}
              </button>
            ) : null}
            <button type="button" className="btn" onClick={dismiss} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || name.trim() === ""}
              onClick={() => {
                void saveBot({
                  ...(existing === null ? {} : { botId: existing.id }),
                  name: name.trim(),
                  role,
                  model,
                  norms,
                });
              }}
            >
              {busy ? "保存中…" : creating ? "创建" : "保存"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
