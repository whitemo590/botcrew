import { useDismiss } from "./useDismiss.ts";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { roleLabel } from "../format.ts";
import { closeNewChat, createConversation, useStore } from "../store.ts";
import type { NewConversationInput } from "../store.ts";
import { BotAvatar } from "./BotAvatar.tsx";

/**
 * New conversation dialog.
 *
 * Same interaction contract as `SettingsDialog`: Esc closes, a mousedown on the backdrop closes,
 * a mousedown inside does not — and a failed create is reported in the form, not as a toast, so
 * the draft is never lost on an error.
 */

type Mode = "group" | "direct";

const MODES: readonly { readonly id: Mode; readonly label: string }[] = [
  { id: "group", label: "群聊" },
  { id: "direct", label: "单聊" },
];

const DEFAULT_GROUP_TITLE = "新群聊";

export function NewChatDialog() {
  const open = useStore((state) => state.newChatOpen);
  const bots = useStore((state) => state.bots);

  const [mode, setMode] = useState<Mode>("group");
  const [title, setTitle] = useState(DEFAULT_GROUP_TITLE);
  const [members, setMembers] = useState<readonly string[]>([]);
  const [directBotId, setDirectBotId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement | null>(null);

  // Re-seed on every open, so a cancelled draft never comes back half-filled.
  useEffect(() => {
    if (!open) return;
    setMode("group");
    setTitle(DEFAULT_GROUP_TITLE);
    // Default is everyone: a group is the common case, and removing people is a shorter edit
    // than adding them one box at a time.
    setMembers(bots.map((bot) => bot.id));
    setDirectBotId(null);
    setError(null);
    setBusy(false);
    const timer = setTimeout(() => titleRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [open, bots]);

  const dirty = title !== DEFAULT_GROUP_TITLE || directBotId !== null || members.length !== bots.length;
  const dismiss = useDismiss(open, busy, dirty, closeNewChat);
  if (!open) return null;

  const canCreate = !busy && (mode === "group"
    ? title.trim().length > 0 && members.length > 0
    : directBotId !== null);

  function toggleMember(botId: string): void {
    setMembers((current) =>
      current.includes(botId)
        ? current.filter((member) => member !== botId)
        : [...current, botId],
    );
    setError(null);
  }

  async function submit(): Promise<void> {
    setError(null);
    let input: NewConversationInput;
    if (mode === "group") {
      const trimmed = title.trim();
      if (trimmed === "") {
        setError("群聊标题不能为空");
        return;
      }
      if (members.length === 0) {
        setError("群聊至少要有 1 个成员");
        return;
      }
      input = { kind: "group", title: trimmed, members };
    } else {
      if (directBotId === null) {
        setError("选择要单聊的 Bot");
        return;
      }
      input = { kind: "direct", members: [directBotId] };
    }

    setBusy(true);
    const outcome = await createConversation(input);
    if (!outcome.ok) {
      setError(outcome.message);
      setBusy(false);
    }
    // On success the store closes the dialog and switches to the new conversation.
  }

  const activeIndex = MODES.findIndex((entry) => entry.id === mode);
  const barStyle = { "--seg-index": Math.max(activeIndex, 0) } as CSSProperties;

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={dismiss}>
      <section
        className="modal newchat"
        role="dialog"
        aria-modal="true"
        aria-labelledby="newchat-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <h2 id="newchat-title">新建会话</h2>
            <p>
              {mode === "group"
                ? "开一个群，成员看到的是同一段对话。"
                : "和单个 Bot 一对一聊，别的 Bot 不会插话。"}
            </p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" disabled={busy} onClick={dismiss}>
            ×
          </button>
        </header>

        <div className="modal-body">
          <div
            className="seg-bar"
            role="tablist"
            aria-label="会话类型"
            style={barStyle}
          >
            <span className="seg-ink" aria-hidden="true" />
            {MODES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={mode === entry.id}
                className={mode === entry.id ? "seg is-active" : "seg"}
                onClick={() => {
                  setMode(entry.id);
                  setError(null);
                }}
              >
                {entry.label}
              </button>
            ))}
          </div>

          {mode === "group" ? (
            <>
              <div className="field">
                <label htmlFor="newchat-name">群聊标题</label>
                <input
                  id="newchat-name"
                  ref={titleRef}
                  value={title}
                  maxLength={80}
                  placeholder={DEFAULT_GROUP_TITLE}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    setError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                      void submit();
                    }
                  }}
                />
              </div>

              <div className="field">
                <span className="field-label">
                  成员（已选 {members.length}/{bots.length}）
                </span>
                {bots.length === 0 ? (
                  <p className="field-hint">还没有可用的 Bot，等 Bot 列表加载完再试。</p>
                ) : (
                  <div className="member-list">
                    {bots.map((bot) => {
                      const checked = members.includes(bot.id);
                      return (
                        <label
                          key={bot.id}
                          className={checked ? "member-row is-on" : "member-row"}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleMember(bot.id)}
                          />
                          <BotAvatar role={bot.role} name={bot.name} size="sm" />
                          <span className="member-name">{bot.name}</span>
                          <span className="member-role">{roleLabel(bot.role)}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="field">
              <span className="field-label">和谁聊</span>
              {bots.length === 0 ? (
                <p className="field-hint">还没有可用的 Bot，等 Bot 列表加载完再试。</p>
              ) : (
                <div className="member-list" role="radiogroup" aria-label="选择 Bot">
                  {bots.map((bot) => {
                    const chosen = directBotId === bot.id;
                    return (
                      <label
                        key={bot.id}
                        className={chosen ? "member-row is-on" : "member-row"}
                      >
                        <input
                          type="radio"
                          name="newchat-direct"
                          checked={chosen}
                          onChange={() => {
                            setDirectBotId(bot.id);
                            setError(null);
                          }}
                        />
                        <BotAvatar role={bot.role} name={bot.name} size="sm" />
                        <span className="member-name">{bot.name}</span>
                        <span className="member-role">{roleLabel(bot.role)}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {error !== null ? <p className="field-error">{error}</p> : null}
        </div>

        <footer className="modal-foot">
          <span className="modal-foot-hint">
            {mode === "group"
              ? members.length === 0
                ? "还没有选成员"
                : `${String(members.length)} 个 Bot 会进这个群`
              : directBotId === null
                ? "还没选 Bot"
                : "1 对 1 会话"}
          </span>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={dismiss}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canCreate}
            onClick={() => {
              void submit();
            }}
          >
            {busy ? "创建中…" : "创建"}
          </button>
        </footer>
      </section>
    </div>
  );
}
