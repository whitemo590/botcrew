import { useEffect, useMemo, useState } from "react";
import type { MemoryItem } from "@botcrew/protocol";
import { memoryLayerLabel, memoryScopeLabel } from "../format.ts";
import {
  addMemory,
  editMemory,
  forgetMemory,
  loadMemories,
  resolveMemoryProposal,
  setActiveProject,
  useStore,
} from "../store.ts";

type Scope = "group" | "bot" | "project";

const EXPIRY_OPTIONS: readonly { readonly label: string; readonly days: number | null }[] = [
  { label: "永不过期", days: null },
  { label: "7 天后过期", days: 7 },
  { label: "30 天后过期", days: 30 },
];

function expiryAt(days: number | null): number | null {
  return days === null ? null : Date.now() + days * 24 * 60 * 60 * 1000;
}

function expiryLabel(item: MemoryItem): string {
  if (item.expiresAt === null) return "永不过期";
  return `${new Date(item.expiresAt).toLocaleDateString("zh-CN")} 过期`;
}

/**
 * Memory Center: the user-facing side of Memory 2.0. Memory is never a hidden prompt blob:
 * every item shows its scope, source, last use and expiry, and can be edited or forgotten here.
 */
export function MemoryTab() {
  const bots = useStore((state) => state.bots);
  const conversationId = useStore((state) => state.activeConversationId);
  const activeProjectId = useStore((state) => state.activeProjectId);
  const projects = useStore((state) => state.projects);
  const loadedMemories = useStore((state) => state.memories);
  const loading = useStore((state) => state.memoriesLoading);
  const proposalMap = useStore((state) => state.proposals);
  const proposals = useMemo(
    () => Object.values(proposalMap).filter((proposal) => proposal.status === "pending"),
    [proposalMap],
  );

  const [scope, setScope] = useState<Scope>("group");
  const [botId, setBotId] = useState("");
  const [text, setText] = useState("");
  const [layer, setLayer] = useState<"resident" | "reference">("resident");
  const [expiryDays, setExpiryDays] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editExpiry, setEditExpiry] = useState<number | null>(null);

  const ownerId = useMemo(() => {
    if (scope === "group") return conversationId ?? "";
    if (scope === "bot") return botId || bots[0]?.id || "";
    return activeProjectId ?? "";
  }, [scope, conversationId, botId, bots, activeProjectId]);

  const memories = loadedMemories.filter(item => item.scope === scope && item.ownerId === ownerId);

  useEffect(() => {
    if (scope !== "project" || activeProjectId !== null) return;
    const first = projects.find((project) => !project.archived);
    if (first !== undefined) setActiveProject(first.id);
  }, [scope, activeProjectId, projects]);

  useEffect(() => {
    if (ownerId === "") return;
    void loadMemories(scope, ownerId);
  }, [scope, ownerId]);

  async function submit(): Promise<void> {
    if (ownerId === "" || text.trim() === "") return;
    setBusy(true);
    try {
      const ok = await addMemory({
        scope,
        ownerId,
        text: text.trim(),
        layer,
        expiresAt: expiryAt(expiryDays),
      });
      if (ok) {
        setText("");
        setExpiryDays(null);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="memory-center">
      <div className="memory-scope-row">
        <select
          aria-label="记忆作用域"
          value={scope}
          onChange={(event) => setScope(event.target.value as Scope)}
        >
          <option value="group">本对话</option>
          <option value="bot">某个 Bot</option>
          <option value="project">当前项目</option>
        </select>
        {scope === "project" ? (
          <select
            aria-label="项目"
            value={activeProjectId ?? ""}
            onChange={(event) => {
              const next = event.target.value;
              if (next !== "") {
                setActiveProject(next);
              }
            }}
          >
            <option value="">选择项目</option>
            {projects
              .filter((project) => !project.archived)
              .map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
          </select>
        ) : null}
        {scope === "bot" ? (
          <select aria-label="Bot" value={botId || bots[0]?.id || ""} onChange={(event) => setBotId(event.target.value)}>
            {bots.map((bot) => (
              <option key={bot.id} value={bot.id}>
                {bot.name}
              </option>
            ))}
          </select>
        ) : null}
        <span className="muted small">{memories.length} 条</span>
      </div>

      <p className="field-hint">
        助手只会使用已确认且未过期的记忆。过期记录仍可在这里删除。
      </p>

      {proposals.length > 0 ? (
        <div className="memory-proposals">
          <span className="memory-section-label">待确认提议</span>
          {proposals.map((proposal) => (
            <div key={proposal.id} className="memory-proposal-row">
              <span>{proposal.text}</span>
              <button type="button" className="btn btn-small" onClick={() => void resolveMemoryProposal(proposal.id, "accept")}>
                接受
              </button>
              <button type="button" className="btn btn-small btn-danger" onClick={() => void resolveMemoryProposal(proposal.id, "reject")}>
                拒绝
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="memory-list">
        {loading ? <p className="muted small">正在读取记忆…</p> : null}
        {!loading && memories.length === 0 ? (
          <p className="muted small">这个作用域还没有记忆。任务里点「记住」或下面手动添加。</p>
        ) : null}
        {memories.map((memory) => {
          const expired = memory.expiresAt !== null && memory.expiresAt <= Date.now();
          return (
            <article key={memory.id} className={expired ? "memory-item is-expired" : "memory-item"}>
              {editingId === memory.id ? (
                <div className="memory-edit">
                  <textarea
                    className="bot-norms"
                    rows={3}
                    value={editText}
                    onChange={(event) => setEditText(event.target.value)}
                  />
                  <select
                    aria-label="过期时间"
                    value={editExpiry === null ? "never" : String(editExpiry)}
                    onChange={(event) => {
                      const value = event.target.value;
                      setEditExpiry(value === "never" ? null : Number(value));
                    }}
                  >
                    <option value="never">永不过期</option>
                    {editExpiry !== null ? (
                      <option value={String(editExpiry)}>
                        当前：{new Date(editExpiry).toLocaleDateString("zh-CN")}
                      </option>
                    ) : null}
                    <option value={String(Date.now() + 7 * 86_400_000)}>7 天后过期</option>
                    <option value={String(Date.now() + 30 * 86_400_000)}>30 天后过期</option>
                  </select>
                  <div className="card-actions">
                    <button
                      type="button"
                      className="btn btn-small btn-primary"
                      onClick={() => {
                        void editMemory(memory.id, {
                          text: editText.trim(),
                          expiresAt: editExpiry,
                        }).then((ok) => {
                          if (ok) setEditingId(null);
                        });
                      }}
                    >
                      保存
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setEditingId(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="memory-item-text">{memory.text}</p>
                  <div className="memory-meta">
                    <span className="badge badge-layer">{memoryLayerLabel(memory.layer)}</span>
                    <span className="badge badge-scope">{memoryScopeLabel(memory.scope)}</span>
                    <span className={`badge ${expired ? "badge-memory-rejected" : "badge-layer"}`}>
                      {expiryLabel(memory)}
                    </span>
                    <span className="muted small">来源：{memory.source === "manual" ? "手动添加" : memory.source === "user_confirmed" ? "用户确认" : memory.source}</span>
                    {memory.lastUsedAt !== null ? (
                      <span className="muted small">
                        上次使用：{new Date(memory.lastUsedAt).toLocaleDateString("zh-CN")}
                      </span>
                    ) : null}
                  </div>
                  <div className="card-actions">
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => {
                        setEditingId(memory.id);
                        setEditText(memory.text);
                        setEditExpiry(memory.expiresAt);
                      }}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      onClick={() => void forgetMemory(memory.id)}
                    >
                      删除
                    </button>
                  </div>
                </>
              )}
            </article>
          );
        })}
      </div>

      <div className="memory-add">
        <label className="field">
          <span>手动添加一条记忆</span>
          <textarea
            className="bot-norms"
            rows={2}
            value={text}
            placeholder="例如：以后所有对外文档都用中文，标题不超过 20 字。"
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className="memory-add-row">
          <select
            aria-label="记忆层级"
            value={layer}
            onChange={(event) => setLayer(event.target.value as "resident" | "reference")}
          >
            <option value="resident">常驻（每轮都带）</option>
            <option value="reference">参考（相关时才带）</option>
          </select>
          <select
            aria-label="过期时间"
            value={expiryDays === null ? "never" : String(expiryDays)}
            onChange={(event) => {
              const value = event.target.value;
              setExpiryDays(value === "never" ? null : Number(value));
            }}
          >
            {EXPIRY_OPTIONS.map((option) => (
              <option key={option.label} value={option.days === null ? "never" : String(option.days)}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || text.trim() === "" || ownerId === ""}
            onClick={() => void submit()}
          >
            {busy ? "保存中…" : "添加"}
          </button>
        </div>
      </div>
    </div>
  );
}
