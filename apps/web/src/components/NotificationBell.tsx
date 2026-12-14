import { useEffect, useRef, useState } from "react";
import {
  markAllNotificationsRead,
  markNotificationRead,
  selectConversation,
  useStore,
} from "../store.ts";

function timeLabel(ts: number): string {
  const minutes = Math.floor((Date.now() - ts) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

/** In-app inbox for terminal jobs and pending approvals. No push permission, no OS coupling. */
export function NotificationBell() {
  const notifications = useStore((state) => state.notifications);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (event.target instanceof Node && !wrap.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      setOpen(false);
      wrap.current?.querySelector("button")?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const unread = notifications.filter((notification) => notification.readAt === null).length;

  return (
    <div ref={wrap} className="notification-wrap">
      <button
        type="button"
        className="icon-btn notification-bell"
        aria-label={`通知（${unread} 条未读）`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7ZM10 20a2.4 2.4 0 0 0 4 0"/>
        </svg>
        {unread > 0 ? <span className="notification-count">{unread > 9 ? "9+" : unread}</span> : null}
      </button>
      {open ? (
        <div className="notification-pop" role="dialog" aria-label="通知">
          <header className="notification-head">
            <span>通知</span>
            {unread > 0 ? (
              <button type="button" className="link-button" onClick={() => void markAllNotificationsRead()}>
                全部已读
              </button>
            ) : null}
          </header>
          {notifications.length === 0 ? (
            <p className="muted small notification-empty">还没有通知。任务完成或需要审批时会出现在这里。</p>
          ) : null}
          <ul className="notification-list">
            {notifications.slice(0, 12).map((notification) => (
              <li
                key={notification.id}
                className={
                  notification.readAt === null ? "notification-item is-unread" : "notification-item"
                }
              >
                <button
                  type="button"
                  onClick={() => {
                    void markNotificationRead(notification.id);
                    if (notification.conversationId !== null) {
                      void selectConversation(notification.conversationId);
                    }
                    setOpen(false);
                  }}
                >
                  <span className="notification-title">{notification.title}</span>
                  <span className="notification-body">{notification.body}</span>
                  <span className="notification-time">{timeLabel(notification.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
