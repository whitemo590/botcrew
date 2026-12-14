import { jobStatusLabel } from "../format.ts";
import { useState, useEffect } from "react";
import {
  isWeeklyFollowUp, loadSettings, openSettings, openReceipt, createProject, createSchedule, deleteSchedule, dismissError, runScheduleNow,
  selectConversation, toggleSchedule, useStore,
} from "../store.ts";

const weekdays = ["周日","周一","周二","周三","周四","周五","周六"];
export function Delegations({ close }: { close: () => void }) {
  const projects = useStore(s => s.projects).filter(p => !p.archived);
  const active = useStore(s => s.activeProjectId);
  const schedules = useStore(s => s.schedules).filter(isWeeklyFollowUp);
  const jobs = useStore(s => s.jobs);
  const error = useStore(s => s.error);
  const online = useStore(s => s.connection === "online");
  const model = useStore(s => s.settings?.model);
  const approvals = Object.values(useStore(s => s.approvals)).filter(a => a.status === "pending");
  const blocked = jobs.filter(j => j.status === "blocked" || j.status === "failed").slice(0, 4);
  const ready = jobs.filter(j => j.templateId === "project-weekly" && !j.acceptedAt &&
    (j.status === "done" || j.status === "partial")).slice(0, 4);
  const inbox = new Set([...blocked, ...ready].map(job => job.id));
  useEffect(() => { if (online) void loadSettings(); }, [online]);
  const [chosen, choose] = useState("");
  const [name, rename] = useState("");
  const [focus, change] = useState("优先列出风险和需要我决定的事");
  const [weekday, day] = useState(5);
  const [time, clock] = useState("17:00");
  const [busy, wait] = useState(false);
  const project = projects.find(p => p.id === (chosen || active)) ?? projects[0];

  async function perform(action: () => Promise<unknown>) {
    dismissError();
    wait(true);
    try { await action(); } finally { wait(false); }
  }

  return <article className="bc-delegate">
    {(approvals.length + blocked.length + ready.length > 0) && <section className="bc-inbox">
      <h2>需要处理</h2>
      {approvals.map(a => <button key={a.id} onClick={() => {
        close(); if (a.conversationId) void selectConversation(a.conversationId);
      }}>待审批 · {a.question}</button>)}
      {blocked.map(j => <button key={j.id} onClick={() => {
        close(); void selectConversation(j.conversationId);
      }}>{jobStatusLabel(j.status)} · {j.title}</button>)}
      {ready.map(j => <button key={j.id} onClick={() => {
        close(); void openReceipt(j.id);
      }}>查看并采纳 · {j.title} · {new Date(j.createdAt).toLocaleDateString()}</button>)}
    </section>}
    <h2>每周跟进</h2>
    {!online ? <p>正在连接本机服务，仍可使用本机试跑。</p> :
      <p>{model?.configured ? "执行模型 · "+model.model : "自动整理需要配置模型"}
        <button onClick={() => {close(); openSettings();}}>模型设置</button>
      </p>}
    {error && <p role="alert">{error} <button onClick={dismissError}>关闭</button></p>}
    {schedules.map(s => {
      const job = jobs.find(j => j.id === s.lastJobId);
      const lastId = s.lastJobId;
      const archived = !projects.some(p => p.id === s.projectId);
      return <div className="bc-run" key={s.id}>
        <strong>{s.title}</strong>　{archived ? "项目不可用" : s.enabled ? "下次 "+new Date(s.nextRunAt).toLocaleString() : "已暂停"}
        <p>{s.topic}</p>
        {lastId && !inbox.has(lastId) && <button className="primary" onClick={() => {
          close();
          if (!job || job.status === "done" || job.status === "partial") void openReceipt(lastId);
          else void selectConversation(job.conversationId);
        }}>{job ? (job.acceptedAt ? "已采纳" : jobStatusLabel(job.status)) + " · " : ""}查看上次任务</button>}
        <button disabled={busy || archived || !online || !model?.configured} onClick={() => void perform(async () => {
          if (await runScheduleNow(s.id)) close();
        })}>立即执行一次</button>
        <button disabled={busy || archived} onClick={() => void perform(() => toggleSchedule(s.id,!s.enabled))}>
          {s.enabled ? "暂停" : "恢复"}
        </button>
        <button disabled={busy} onClick={() => {
          if (confirm("停止跟进并移除比较基准？已生成的任务会保留。")) void perform(() => deleteSchedule(s.id));
        }}>停止跟进</button>
      </div>;
    })}
    <details open={!schedules.length}>
      <summary>设置每周跟进</summary>
      {!project ? <>
        <input placeholder="输入项目名" aria-label="项目名" maxLength={40} value={name} onChange={e => rename(e.target.value)}/>
        <button disabled={busy || !name.trim()} onClick={() => void perform(() =>
          createProject({name:name.trim(),description:"",instructions:""}))}>创建项目</button>
      </> : <>
        <select aria-label="跟进项目" value={project.id} onChange={e => choose(e.target.value)}>
          {projects.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
        </select>
        <select aria-label="周几" value={weekday} onChange={e => day(Number(e.target.value))}>
          {weekdays.map((d,i) => <option key={d} value={i}>{d}</option>)}
        </select>
        <input type="time" aria-label="服务器时间" value={time} onChange={e => clock(e.target.value)}/>
        <input className="bc-focus" aria-label="关注重点" value={focus} maxLength={200} onChange={e => change(e.target.value)}/>
        <p>按服务器时间运行。将关注重点、项目上下文及近期最多 10 条任务状态交给配置的模型，可能产生费用。本机草稿不上传。请保持服务运行。</p>
        <button className="primary" disabled={busy || !online || !model?.configured || !focus.trim() || !time} onClick={() => void perform(() =>
          createSchedule({templateId:"project-weekly",projectId:project.id,title:project.name+" · 周报",
            topic:focus.trim(),frequency:"weekly",weekday,hour:Number(time.slice(0,2)),minute:Number(time.slice(3))})
        )}>启用每周跟进</button>
      </>}
    </details>
  </article>;
}
