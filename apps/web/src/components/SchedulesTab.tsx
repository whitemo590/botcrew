import { useState } from "react";
import { formatTime, relativeTime } from "../format.ts";
import {
  isWeeklyFollowUp, createSchedule,
  deleteSchedule,
  runScheduleNow,
  toggleSchedule,
  useStore,
} from "../store.ts";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function cadence(frequency: "daily" | "weekly", weekday: number | null, hour: number, minute: number): string {
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return frequency === "daily" ? `每天 ${time}` : `${WEEKDAYS[weekday ?? 1]} ${time}`;
}

/**
 * A small scheduler surface: create a recurring template job, pause it, run one now, or delete it.
 * The worker lives on the server; this tab only edits rows and triggers a manual run.
 */
export function SchedulesTab() {
  const allTemplates = useStore((state) => state.templates);
  const templates = allTemplates.filter(t => t.id !== "project-weekly");
  const schedules = useStore((state) => state.schedules).filter(s => !isWeeklyFollowUp(s));
  const loading = useStore((state) => state.schedulesLoading);
  const [templateId, setTemplateId] = useState("");
  const [topic, setTopic] = useState("");
  const [title, setTitle] = useState("");
  const [frequency, setFrequency] = useState<"daily" | "weekly">("weekly");
  const [weekday, setWeekday] = useState(1);
  const [hour, setHour] = useState(9);
  const [minute, setMinute] = useState(0);
  const [busy, setBusy] = useState(false);

  const selected = templates.find((template) => template.id === templateId) ?? templates[0] ?? null;
  const effectiveTemplateId = templateId === "" ? (selected?.id ?? "") : templateId;

  async function submit(): Promise<void> {
    if (selected === null || topic.trim() === "") return;
    setBusy(true);
    try {
      const ok = await createSchedule({
        templateId: effectiveTemplateId,
        title: title.trim() === "" ? `${selected.defaultTitle}：${topic.trim()}` : title.trim(),
        topic: topic.trim(),
        frequency,
        hour,
        minute,
        ...(frequency === "weekly" ? { weekday } : {}),
      });
      if (ok) {
        setTopic("");
        setTitle("");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tab-pane schedules-pane">
      <div className="schedule-form">
        <div className="schedule-form-head">
          <span className="artifacts-count">新建定时任务</span>
          <span className="muted small">创建即预授权，到点自动创建并开始执行</span>
        </div>
        <label className="field">
          <span>模板</span>
          <select
            value={effectiveTemplateId}
            onChange={(event) => setTemplateId(event.target.value)}
          >
            {templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{selected?.topicLabel ?? "主题"}</span>
          <input
            value={topic}
            maxLength={200}
            placeholder="例如：Node.js 内置 SQLite"
            onChange={(event) => setTopic(event.target.value)}
          />
        </label>
        <label className="field">
          <span>标题（可选）</span>
          <input
            value={title}
            maxLength={80}
            placeholder={selected?.defaultTitle ?? "留空则自动生成"}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <div className="schedule-when">
          <label className="field">
            <span>频率</span>
            <select
              value={frequency}
              onChange={(event) => setFrequency(event.target.value as "daily" | "weekly")}
            >
              <option value="daily">每天</option>
              <option value="weekly">每周</option>
            </select>
          </label>
          {frequency === "weekly" ? (
            <label className="field">
              <span>星期</span>
              <select value={weekday} onChange={(event) => setWeekday(Number(event.target.value))}>
                {WEEKDAYS.map((label, index) => (
                  <option key={label} value={index}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="field">
            <span>小时</span>
            <input
              type="number"
              min="0"
              max="23"
              value={hour}
              onChange={(event) => setHour(Number(event.target.value))}
            />
          </label>
          <label className="field">
            <span>分钟</span>
            <input
              type="number"
              min="0"
              max="59"
              value={minute}
              onChange={(event) => setMinute(Number(event.target.value))}
            />
          </label>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || selected === null || topic.trim() === ""}
          onClick={() => {
            void submit();
          }}
        >
          {busy ? "创建中…" : "创建定时任务"}
        </button>
      </div>

      <a className="field-hint" href="#today">到「今天」管理每周跟进 →</a>
      <div className="schedule-list-head">
        <span className="artifacts-count">{schedules.length} 个定时任务</span>
        {loading ? <span className="muted small">刷新中…</span> : null}
      </div>

      <div className="schedules-scroll">
        {schedules.length === 0 && !loading ? (
          <p className="empty-hint">还没有定时任务。上面选一个模板，设一个时间。</p>
        ) : null}
        <ul className="schedule-list">
          {schedules.map((schedule) => {
            const template = allTemplates.find((item) => item.id === schedule.templateId);
            return (
              <li key={schedule.id} className={`schedule-item${schedule.enabled ? "" : " is-paused"}`}>
                <div className="schedule-main">
                  <span className="schedule-title">{schedule.title}</span>
                  <span className="schedule-meta">
                    {template?.name ?? schedule.templateId} ·{" "}
                    {cadence(schedule.frequency, schedule.weekday, schedule.hour, schedule.minute)} ·{" "}
                    下次 {formatTime(schedule.nextRunAt)}
                    {schedule.lastRunAt !== null ? ` · 上次 ${relativeTime(schedule.lastRunAt)}` : ""}
                  </span>
                </div>
                <div className="schedule-actions">
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => {
                      void runScheduleNow(schedule.id);
                    }}
                  >
                    运行一次
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => {
                      void toggleSchedule(schedule.id, !schedule.enabled);
                    }}
                  >
                    {schedule.enabled ? "暂停" : "启用"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-small btn-danger"
                    onClick={() => {
                      if (window.confirm(`删除定时任务「${schedule.title}」？`)) {
                        void deleteSchedule(schedule.id);
                      }
                    }}
                  >
                    删除
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
