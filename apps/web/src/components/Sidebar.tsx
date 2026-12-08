import { useEffect, useState } from "react";
import { connectionLabel, relativeTime, roleLabel } from "../format.ts";
import {
  openNewChat,
  openSettings,
  selectConversation,
  useStore,
} from "../store.ts";
import { BotAvatar } from "./BotAvatar.tsx";

/** How often the list re-reads the clock so "刚刚" does not age into a lie. */
const CLOCK_TICK_MS = 30_000;

export function Sidebar() {
  const info = useStore((state) => state.info);
  const bots = useStore((state) => state.bots);
  const conversations = useStore((state) => state.conversations);
  const activeConversationId = useStore((state) => state.activeConversationId);
  const connection = useStore((state) => state.connection);
  const previews = useStore((state) => state.previews);
  const messages = useStore((state) => state.messages);
  const messagesLoading = useStore((state) => state.messagesLoading);

  // Nothing in the store changes while a user reads, so relative times need their own tick.
  const [, setClockTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setClockTick((tick) => tick + 1);
    }, CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const configured = info?.model.configured === true;

  return (
    <aside className="sidebar">
      <header className="brand">
        <h1>BotCrew</h1>
        <p>多 Bot 协作演示</p>
      </header>

      <section className="sidebar-section">
        <div className="sidebar-section-head">
          <h2>会话</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="新建会话"
            title="新建会话"
            onClick={openNewChat}
          >
            +
          </button>
        </div>
        <ul className="conversation-list">
          {conversations.map((conversation) => {
            const active = conversation.id === activeConversationId;
            const preview = previews[conversation.id];
            // Only the open conversation is actually known: filling in the others would mean a
            // request per row, so those rows say "打开查看" instead of inventing a message.
            const line =
              preview !== undefined
                ? preview.text
                : active
                  ? messagesLoading
                    ? "正在加载…"
                    : messages.length === 0
                      ? "还没有消息"
                      : "打开查看"
                  : "打开查看";
            return (
              <li key={conversation.id}>
                <button
                  type="button"
                  className={active ? "conversation-item is-active" : "conversation-item"}
                  aria-current={active}
                  onClick={() => {
                    void selectConversation(conversation.id);
                  }}
                >
                  <span className="conversation-main">
                    <span className="conversation-row">
                      <span className="conversation-title">{conversation.title}</span>
                      {preview !== undefined ? (
                        <time
                          className="conversation-time"
                          dateTime={new Date(preview.ts).toISOString()}
                        >
                          {relativeTime(preview.ts)}
                        </time>
                      ) : null}
                    </span>
                    <span className="conversation-preview">{line}</span>
                  </span>
                  <span className="conversation-kind">
                    {conversation.kind === "group" ? "群聊" : "单聊"}
                  </span>
                </button>
              </li>
            );
          })}
          {conversations.length === 0 ? <li className="empty-hint">还没有会话</li> : null}
        </ul>
      </section>

      <section className="sidebar-section">
        <h2>Bot</h2>
        <ul className="bot-list">
          {bots.map((bot) => (
            <li key={bot.id} className="bot-row">
              <BotAvatar role={bot.role} name={bot.name} size="md" />
              <span className="bot-main">
                <span className="bot-name">{bot.name}</span>
                <span className="bot-model">{bot.model.length > 0 ? bot.model : "默认模型"}</span>
              </span>
              <span className={`badge badge-role badge-role-${bot.role}`}>
                {roleLabel(bot.role)}
              </span>
            </li>
          ))}
          {bots.length === 0 ? <li className="empty-hint">正在加载 Bot…</li> : null}
        </ul>
      </section>

      <footer className="sidebar-footer">
        <span className={`conn-dot conn-dot-${connection}`} aria-hidden="true" />
        <span>{connectionLabel(connection)}</span>
        <button
          type="button"
          className={configured ? "settings-trigger" : "settings-trigger is-unset"}
          onClick={openSettings}
          title={configured ? "设置" : "还没有配置模型，点这里开始"}
        >
          <span className="settings-trigger-text">
            {configured && info !== null ? `${info.model.provider}/${info.model.name}` : "配置模型"}
          </span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3.1" />
            <path d="M19.4 13.6a7.6 7.6 0 0 0 0-3.2l1.7-1.3-1.9-3.3-2 .8a7.6 7.6 0 0 0-2.8-1.6L14.1 2h-4.2l-.3 2.2a7.6 7.6 0 0 0-2.8 1.6l-2-.8L2.9 8.3l1.7 1.3a7.6 7.6 0 0 0 0 3.2l-1.7 1.3 1.9 3.3 2-.8a7.6 7.6 0 0 0 2.8 1.6l.3 2.2h4.2l.3-2.2a7.6 7.6 0 0 0 2.8-1.6l2 .8 1.9-3.3-1.7-1.3z" />
          </svg>
        </button>
      </footer>
    </aside>
  );
}
