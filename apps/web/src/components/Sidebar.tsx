import { CrewMark } from "./CrewMark.tsx";
import { useEffect, useState } from "react";
import { connectionLabel, jobStatusLabel, relativeTime, roleLabel } from "../format.ts";
import {
  openBotEditor,
  openNewChat,
  openNewJob,
  openReceipt,
  openSettings,
  showSettingsPage,
  selectConversation,
  setActiveProject,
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
  const jobs = useStore((state) => state.jobs);
  const projects = useStore((state) => state.projects);
  const activeProjectId = useStore((state) => state.activeProjectId);
  const mobileOpen = useStore((state) => state.mobileSidebarOpen);

  // Nothing in the store changes while a user reads, so relative times need their own tick.
  const [showTeam, setShowTeam] = useState(false);
  const [, setClockTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setClockTick((tick) => tick + 1);
    }, CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const configured = info?.model.configured === true;
  const jobConversationIds = new Set(jobs.map((job) => job.conversationId));
  const visibleConversations = conversations.filter(
    (conversation) => !jobConversationIds.has(conversation.id),
  );
  const filteredJobs =
    activeProjectId === null
      ? jobs
      : jobs.filter((job) => job.projectId === activeProjectId);
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;

  return (
    <aside className={`sidebar${mobileOpen ? " is-mobile-open" : ""}`}>
      <header className="brand">
        <h1><CrewMark />BotCrew</h1>
        <button className="start-chat" aria-label="新建会话" onClick={openNewChat}><span aria-hidden="true">＋</span> 新对话</button>
        <a href="#today"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 2v6m10-6v6M3 11h18m-14 5h4"/></svg>今天与每周跟进</a>
      </header>

      <section className="sidebar-section">
        <div className="sidebar-section-head">
          <h2>任务</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="新建任务"
            title="新建任务"
            onClick={openNewJob}
          >
            +
          </button>
        </div>
        <div className="project-filter">
          <select
            aria-label="按项目筛选"
            value={activeProjectId ?? ""}
            onChange={(event) => setActiveProject(event.target.value === "" ? null : event.target.value)}
          >
            <option value="">全部项目</option>
            {projects
              .filter((project) => !project.archived)
              .map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
          </select>
          <button
            type="button"
            className="link-button"
            onClick={() => showSettingsPage("项目")}
          >
            管理
          </button>
        </div>
        {activeProject !== null ? (
          <p className="project-hint">
            {activeProject.instructions === "" ? "这个项目还没有指令。" : activeProject.instructions.slice(0, 80)}
          </p>
        ) : null}
        <ul className="job-list">
          {filteredJobs.map((job) => (
            <li key={job.id} className="job-item">
              <button
                type="button"
                className={
                  job.conversationId === activeConversationId ? "job-row is-active" : "job-row"
                }
                onClick={() => {
                  void selectConversation(job.conversationId);
                }}
              >
                <span className="job-title">{job.title}</span>
                <span className="job-meta">
                  <span className={`job-status job-status-${job.status}`}>
                    {job.acceptedAt ? "已采纳" : jobStatusLabel(job.status)}
                  </span>
                  <span className="job-time">{relativeTime(job.createdAt)}</span>
                </span>
              </button>
              <button
                type="button"
                className="job-receipt"
                title="查看交付凭证"
                aria-label={`查看 ${job.title} 的交付凭证`}
                onClick={() => {
                  void openReceipt(job.id);
                }}
              >
                凭证
              </button>
            </li>
          ))}
          {filteredJobs.length === 0 ? (
            <li className="empty-hint">{activeProject ? "这个项目还没有任务。" : "还没有任务。点 + 选择模板。"}</li>
          ) : null}
        </ul>
      </section>

      <section className="sidebar-section">
        <div className="sidebar-section-head">
          <h2>最近对话</h2>
        </div>
        <ul className="conversation-list">
          {visibleConversations.map((conversation) => {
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
          {visibleConversations.length === 0 ? <li className="empty-hint">还没有普通对话</li> : null}
        </ul>
      </section>

      <section className="sidebar-section">
        <div className="sidebar-section-head">
          <button className="team-toggle" aria-expanded={showTeam} aria-controls="crew-list" onClick={() => setShowTeam(!showTeam)}>
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m7 5 5 5-5 5"/></svg>
            我的团队 · {bots.length}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="新建 Bot"
            title="新建 Bot"
            onClick={() => openBotEditor(null)}
          >
            +
          </button>
        </div>
        <ul id="crew-list" className="bot-list" hidden={!showTeam}>
          {bots.map((bot) => (
            <li key={bot.id} className={`bot-row${bot.archived ? " is-archived" : ""}`}>
              <button
                type="button"
                className="bot-row-button"
                title="编辑这个 Bot"
                onClick={() => openBotEditor(bot.id)}
              >
                <BotAvatar role={bot.role} name={bot.name} size="md" />
                <span className="bot-main">
                  <span className="bot-name">{bot.name}</span>
                  <span className="bot-model">{bot.model.length > 0 ? bot.model : "默认模型"}</span>
                </span>
                <span className={`badge badge-role badge-role-${bot.role}`}>
                  {roleLabel(bot.role)}
                </span>
                {bot.archived ? <span className="badge badge-revoked">已归档</span> : null}
              </button>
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
