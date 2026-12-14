import { CrewMark } from "./CrewMark.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Bot } from "@botcrew/protocol";
import {
  activityLabel,
  connectionLabel,
  conversationKindLabel,
  runStatusLabel,
} from "../format.ts";
import {
  abortRun,
  isRunTerminal,
  loadMessages,
  openSettings,
  toggleMobilePanel,
  openNewJob,
  toggleMobileSidebar,
  useStore,
} from "../store.ts";
import { Composer } from "./Composer.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { MessageItem } from "./MessageItem.tsx";
import { NotificationBell } from "./NotificationBell.tsx";

const STICK_THRESHOLD_PX = 120;
/** Distance from the top that asks for the previous page. */
const OLDER_THRESHOLD_PX = 120;
const MAX_FACES = 4;

export function ChatStream() {
  const messages = useStore((state) => state.messages);
  const conversations = useStore((state) => state.conversations);
  const activeConversationId = useStore((state) => state.activeConversationId);
  const messagesLoading = useStore((state) => state.messagesLoading);
  const messagesCursor = useStore((state) => state.messagesCursor);
  const messagesLoadingOlder = useStore((state) => state.messagesLoadingOlder);
  const runs = useStore((state) => state.runs);
  const connection = useStore((state) => state.connection);
  const bots = useStore((state) => state.bots);
  const info = useStore((state) => state.info);
  const boot = useStore((state) => state.boot);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);
  /**
   * Set when a page of older messages is requested, consumed when it lands: the list got taller
   * by `scrollHeight - anchor.scrollHeight`, so the reader's place is that distance further down.
   */
  const anchor = useRef<{ readonly scrollHeight: number; readonly scrollTop: number } | null>(null);

  const conversation =
    conversations.find((candidate) => candidate.id === activeConversationId) ?? null;

  const memberBots = useMemo<Bot[]>(() => {
    if (conversation === null) return [];
    // `members` is empty on conversations that predate membership; the protocol's rule for those
    // is "everyone in the crew", so a legacy group still gets its face pile (a direct one can
    // never be reconstructed, so it shows none rather than a wrong face).
    if (conversation.members.length === 0) {
      return conversation.kind === "group" ? bots.slice(0, MAX_FACES) : [];
    }
    const byId = new Map(bots.map((bot) => [bot.id, bot]));
    const found: Bot[] = [];
    for (const id of conversation.members) {
      const bot = byId.get(id);
      if (bot !== undefined) found.push(bot);
    }
    return found;
  }, [conversation, bots]);

  const [aborting, setAborting] = useState(false);

  const activeRun = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message === undefined || message.runId === null) continue;
      const view = runs[message.runId];
      if (view !== undefined && !isRunTerminal(view.status)) {
        return { runId: message.runId, view };
      }
    }
    return null;
  }, [messages, runs]);

  const pinToBottom = useCallback(() => {
    const element = scrollRef.current;
    if (element === null || !stickToBottom.current) return;
    // While an older page is in flight its restore owns `scrollTop`; two writers would fight and
    // the reader would end up back at the bottom of a list they had scrolled away from.
    if (anchor.current !== null) return;
    // A new plan needs review from the first step, before the Start button.
    const pending = innerRef.current?.querySelector<HTMLElement>('.msg:last-child [data-pending="true"]');
    if (pending && pending.offsetHeight > element.clientHeight - 48) {
      pending.scrollIntoView({ block: "start" });
      return;
    }
    element.scrollTop = element.scrollHeight;
  }, []);

  // A conversation switch should land at the newest message even if the reader had scrolled
  // up in the previous one.
  useEffect(() => {
    stickToBottom.current = true;
    anchor.current = null;
    pinToBottom();
  }, [activeConversationId, pinToBottom]);

  /**
   * Follow the stream only while the reader is already at the bottom — scrolling up to read a
   * plan must not be yanked away by the next delta.
   *
   * The observer is what makes this reliable: setting `scrollTop` from an effect can run before
   * the new content has been laid out, and a growing list (a plan card arriving, a long reply)
   * changes height without firing a scroll event. ResizeObserver catches both.
   *
   * It re-subscribes whenever the conversation changes, because the pane is keyed by conversation
   * and a stale observer would be watching a detached node — which fails silently.
   */
  useEffect(() => {
    const inner = innerRef.current;
    if (inner === null) return;
    const observer = new ResizeObserver(() => pinToBottom());
    observer.observe(inner);
    pinToBottom();
    return () => observer.disconnect();
  }, [activeConversationId, pinToBottom]);

  useEffect(() => {
    pinToBottom();
  }, [messages, pinToBottom]);

  /**
   * Put the reader back where they were once the older page has been prepended. The delta in
   * `scrollHeight` is exactly the height of the inserted block, so shifting `scrollTop` by it
   * keeps the same message under the same pixel — the browser would otherwise leave `scrollTop`
   * untouched and show content the reader had never seen.
   *
   * Runs on `messagesLoadingOlder` too, so a failed page (no height change) releases the anchor
   * instead of freezing auto-follow for the rest of the session.
   */
  useEffect(() => {
    const element = scrollRef.current;
    const saved = anchor.current;
    if (element === null || saved === null || messagesLoadingOlder) return;
    anchor.current = null;
    element.scrollTop = element.scrollHeight - saved.scrollHeight + saved.scrollTop;
  }, [messages, messagesLoadingOlder]);

  const requestOlder = useCallback(() => {
    if (activeConversationId === null) return;
    if (messagesLoadingOlder || messagesCursor === null) return;
    if (anchor.current !== null) return;
    const element = scrollRef.current;
    if (element === null) return;
    anchor.current = { scrollHeight: element.scrollHeight, scrollTop: element.scrollTop };
    void loadMessages(activeConversationId, "older");
  }, [activeConversationId, messagesCursor, messagesLoadingOlder]);

  function onScroll(): void {
    const element = scrollRef.current;
    if (element === null) return;
    stickToBottom.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < STICK_THRESHOLD_PX;
    if (element.scrollTop < OLDER_THRESHOLD_PX) requestOlder();
  }

  const welcome = !messages.length && !!activeConversationId && !messagesLoading && boot !== "failed";
  const panelOpen = useStore(state => state.mobilePanelOpen);
  return (
    <section className={welcome ? "chat-column welcome" : "chat-column"}>
      <header className="chat-head">
        <div className="chat-title-wrap">
          <button
            type="button"
            className="icon-btn mobile-nav-only"
            aria-label="打开会话列表"
            onClick={toggleMobileSidebar}
          >
            ☰
          </button>
          <h2 className="chat-title">{conversation?.title ?? "协作会话"}</h2>
          {/* To the right of the title, next to the kind chip — and for a direct chat too: one
              face is still the fastest way to see who you are talking to. */}
          {memberBots.length > 0 ? (
            <div className="chat-faces" aria-hidden="true">
              {memberBots.slice(0, MAX_FACES).map((bot) => (
                <BotAvatar key={bot.id} role={bot.role} name={bot.name} size="sm" plain />
              ))}
              {memberBots.length > MAX_FACES ? (
                <span className="chat-faces-more">+{memberBots.length - MAX_FACES}</span>
              ) : null}
            </div>
          ) : null}
          {conversation !== null ? (
            <span className="chat-kind">{conversationKindLabel(conversation.kind)}</span>
          ) : null}
        </div>
        <div className="chat-status">
          {activeRun !== null ? (
            <>
              <span className="activity-pill">
                <span className="pulse" aria-hidden="true" />
                {activityLabel(activeRun.view.activity) ?? runStatusLabel(activeRun.view.status)}
              </span>
              <button
                type="button"
                className="btn btn-small btn-ghost"
                disabled={aborting}
                onClick={() => {
                  setAborting(true);
                  void abortRun(activeRun.runId).finally(() => setAborting(false));
                }}
              >
                {aborting ? "停止中…" : "停止"}
              </button>
            </>
          ) : null}
          <span className={`badge badge-conn badge-conn-${connection}`}>
            {connectionLabel(connection)}
          </span>
          {messages.some(message => message.content.kind === "plan_card") && (
            <button className="btn btn-small btn-ghost jump-plan" title="定位最近的执行计划"
              onClick={() => {
                const cards = innerRef.current?.querySelectorAll<HTMLElement>("[data-plan-id]");
                const latest = cards?.item(cards.length - 1);
                if (!latest) return;
                stickToBottom.current = false;
                latest.scrollIntoView({ block: "start" });
                latest.focus({ preventScroll: true });
              }}>计划</button>
          )}
          <NotificationBell />
          <button
            type="button"
            className="btn btn-small btn-ghost mobile-panel-only"
            aria-expanded={panelOpen} aria-label={panelOpen ? "收起右侧面板" : "打开右侧面板"}
            onClick={toggleMobilePanel}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/></svg> 面板
          </button>
        </div>
      </header>

      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        {/* Keyed by conversation so a switch animates in as one block instead of shoving
            the previous list out row by row. */}
        <div className="chat-inner chat-pane" key={activeConversationId ?? "none"} ref={innerRef}>
          {messages.map((message) => (
            <MessageItem key={message.id} message={message} />
          ))}

          {messages.length === 0 ? (
            <div className="chat-empty">
              {boot === "failed" ? (
                <>
                  <p className="chat-empty-title">连不上服务端</p>
                  <p className="chat-empty-hint">
                    确认服务端已启动（默认 8787），然后重试。
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => window.location.reload()}
                  >
                    重新连接
                  </button>
                </>
              ) : (
                <>
                  {welcome && <CrewMark />}
                  <p className="chat-empty-title">
                    {activeConversationId === null
                      ? "还没有可用的会话"
                      : messagesLoading
                        ? "正在加载消息…"
                        : "今天想交给我什么？"}
                  </p>
                  {activeConversationId !== null && !messagesLoading ? (
                    info !== null && !info.model.configured ? (
                      <>
                        <p className="chat-empty-hint">
                          连接模型后，就可以把任务交给 BotCrew。
                        </p>
                        <button
                          type="button"
                          className="connect-model"
                          onClick={openSettings}
                        >
                          配置模型
                        </button>
                      </>
                    ) : (
                      <p className="chat-empty-hint">
                        描述你想要的结果，我会拆解步骤，安排团队执行。
                      </p>
                    )
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {/* Floating, not inserted into the list: an in-flow row would change `scrollHeight` while
          the restore anchor is being tracked, and the reader would land off by its height. */}
      {messagesLoadingOlder ? (
        <div className="chat-older" role="status">
          <span className="pulse" aria-hidden="true" />
          正在加载更早的消息…
        </div>
      ) : null}

      <Composer />
      {welcome && <nav className="launch" aria-label="快速开始">
        <button onClick={openNewJob}><svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 9h8m-8 5h5"/></svg>从模板新建任务</button>
        <a href="#today"><svg viewBox="0 0 24 24"><path d="M4 9a8 8 0 1 1 0 6M4 4v5h5m3-2v5l3 2"/></svg>每周跟进</a>
      </nav>}
    </section>
  );
}
