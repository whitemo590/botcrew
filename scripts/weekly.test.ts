import { checkAcceptance } from "../packages/orchestration/src/acceptance.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {adopt,generate,sources} from "../apps/web/src/weekly.ts";
test("exclude other projects and duplicate notes",()=>{
 const jobs=["a","b"].map(id=>({projectId:id,title:"发布",status:"done",id}));
 assert.deepEqual(sources("记录\n记录","a",jobs),["记录","发布 · 完成 #a"]);
 assert.deepEqual(sources("","",jobs),[]);
});
test("only adopted snapshots advance the comparison",()=>{
 const facts=["完成内测","支付受阻"];
 const draft=generate(facts)!;
 draft.text="人工修订";
 const first=adopt({notes:"",draft,history:[]});
 assert.equal(generate([...facts].reverse(),first.history[0]),null);
 assert.equal(generate([],first.history[0]),null);
 const second=generate(["完成内测","上线延期"],first.history[0])!;
 assert.match(second.text,/上线延期 \[2\]/);
 assert.match(second.text,/支付受阻 \[上期 2\]/);
 assert.doesNotMatch(second.text,/完成内测/);
 const final=adopt({...first,draft:second});
 assert.equal(final.history[1]?.text,"人工修订");
 assert.equal(first.history.length,1);
});

function review(value: string, text: string) {
  return checkAcceptance(
    [{ id: "acc_refs", target: "weekly", check: "task_refs", label: "任务引用", value }],
    () => "weekly.md",
    { exists: () => true, read: () => text, bytes: () => text.length },
  );
}

test("weekly requires changed tasks, rejects invented IDs and inconsistent status even alongside correct references", () => {
  const current = "【job_aaaaaaaaaaaaaaaaaaaaaaaa｜待确认】";
  const other = "【job_bbbbbbbbbbbbbbbbbbbbbbbb｜已完成】";
  const rules = "必引" + current + "\n可选" + other;
  assert.equal(review(rules, current).ok, true);
  assert.match(review(rules, other).unmet.join(), /请补充/);
  assert.match(review(rules, current + current.replace("待确认", "已完成")).unmet.join(), /请改为/);
  assert.match(review(rules, current + " job_unknown").unmet.join(), /快照外/);
  assert.equal(review("可选" + other, "无需跟进").ok, false);
});

test("weekly with no records must disclose insufficient data and cannot invent a task", () => {
  assert.equal(review("", "资料不足").ok, true);
  assert.equal(review("", "进展顺利").ok, false);
  assert.equal(review("", "资料不足 job_fake").ok, false);
});
