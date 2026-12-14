import { CrewMark } from "./CrewMark.tsx";
import {useState} from "react";
import {adopt,generate,sources,type Brief,type Edition} from "../weekly.ts";
import "./today.css";

const sample="星河 · 已完成内测\n星河 · 支付联调受阻，等待测试账号";
const next=sample+"\n星河 · 上线延期至下周三\n星河 · 测试账号已收到";
const key="botcrew.weekly.v1";
type Shelf=Record<string,Brief>;
function Evidence({edition,open=false}:{edition:Edition;open?:boolean}){
 return <details open={open}><summary>原始记录 · {edition.facts.length} 条</summary>
 <ol>{edition.facts.map((x,i)=><li key={i}>{x}</li>)}</ol></details>
}
export function Today({projects=[],jobs=[],close,panel}:{panel?:React.ReactNode;projects?:{id:string;name:string;archived:boolean}[];jobs?:Parameters<typeof sources>[2];close?:()=>void}){
 const [local,showLocal]=useState(!panel);
 return <main className="bc-today">
 <header><strong><CrewMark />BotCrew　/　今天</strong>{close&&<button onClick={close}>返回工作台 ↗</button>}</header>
 <section>
 {panel && !local && <h1>今天的工作</h1>}
 {!local && panel}
 {panel && <button onClick={()=>showLocal(!local)}>{local?"← 返回今天":"本机试跑与历史草稿"}</button>}
 {local && <LocalReport projects={projects} jobs={jobs}/>}
 </section></main>
}

function LocalReport({projects,jobs}: {
 projects:{id:string;name:string;archived:boolean}[];
 jobs:Parameters<typeof sources>[2];
}) {
 const [id,choose]=useState("sample");
 const [raw,save]=useState(()=>{try{return localStorage.getItem(key)??"{}"}catch{return "{}"}});
 const [msg,say]=useState("");
 const [error,warn]=useState("");
 let shelf:Shelf;
 try{shelf=JSON.parse(raw)}catch{return <p>无法读取本机周报，已停止写入。</p>}
 const b=shelf[id]??{notes:id==="sample"?sample:"",history:[]};
 const last=b.history[0];
 const project=id.startsWith("p.")?id.slice(2):"";
 const facts=sources(b.notes,project,jobs);
 const draft=b.draft;
 const update=(value:Brief,message="")=>{
   const data=JSON.stringify({...shelf,[id]:value});
   try{
     if((localStorage.getItem(key)??"{}")!==raw){warn("其他窗口已更新，请复制未保存内容后刷新。");return}
     localStorage.setItem(key,data);warn("");
   }catch{warn("本机存储不可用，当前修改仅保留在此页，请复制保存。")}
   save(data);say(message);
 };
 return <>
 <h2>{draft?"有一份周报等你确认":last?"这周有什么变化？":"从本周的记录开始"}</h2>
 <p>本机试跑只在当前浏览器保存，按行比较变化，不会更新定时委托。</p>
 <select aria-label="选择项目" value={id} onChange={e=>{choose(e.target.value);say("")}}>
 <option value="sample">星河项目 · 两周示例</option><option value="personal">我的周报 · 手动记录</option>
 {projects.filter(p=>!p.archived).map(p=><option key={p.id} value={"p."+p.id}>{p.name}</option>)}</select>
 {error&&<p role="alert">{error}</p>}<p role="status">{msg}</p>
 <div className="bc-columns"><article>
 <h2>本期资料</h2>
 <p>每行一条，保留仍需跟进的记录。{project&&"附带当前已加载的本项目任务 "+jobs.filter(j=>j.projectId===project).length+" 条。"}</p>
 <textarea aria-label="本期资料" disabled={!!draft} value={b.notes} placeholder="粘贴项目记录…" onChange={e=>update({...b,notes:e.target.value})}/>
 {!draft&&<><button className="primary" disabled={!facts.length} onClick={()=>{
 const result=generate(facts,last);
 if(result)update({...b,draft:result});else say("与上次采用的资料一致，没有生成重复周报。")
 }}>整理周报 →</button>
 {id==="sample"&&last&&b.notes===sample&&<button onClick={()=>update({...b,notes:next})}>载入第二周</button>}</>}
 {draft&&<Evidence edition={draft} open/>}
 </article>
 <article><h2>{draft?"编辑草稿":last?"上次采用":"待生成"}　·　{b.history.length} 版已采用</h2>
 {draft?<><textarea className="output" aria-label="编辑草稿" value={draft.text} onChange={e=>update({...b,draft:{...draft,text:e.target.value}})}/>
 <button className="primary" disabled={!draft.text.trim()} onClick={()=>update(adopt(b),"已采用并保存，可继续补充下一期记录。")}>采用此版</button>
 <button onClick={()=>{if(confirm("放弃本次草稿和编辑？已采用版本会保留。"))update({notes:b.notes,history:b.history})}}>放弃草稿</button></>:last?<pre>{last.text}</pre>:<p>点击「整理周报」查看带编号的草稿。修改并采用后，可载入第二周示例。</p>}
 </article></div>
 {b.history.length>0&&<article><h2>采用历史</h2>{b.history.map((v,i)=><details key={v.created} open={!!draft&&i===0}><summary>第 {b.history.length-i} 版　·　{new Date(v.created).toLocaleString()}</summary><pre>{v.text}</pre><Evidence edition={v}/></details>)}</article>}
 </>;
}
