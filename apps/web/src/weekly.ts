export interface Edition {
  facts: string[];
  text: string;
  created: number;
}
export interface Brief {
  notes: string;
  draft?: Edition;
  history: Edition[];
}
interface Task {projectId:string|null; title:string; id:string; status:string}
const labels:Record<string,string> = {blocked:"受阻",failed:"失败",done:"完成",running:"进行中",partial:"部分完成",awaiting_confirmation:"待确认",abandoned:"已停止"};
export function sources(notes:string, project:string, jobs:Task[]) {
  const lines=notes.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  for(const job of jobs) if(project && job.projectId===project)
    lines.push(job.title+" · "+(labels[job.status]??job.status)+" #"+job.id);
  return [...new Set(lines)];
}
export function generate(facts:string[], base?:Edition):Edition | null {
  const added=facts.filter(x=>!base?.facts.includes(x));
  const missing=base?.facts.filter(x=>!facts.includes(x))??[];
  if(!facts.length || (!added.length&&!missing.length)) return null;
  const risks=added.filter(x=>/受阻|延期|失败|风险|阻塞|待确认|推迟/.test(x));
  const items=(rows:string[])=>rows.map(x=>"- "+x+" ["+(facts.indexOf(x)+1)+"]").join("\n");
  const sections=[
    risks.length?"需关注\n"+items(risks):"",
    items(added.filter(x=>!risks.includes(x))) && (base?"新增记录":"本期记录")+"\n"+items(added.filter(x=>!risks.includes(x))),
    missing.length?"本期未见 · 请核实，不能据此判断已解决\n"+missing.map(x=>"- "+x+" [上期 "+((base?.facts.indexOf(x)??0)+1)+"]").join("\n"):""
  ];
  return {facts,text:sections.filter(Boolean).join("\n\n"),created:Date.now()};
}
export function adopt(brief:Brief):Brief {
  if(!brief.draft?.text.trim()) return brief;
  return {notes:brief.notes,history:[brief.draft,...brief.history]};
}
