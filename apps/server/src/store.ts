import type {
  Artifact,
  ApiKey,
  AuditItem,
  AuditKind,
  Approval,
  Bot,
  Conversation,
  Grant,
  GrantCategory,
  GrantScope,
  Job,
  MemoryItem,
  MemoryScope,
  Message,
  MessageContent,
  McpServer,
  Notification,
  Plan,
  Project,
  Run,
  RunStatus,
  Schedule,
  Template,
  UsageEvent,
} from "@botcrew/protocol";
import { newId } from "@botcrew/protocol";
import type { OutboxEvent, Store as OrchestrationStore, Tx } from "@botcrew/orchestration";
import type { Db } from "./db.ts";

/**
 * All persistence lives here. Two rules hold throughout:
 *  - every JSON column goes through JSON.stringify/parse at this boundary, never in callers
 *  - a state change and its outbox event are written in one transaction (see `transaction`)
 */

type Row = Record<string, unknown>;

const num = (v: unknown): number => Number(v ?? 0);
const str = (v: unknown): string => String(v ?? "");
const maybeNum = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const maybeStr = (v: unknown): string | null =>
  v === null || v === undefined ? null : String(v);

function json<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string" || v === "") return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

/** A member list is user data: anything that is not a string id list reads as "no members". */
function jsonIds(v: unknown): string[] {
  const parsed = json<unknown>(v, []);
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
}

export interface CustomTemplate extends Template {
  readonly steps: unknown[];
  readonly createdAt: number;
}

export interface Store extends OrchestrationStore {
  bots(): Bot[];
  /** Non-archived bots, for new work and role resolution. */
  activeBots(): Bot[];
  botById(id: string): Bot | null;
  botByRole(role: string): Bot | null;
  insertBot(bot: Bot): void;
  updateBot(bot: Bot): void;
  setBotArchived(id: string, archived: boolean): Bot | null;

  conversations(): Conversation[];
  conversationById(id: string): Conversation | null;
  insertConversation(c: Conversation): void;
  updateConversation(c: Conversation): void;

  insertMessage(m: Message): void;
  messages(conversationId: string, limit: number, before?: string): Message[];
  messageById(id: string): Message | null;

  createRun(run: Run & { dispatchKey: string | null }): void;
  runById(id: string): Run | null;
  runByDispatchKey(key: string): Run | null;
  finishRun(id: string, status: RunStatus, errorCode: string | null): void;
  /** Startup: any run still marked running belongs to a process that is gone. */
  interruptRunningRuns(now: number): number;

  insertApproval(a: Approval): void;
  approvalById(id: string): Approval | null;
  approvals(status: "pending" | "all"): Approval[];
  decideApproval(id: string, status: "allowed" | "denied" | "expired", decision: string | null): void;
  expireStaleApprovals(now: number): Approval[];

  insertGrant(g: Grant): void;
  grants(botId: string, includeRevoked: boolean): Grant[];
  revokeGrant(id: string): boolean;
  activeGrants(botId: string, conversationId: string): Grant[];

  appendAudit(item: AuditItem): void;
  auditPage(limit: number, before?: string, botId?: string, kind?: string): AuditItem[];
  auditForConversation(conversationId: string, limit: number): AuditItem[];

  jobs(limit?: number, offset?: number, apiKeyId?: string | null, projectId?: string | null): Job[];
  countJobs(apiKeyId?: string | null, projectId?: string | null): number;
  jobByPlanId(planId: string): Job | null;
  jobById(id: string): Job | null;
  insertJob(job: Job): void;
  setJobPlan(id: string, planId: string, updatedAt: number): void;
  acceptJob(id: string): Job | null;

  projects(includeArchived?: boolean): Project[];
  projectById(id: string): Project | null;
  insertProject(project: Project): void;
  updateProject(
    id: string,
    patch: { name?: string; description?: string; instructions?: string; archived?: boolean },
    now: number,
  ): Project | null;

  notifications(limit?: number, unreadOnly?: boolean): Notification[];
  insertNotification(notification: Notification, dedupeKey: string): Notification | null;
  markNotificationRead(id: string, now: number): Notification | null;
  markAllNotificationsRead(now: number): number;

  apiKeys(): ApiKey[];
  apiKeyById(id: string): ApiKey | null;
  apiKeyByHash(hash: string): ApiKey | null;
  insertApiKey(key: ApiKey, secretHash: string): void;
  revokeApiKey(id: string): ApiKey | null;
  touchApiKey(id: string, at: number): void;

  customTemplates(): CustomTemplate[];
  customTemplateById(id: string): CustomTemplate | null;
  insertCustomTemplate(template: CustomTemplate): void;
  deleteCustomTemplate(id: string): boolean;

  latestPlan(conversationId: string): Plan | null;
  planById(id: string): Plan | null;
  savePlan(plan: Plan): void;

  insertArtifact(artifact: Artifact): boolean;
  artifacts(conversationId: string, planId?: string): Artifact[];
  artifactById(id: string): Artifact | null;
  saveArtifactVersion(id: string, content: string, sha256: string, createdAt: number): void;
  artifactVersion(id: string): { content: string; sha256: string } | null;
  acceptArtifact(id: string): Artifact | null;

  insertUsage(event: UsageEvent): void;
  usageForPlan(planId: string): UsageEvent[];
  usageSince(since: number, apiKeyId?: string | null): {
    usd: number;
    inputTokens: number;
    outputTokens: number;
    calls: number;
  };
  usageEvents(since: number, until: number, apiKeyId?: string | null): UsageEvent[];

  schedules(): Schedule[];
  scheduleById(id: string): Schedule | null;
  insertSchedule(schedule: Schedule): void;
  setScheduleEnabled(id: string, enabled: boolean): Schedule | null;
  deleteSchedule(id: string): boolean;
  dueSchedules(now: number, limit: number): Schedule[];
  markScheduleRun(id: string, lastRunAt: number, lastJobId: string, nextRunAt: number): void;

  acceptedWeeklyFacts(scheduleId: string, projectId: string): string | null;
  saveWeeklyFacts(jobId: string, scheduleId: string, facts: string): void;
  deferSchedule(id: string, nextRunAt: number): void;

  appendEvent(input: {
    planId: string;
    cycleId: string;
    kind: string;
    fact: Record<string, unknown>;
  }): number;
  eventLog(limit: number): OutboxEvent[];

  memoryItems(scope: MemoryScope, ownerId: string): MemoryItem[];
  memoryById(id: string): MemoryItem | null;
  insertMemory(item: MemoryItem): void;
  updateMemory(
    id: string,
    patch: { text?: string; layer?: MemoryItem["layer"]; expiresAt?: number | null },
    now: number,
  ): MemoryItem | null;
  deleteMemory(id: string): boolean;
  touchMemory(ids: string[], now: number): void;

  insertProposal(p: {
    id: string;
    scope: MemoryScope;
    ownerId: string;
    text: string;
    layer: "resident" | "reference";
    reason: string;
  }): void;
  proposalById(id: string): {
    id: string;
    scope: MemoryScope;
    ownerId: string;
    text: string;
    layer: "resident" | "reference";
    status: string;
  } | null;
  resolveProposal(id: string, status: "accepted" | "rejected"): void;

  mcpServers(): McpServer[];
  insertMcp(server: McpServer): void;
  removeMcp(id: string): boolean;

  sitesSeen(conversationId: string): string[];
  addSiteSeen(conversationId: string, host: string): void;
}

export function createStore(db: Db): Store {
  const q = {
    insertBot: db.raw.prepare(
      "INSERT INTO bots(id,name,role,model,norms,archived,created_at) VALUES(?,?,?,?,?,?,?)",
    ),
    updateBot: db.raw.prepare(
      "UPDATE bots SET name = ?, role = ?, model = ?, norms = ? WHERE id = ?",
    ),
    archiveBot: db.raw.prepare("UPDATE bots SET archived = ? WHERE id = ?"),
    bots: db.raw.prepare("SELECT * FROM bots ORDER BY created_at"),
    activeBots: db.raw.prepare("SELECT * FROM bots WHERE archived = 0 ORDER BY created_at"),
    botById: db.raw.prepare("SELECT * FROM bots WHERE id = ?"),
    botByRole: db.raw.prepare("SELECT * FROM bots WHERE role = ? AND archived = 0 LIMIT 1"),

    insertConv: db.raw.prepare(
      "INSERT INTO conversations(id,kind,title,members_json,created_at) VALUES(?,?,?,?,?)",
    ),
    updateConv: db.raw.prepare(
      "UPDATE conversations SET title = ?, members_json = ? WHERE id = ?",
    ),
    convs: db.raw.prepare("SELECT * FROM conversations ORDER BY created_at"),
    convById: db.raw.prepare("SELECT * FROM conversations WHERE id = ?"),

    insertMsg: db.raw.prepare(
      "INSERT INTO messages(id,conversation_id,run_id,role,author_id,content_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ),
    msgs: db.raw.prepare(
      "SELECT * FROM messages WHERE conversation_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?",
    ),
    msgsAll: db.raw.prepare(
      "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?",
    ),
    msgById: db.raw.prepare("SELECT * FROM messages WHERE id = ?"),

    insertRun: db.raw.prepare(
      "INSERT INTO runs(id,conversation_id,bot_id,kind,plan_id,step_id,dispatch_key,status,error_code,started_at,finished_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ),
    runById: db.raw.prepare("SELECT * FROM runs WHERE id = ?"),
    runByKey: db.raw.prepare("SELECT * FROM runs WHERE dispatch_key = ?"),
    finishRun: db.raw.prepare("UPDATE runs SET status = ?, error_code = ?, finished_at = ? WHERE id = ?"),
    interruptRunningRuns: db.raw.prepare(
      "UPDATE runs SET status = 'failed', error_code = 'interrupted', finished_at = ? WHERE status = 'running'",
    ),

    insertApproval: db.raw.prepare(
      "INSERT INTO approvals(id,run_id,bot_id,conversation_id,category,question,tool,args_summary,reason_code,steps_json,facts_hash,scope_json,status,decision,created_at,expires_at,decided_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ),
    approvalById: db.raw.prepare("SELECT * FROM approvals WHERE id = ?"),
    approvalsPending: db.raw.prepare(
      "SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at DESC",
    ),
    approvalsAll: db.raw.prepare("SELECT * FROM approvals ORDER BY created_at DESC LIMIT 100"),
    decideApproval: db.raw.prepare(
      "UPDATE approvals SET status = ?, decision = ?, decided_at = ? WHERE id = ?",
    ),
    pendingBefore: db.raw.prepare(
      "SELECT * FROM approvals WHERE status = 'pending' AND expires_at <= ?",
    ),

    insertGrant: db.raw.prepare(
      "INSERT INTO grants(id,bot_id,conversation_id,category,scope_json,created_at,revoked_at) VALUES(?,?,?,?,?,?,?)",
    ),
    grants: db.raw.prepare("SELECT * FROM grants WHERE bot_id = ? ORDER BY created_at DESC"),
    grantsActive: db.raw.prepare(
      "SELECT * FROM grants WHERE bot_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
    ),
    revokeGrant: db.raw.prepare("UPDATE grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"),

    insertAudit: db.raw.prepare(
      "INSERT INTO audit_log(id,ts,kind,origin,bot_id,run_id,conversation_id,summary,detail_json) VALUES(?,?,?,?,?,?,?,?,?)",
    ),
    auditAll: db.raw.prepare("SELECT * FROM audit_log WHERE ts < ? ORDER BY ts DESC LIMIT ?"),
    auditByBot: db.raw.prepare(
      "SELECT * FROM audit_log WHERE bot_id = ? AND ts < ? ORDER BY ts DESC LIMIT ?",
    ),
    auditByKind: db.raw.prepare(
      "SELECT * FROM audit_log WHERE kind = ? AND ts < ? ORDER BY ts DESC LIMIT ?",
    ),
    auditByConversation: db.raw.prepare(
      "SELECT * FROM audit_log WHERE conversation_id = ? ORDER BY ts DESC LIMIT ?",
    ),

    insertJob: db.raw.prepare(
      "INSERT INTO jobs(id,conversation_id,plan_id,api_key_id,project_id,title,template_id,created_at,updated_at,accepted_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    ),
    jobs: db.raw.prepare(
      "SELECT * FROM jobs WHERE (? IS NULL OR project_id = ?) AND (? IS NULL OR api_key_id = ?) ORDER BY created_at DESC LIMIT ? OFFSET ?",
    ),
    countJobs: db.raw.prepare(
      "SELECT COUNT(*) AS n FROM jobs WHERE (? IS NULL OR project_id = ?) AND (? IS NULL OR api_key_id = ?)",
    ),
    projects: db.raw.prepare("SELECT * FROM projects ORDER BY archived, updated_at DESC"),
    projectById: db.raw.prepare("SELECT * FROM projects WHERE id = ?"),
    insertProject: db.raw.prepare(
      "INSERT INTO projects(id,name,description,instructions,archived,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
    ),
    updateProject: db.raw.prepare(
      "UPDATE projects SET name = COALESCE(?, name), description = COALESCE(?, description), instructions = COALESCE(?, instructions), archived = COALESCE(?, archived), updated_at = ? WHERE id = ?",
    ),
    notifications: db.raw.prepare(
      "SELECT * FROM notifications WHERE (? = 0 OR read_at IS NULL) ORDER BY created_at DESC LIMIT ?",
    ),
    insertNotification: db.raw.prepare(
      "INSERT OR IGNORE INTO notifications(id,dedupe_key,kind,title,body,conversation_id,job_id,approval_id,created_at,read_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    ),
    notificationByDedupe: db.raw.prepare("SELECT * FROM notifications WHERE dedupe_key = ?"),
    notificationById: db.raw.prepare("SELECT * FROM notifications WHERE id = ?"),
    markNotificationRead: db.raw.prepare("UPDATE notifications SET read_at = ? WHERE id = ?"),
    markAllNotificationsRead: db.raw.prepare(
      "UPDATE notifications SET read_at = ? WHERE read_at IS NULL",
    ),
    jobByPlan: db.raw.prepare("SELECT * FROM jobs WHERE plan_id = ? LIMIT 1"),
    jobById: db.raw.prepare("SELECT * FROM jobs WHERE id = ?"),
    setJobPlan: db.raw.prepare("UPDATE jobs SET plan_id = ?, updated_at = ? WHERE id = ?"),
    acceptJob: db.raw.prepare("UPDATE jobs SET accepted_at = ?, updated_at = ? WHERE id = ?"),

    savePlan: db.raw.prepare(
      "INSERT INTO plans(id,conversation_id,cycle_id,status,plan_json,created_at) VALUES(?,?,?,?,?,?) " +
        "ON CONFLICT(id) DO UPDATE SET status = excluded.status, plan_json = excluded.plan_json",
    ),
    loadPlan: db.raw.prepare("SELECT plan_json FROM plans WHERE id = ?"),
    latestPlan: db.raw.prepare(
      "SELECT plan_json FROM plans WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1",
    ),    activePlans: db.raw.prepare(
      "SELECT plan_json FROM plans WHERE status IN ('pending','started') ORDER BY created_at LIMIT ?",
    ),

    insertArtifact: db.raw.prepare(
      "INSERT OR IGNORE INTO artifacts(id,conversation_id,plan_id,step_id,run_id,path,kind,bytes,sha256,created_at,accepted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ),
    artifactsByConversation: db.raw.prepare(
      "SELECT * FROM artifacts WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 200",
    ),
    artifactsByPlan: db.raw.prepare(
      "SELECT * FROM artifacts WHERE conversation_id = ? AND plan_id = ? ORDER BY created_at DESC LIMIT 200",
    ),
    artifactById: db.raw.prepare("SELECT * FROM artifacts WHERE id = ?"),
    saveArtifactVersion: db.raw.prepare(
      "INSERT OR REPLACE INTO artifact_versions(artifact_id,content,sha256,created_at) VALUES(?,?,?,?)",
    ),
    artifactVersion: db.raw.prepare("SELECT content, sha256 FROM artifact_versions WHERE artifact_id = ?"),
    acceptArtifact: db.raw.prepare("UPDATE artifacts SET accepted_at = ? WHERE id = ?"),

    insertUsage: db.raw.prepare(
      "INSERT INTO usage_events(id,run_id,conversation_id,plan_id,api_key_id,step_id,bot_id,model,input_tokens,output_tokens,usd,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    ),
    usageByPlan: db.raw.prepare(
      "SELECT * FROM usage_events WHERE plan_id = ? ORDER BY created_at LIMIT 500",
    ),
    usageSince: db.raw.prepare(
      "SELECT COALESCE(SUM(usd),0) AS usd, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens, COUNT(*) AS calls FROM usage_events WHERE created_at >= ?",
    ),
    usageSinceKey: db.raw.prepare(
      "SELECT COALESCE(SUM(usd),0) AS usd, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens, COUNT(*) AS calls FROM usage_events WHERE created_at >= ? AND api_key_id = ?",
    ),
    usageEvents: db.raw.prepare(
      "SELECT * FROM usage_events WHERE created_at >= ? AND created_at <= ? ORDER BY created_at LIMIT 5000",
    ),
    usageEventsKey: db.raw.prepare(
      "SELECT * FROM usage_events WHERE created_at >= ? AND created_at <= ? AND api_key_id = ? ORDER BY created_at LIMIT 5000",
    ),
    apiKeys: db.raw.prepare("SELECT * FROM api_keys ORDER BY created_at DESC"),
    apiKeyById: db.raw.prepare("SELECT * FROM api_keys WHERE id = ?"),
    apiKeyByHash: db.raw.prepare("SELECT * FROM api_keys WHERE secret_hash = ? AND enabled = 1"),
    insertApiKey: db.raw.prepare(
      "INSERT INTO api_keys(id,name,prefix,secret_hash,daily_budget_usd,enabled,created_at,last_used_at) VALUES(?,?,?,?,?,1,?,NULL)",
    ),
    revokeApiKey: db.raw.prepare("UPDATE api_keys SET enabled = 0 WHERE id = ?"),
    touchApiKey: db.raw.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?"),
    customTemplates: db.raw.prepare("SELECT * FROM custom_templates ORDER BY created_at DESC"),
    customTemplateById: db.raw.prepare("SELECT * FROM custom_templates WHERE id = ?"),
    insertCustomTemplate: db.raw.prepare(
      "INSERT INTO custom_templates(id,name,description,topic_label,default_title,budget_usd,steps_json,created_at) VALUES(?,?,?,?,?,?,?,?)",
    ),
    deleteCustomTemplate: db.raw.prepare("DELETE FROM custom_templates WHERE id = ?"),

    insertSchedule: db.raw.prepare(
      "INSERT INTO schedules(id,template_id,title,topic,frequency,hour,minute,weekday,enabled,next_run_at,last_run_at,last_job_id,created_at,project_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ),
    schedules: db.raw.prepare("SELECT * FROM schedules ORDER BY created_at DESC LIMIT 100"),
    scheduleById: db.raw.prepare("SELECT * FROM schedules WHERE id = ?"),
    setScheduleEnabled: db.raw.prepare("UPDATE schedules SET enabled = ? WHERE id = ?"),
    deleteSchedule: db.raw.prepare("DELETE FROM schedules WHERE id = ?"),
    dueSchedules: db.raw.prepare(
      "SELECT * FROM schedules WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at LIMIT ?",
    ),
    markScheduleRun: db.raw.prepare(
      "UPDATE schedules SET last_run_at = ?, last_job_id = ?, next_run_at = ? WHERE id = ?",
    ),

    weeklyFacts: db.raw.prepare(
      "SELECT w.facts FROM weekly_inputs w JOIN jobs j ON j.id=w.job_id WHERE w.schedule_id=? AND j.project_id=? AND j.accepted_at IS NOT NULL ORDER BY j.accepted_at DESC LIMIT 1",
    ),
    saveWeeklyFacts: db.raw.prepare("INSERT INTO weekly_inputs(job_id,schedule_id,facts) VALUES(?,?,?)"),
    deferSchedule: db.raw.prepare("UPDATE schedules SET next_run_at=? WHERE id=?"),
    appendEvent: db.raw.prepare(
      "INSERT INTO group_events(plan_id,cycle_id,kind,fact_json,handled,created_at) VALUES(?,?,?,?,0,?)",
    ),
    pendingEvents: db.raw.prepare(
      "SELECT * FROM group_events WHERE handled = 0 ORDER BY seq LIMIT ?",
    ),
    markHandled: db.raw.prepare("UPDATE group_events SET handled = 1, run_id = ? WHERE seq = ?"),
    eventLog: db.raw.prepare("SELECT * FROM group_events ORDER BY seq DESC LIMIT ?"),

    memory: db.raw.prepare(
      "SELECT * FROM memory_items WHERE scope = ? AND owner_id = ? ORDER BY created_at",
    ),
    insertMemory: db.raw.prepare(
      "INSERT INTO memory_items(id,scope,owner_id,layer,text,source,confirmed,created_at,updated_at,expires_at,last_used_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ),
    memoryById: db.raw.prepare("SELECT * FROM memory_items WHERE id = ?"),
    updateMemory: db.raw.prepare(
      "UPDATE memory_items SET text = COALESCE(?, text), layer = COALESCE(?, layer), expires_at = ?, updated_at = ? WHERE id = ?",
    ),
    deleteMemory: db.raw.prepare("DELETE FROM memory_items WHERE id = ?"),
    touchMemory: db.raw.prepare("UPDATE memory_items SET last_used_at = ? WHERE id = ?"),

    insertProposal: db.raw.prepare(
      "INSERT INTO memory_proposals(id,scope,owner_id,text,layer,reason,status) VALUES(?,?,?,?,?,?,'pending')",
    ),
    proposalById: db.raw.prepare("SELECT * FROM memory_proposals WHERE id = ?"),
    resolveProposal: db.raw.prepare("UPDATE memory_proposals SET status = ? WHERE id = ?"),

    mcp: db.raw.prepare("SELECT * FROM mcp_servers WHERE enabled = 1"),
    insertMcp: db.raw.prepare(
      "INSERT INTO mcp_servers(id,name,transport,command,args_json,enabled,read_only_json) VALUES(?,?,?,?,?,1,?)",
    ),
    removeMcp: db.raw.prepare("UPDATE mcp_servers SET enabled = 0 WHERE id = ?"),
  };

  const tx: Tx = {
    savePlan(plan) {
      q.savePlan.run(
        plan.id,
        plan.conversationId,
        plan.cycleId,
        plan.status,
        JSON.stringify(plan),
        plan.createdAt,
      );
    },
    append(input) {
      const res = q.appendEvent.run(
        input.planId,
        input.cycleId,
        input.kind,
        JSON.stringify(input.fact),
        Date.now(),
      );
      return Number(res.lastInsertRowid);
    },
    markHandled(seq, runId) {
      q.markHandled.run(runId, seq);
    },
  };

  const store: Store = {
    transaction<T>(fn: (t: Tx) => T): T {
      return db.transaction(() => fn(tx));
    },

    loadPlan(planId) {
      const row = q.loadPlan.get(planId);
      return row === undefined ? null : json<Plan | null>(row["plan_json"], null);
    },
    pendingEvents(limit) {
      return q.pendingEvents.all(limit).map(toEvent);
    },
    activePlans(limit) {
      return q.activePlans
        .all(limit)
        .map((r) => normalizePlan(json<Plan | null>(r["plan_json"], null)))
        .filter((p): p is Plan => p !== null);
    },

    bots: () => q.bots.all().map(toBot),
    activeBots: () => q.activeBots.all().map(toBot),
    botById: (id) => {
      const r = q.botById.get(id);
      return r === undefined ? null : toBot(r);
    },
    botByRole: (role) => {
      const r = q.botByRole.get(role);
      return r === undefined ? null : toBot(r);
    },
    insertBot: (b) => {
      q.insertBot.run(b.id, b.name, b.role, b.model, b.norms, b.archived ? 1 : 0, b.createdAt);
    },
    updateBot: (b) => {
      q.updateBot.run(b.name, b.role, b.model, b.norms, b.id);
    },
    setBotArchived: (id, archived) => {
      q.archiveBot.run(archived ? 1 : 0, id);
      const r = q.botById.get(id);
      return r === undefined ? null : toBot(r);
    },

    conversations: () => q.convs.all().map(toConversation),
    conversationById: (id) => {
      const r = q.convById.get(id);
      return r === undefined ? null : toConversation(r);
    },
    insertConversation: (c) => {
      q.insertConv.run(c.id, c.kind, c.title, JSON.stringify(c.members), c.createdAt);
    },
    updateConversation: (c) => {
      q.updateConv.run(c.title, JSON.stringify(c.members), c.id);
    },

    insertMessage: (m) => {
      q.insertMsg.run(
        m.id,
        m.conversationId,
        m.runId,
        m.role,
        m.authorId,
        JSON.stringify(m.content),
        m.createdAt,
      );
    },
    messages: (conversationId, limit, before) => {
      const rows =
        before === undefined
          ? q.msgsAll.all(conversationId, limit)
          : q.msgs.all(conversationId, Number(before), limit);
      return rows.map(toMessage).reverse();
    },
    messageById: (id) => {
      const r = q.msgById.get(id);
      return r === undefined ? null : toMessage(r);
    },

    createRun: (run) => {
      q.insertRun.run(
        run.id,
        run.conversationId,
        run.botId,
        run.kind,
        run.planId,
        run.stepId,
        (run as Run & { dispatchKey: string | null }).dispatchKey,
        run.status,
        run.errorCode,
        run.startedAt,
        run.finishedAt,
      );
    },
    runById: (id) => {
      const r = q.runById.get(id);
      return r === undefined ? null : toRun(r);
    },
    runByDispatchKey: (key) => {
      const r = q.runByKey.get(key);
      return r === undefined ? null : toRun(r);
    },
    finishRun: (id, status, errorCode) => {
      q.finishRun.run(status, errorCode, Date.now(), id);
    },
    interruptRunningRuns: (now) => q.interruptRunningRuns.run(now).changes,

    insertApproval: (a) => {
      q.insertApproval.run(
        a.id,
        a.runId,
        a.botId,
        a.conversationId,
        a.category,
        a.question,
        a.tool ?? null,
        a.argsSummary ?? null,
        a.reasonCode,
        JSON.stringify(a.steps),
        a.factsHash,
        a.scopeHint === null ? null : JSON.stringify(a.scopeHint),
        a.status,
        a.decision,
        a.createdAt,
        a.expiresAt,
        a.decidedAt,
      );
    },
    approvalById: (id) => {
      const r = q.approvalById.get(id);
      return r === undefined ? null : toApproval(r);
    },
    approvals: (status) =>
      (status === "pending" ? q.approvalsPending.all() : q.approvalsAll.all()).map(toApproval),
    decideApproval: (id, status, decision) => {
      q.decideApproval.run(status, decision, Date.now(), id);
    },
    expireStaleApprovals: (now) => {
      const stale = q.pendingBefore.all(now).map(toApproval);
      for (const a of stale) q.decideApproval.run("expired", null, now, a.id);
      return stale;
    },

    insertGrant: (g) => {
      q.insertGrant.run(
        g.id,
        g.botId,
        g.conversationId,
        g.category,
        JSON.stringify(g.scope),
        g.createdAt,
        g.revokedAt,
      );
    },
    grants: (botId, includeRevoked) =>
      (includeRevoked ? q.grants.all(botId) : q.grantsActive.all(botId)).map(toGrant),
    revokeGrant: (id) => {
      const res = q.revokeGrant.run(Date.now(), id);
      return res.changes > 0;
    },
    activeGrants: (botId, conversationId) =>
      q.grantsActive
        .all(botId)
        .map(toGrant)
        .filter((g) => g.conversationId === null || g.conversationId === conversationId),

    appendAudit: (item) => {
      q.insertAudit.run(
        item.id,
        item.ts,
        item.kind,
        item.origin,
        item.botId,
        item.runId,
        item.conversationId,
        item.summary,
        item.detail === undefined ? null : JSON.stringify(item.detail),
      );
    },
    auditPage: (limit, before, botId, kind) => {
      const cutoff = before === undefined ? Number.MAX_SAFE_INTEGER : Number(before);
      let rows: Row[];
      if (botId !== undefined) rows = q.auditByBot.all(botId, cutoff, limit);
      else if (kind !== undefined) rows = q.auditByKind.all(kind, cutoff, limit);
      else rows = q.auditAll.all(cutoff, limit);
      return rows.map(toAudit);
    },
    auditForConversation: (conversationId, limit) =>
      q.auditByConversation.all(conversationId, limit).map(toAudit),

    jobs: (limit = 50, offset = 0, apiKeyId = null, projectId = null) =>
      q.jobs
        .all(projectId, projectId, apiKeyId, apiKeyId, limit, offset)
        .map(toJob),
    countJobs: (apiKeyId = null, projectId = null) =>
      num(
        (q.countJobs.get(projectId, projectId, apiKeyId, apiKeyId) as Row)["n"],
      ),
    jobByPlanId: (planId) => {
      const row = q.jobByPlan.get(planId);
      return row === undefined ? null : toJob(row);
    },
    jobById: (id) => {
      const row = q.jobById.get(id);
      return row === undefined ? null : toJob(row);
    },
    insertJob: (job) => {
      q.insertJob.run(
        job.id,
        job.conversationId,
        job.planId,
        job.apiKeyId,
        job.projectId,
        job.title,
        job.templateId,
        job.createdAt,
        job.updatedAt,
        job.acceptedAt,
      );
    },
    setJobPlan: (id, planId, updatedAt) => {
      q.setJobPlan.run(planId, updatedAt, id);
    },
    acceptJob: (id) => {
      const now = Date.now();
      q.acceptJob.run(now, now, id);
      const row = q.jobById.get(id);
      return row === undefined ? null : toJob(row);
    },

    projects: (includeArchived = false) =>
      q.projects
        .all()
        .map(toProject)
        .filter((project) => includeArchived || !project.archived),
    projectById: (id) => {
      const row = q.projectById.get(id);
      return row === undefined ? null : toProject(row);
    },
    insertProject: (project) => {
      q.insertProject.run(
        project.id,
        project.name,
        project.description,
        project.instructions,
        project.archived ? 1 : 0,
        project.createdAt,
        project.updatedAt,
      );
    },
    updateProject: (id, patch, now) => {
      const current = q.projectById.get(id);
      if (current === undefined) return null;
      q.updateProject.run(
        patch.name ?? null,
        patch.description ?? null,
        patch.instructions ?? null,
        patch.archived === undefined ? null : patch.archived ? 1 : 0,
        now,
        id,
      );
      const next = q.projectById.get(id);
      return next === undefined ? null : toProject(next);
    },

    notifications: (limit = 50, unreadOnly = false) =>
      q.notifications.all(unreadOnly ? 1 : 0, limit).map(toNotification),
    insertNotification: (notification, dedupeKey) => {
      q.insertNotification.run(
        notification.id,
        dedupeKey,
        notification.kind,
        notification.title,
        notification.body,
        notification.conversationId,
        notification.jobId,
        notification.approvalId,
        notification.createdAt,
        notification.readAt,
      );
      const row = q.notificationByDedupe.get(dedupeKey);
      return row === undefined ? null : toNotification(row);
    },
    markNotificationRead: (id, now) => {
      q.markNotificationRead.run(now, id);
      const row = q.notificationById.get(id);
      return row === undefined ? null : toNotification(row);
    },
    markAllNotificationsRead: (now) => q.markAllNotificationsRead.run(now).changes,

    latestPlan: (conversationId) => {
      const r = q.latestPlan.get(conversationId);
      return r === undefined ? null : normalizePlan(json<Plan | null>(r["plan_json"], null));
    },
    planById: (id) => {
      const r = q.loadPlan.get(id);
      return r === undefined ? null : normalizePlan(json<Plan | null>(r["plan_json"], null));
    },
    savePlan: (plan) => {
      q.savePlan.run(
        plan.id,
        plan.conversationId,
        plan.cycleId,
        plan.status,
        JSON.stringify(plan),
        plan.createdAt,
      );
    },

    insertArtifact: (artifact) => {
      const res = q.insertArtifact.run(
        artifact.id,
        artifact.conversationId,
        artifact.planId,
        artifact.stepId,
        artifact.runId,
        artifact.path,
        artifact.kind,
        artifact.bytes,
        artifact.sha256,
        artifact.createdAt,
        artifact.acceptedAt,
      );
      return res.changes > 0;
    },
    artifacts: (conversationId, planId) =>
      (planId === undefined
        ? q.artifactsByConversation.all(conversationId)
        : q.artifactsByPlan.all(conversationId, planId)
      ).map(toArtifact),
    artifactById: (id) => {
      const row = q.artifactById.get(id);
      return row === undefined ? null : toArtifact(row);
    },
    saveArtifactVersion: (id, content, sha256, createdAt) => {
      q.saveArtifactVersion.run(id, content, sha256, createdAt);
    },
    artifactVersion: (id) => {
      const row = q.artifactVersion.get(id);
      if (row === undefined) return null;
      return { content: str(row["content"]), sha256: str(row["sha256"]) };
    },
    acceptArtifact: (id) => {
      q.acceptArtifact.run(Date.now(), id);
      const row = q.artifactById.get(id);
      return row === undefined ? null : toArtifact(row);
    },

    insertUsage: (event) => {
      q.insertUsage.run(
        event.id,
        event.runId,
        event.conversationId,
        event.planId,
        event.apiKeyId,
        event.stepId,
        event.botId,
        event.model,
        event.inputTokens,
        event.outputTokens,
        event.usd,
        event.createdAt,
      );
    },
    usageForPlan: (planId) => q.usageByPlan.all(planId).map(toUsage),
    usageSince: (since, apiKeyId = null) => {
      const row = (
        apiKeyId === null ? q.usageSince.get(since) : q.usageSinceKey.get(since, apiKeyId)
      ) as Row;
      return {
        usd: num(row["usd"]),
        inputTokens: num(row["input_tokens"]),
        outputTokens: num(row["output_tokens"]),
        calls: num(row["calls"]),
      };
    },
    usageEvents: (since, until, apiKeyId = null) =>
      (apiKeyId === null
        ? q.usageEvents.all(since, until)
        : q.usageEventsKey.all(since, until, apiKeyId)
      ).map(toUsage),

    apiKeys: () => q.apiKeys.all().map(toApiKey),
    apiKeyById: (id) => {
      const row = q.apiKeyById.get(id);
      return row === undefined ? null : toApiKey(row);
    },
    apiKeyByHash: (hash) => {
      const row = q.apiKeyByHash.get(hash);
      return row === undefined ? null : toApiKey(row);
    },
    insertApiKey: (key, secretHash) => {
      q.insertApiKey.run(
        key.id,
        key.name,
        key.prefix,
        secretHash,
        key.dailyBudgetUsd,
        key.createdAt,
      );
    },
    revokeApiKey: (id) => {
      q.revokeApiKey.run(id);
      const row = q.apiKeyById.get(id);
      return row === undefined ? null : toApiKey(row);
    },
    touchApiKey: (id, at) => {
      q.touchApiKey.run(at, id);
    },

    customTemplates: () => q.customTemplates.all().map(toCustomTemplate),
    customTemplateById: (id) => {
      const row = q.customTemplateById.get(id);
      return row === undefined ? null : toCustomTemplate(row);
    },
    insertCustomTemplate: (template) => {
      q.insertCustomTemplate.run(
        template.id,
        template.name,
        template.description,
        template.topicLabel,
        template.defaultTitle,
        template.budgetUsd,
        JSON.stringify(template.steps),
        template.createdAt,
      );
    },
    deleteCustomTemplate: (id) => q.deleteCustomTemplate.run(id).changes > 0,

    schedules: () => q.schedules.all().map(toSchedule),
    scheduleById: (id) => {
      const row = q.scheduleById.get(id);
      return row === undefined ? null : toSchedule(row);
    },
    insertSchedule: (schedule) => {
      q.insertSchedule.run(
        schedule.id,
        schedule.templateId,
        schedule.title,
        schedule.topic,
        schedule.frequency,
        schedule.hour,
        schedule.minute,
        schedule.weekday,
        schedule.enabled ? 1 : 0,
        schedule.nextRunAt,
        schedule.lastRunAt,
        schedule.lastJobId,
        schedule.createdAt,
        schedule.projectId ?? null,
      );
    },
    setScheduleEnabled: (id, enabled) => {
      q.setScheduleEnabled.run(enabled ? 1 : 0, id);
      const row = q.scheduleById.get(id);
      return row === undefined ? null : toSchedule(row);
    },
    deleteSchedule: (id) => q.deleteSchedule.run(id).changes > 0,
    dueSchedules: (now, limit) => q.dueSchedules.all(now, limit).map(toSchedule),
    markScheduleRun: (id, lastRunAt, lastJobId, nextRunAt) => {
      q.markScheduleRun.run(lastRunAt, lastJobId, nextRunAt, id);
    },

    acceptedWeeklyFacts: (scheduleId, projectId) =>
      maybeStr(q.weeklyFacts.get(scheduleId, projectId)?.["facts"] ?? null),
    saveWeeklyFacts: (jobId, scheduleId, facts) => { q.saveWeeklyFacts.run(jobId, scheduleId, facts); },
    deferSchedule: (id, nextRunAt) => { q.deferSchedule.run(nextRunAt, id); },

    appendEvent: (input) => {
      const res = q.appendEvent.run(
        input.planId,
        input.cycleId,
        input.kind,
        JSON.stringify(input.fact),
        Date.now(),
      );
      return Number(res.lastInsertRowid);
    },
    eventLog: (limit) => q.eventLog.all(limit).map(toEvent),

    memoryItems: (scope, ownerId) => q.memory.all(scope, ownerId).map(toMemory),
    memoryById: (id) => {
      const r = q.memoryById.get(id);
      return r === undefined ? null : toMemory(r);
    },
    insertMemory: (item) => {
      q.insertMemory.run(
        item.id,
        item.scope,
        item.ownerId,
        item.layer,
        item.text,
        item.source,
        item.confirmed ? 1 : 0,
        item.createdAt,
        item.updatedAt,
        item.expiresAt,
        item.lastUsedAt,
      );
    },
    updateMemory: (id, patch, now) => {
      const current = q.memoryById.get(id);
      if (current === undefined) return null;
      const before = toMemory(current);
      q.updateMemory.run(
        patch.text ?? null,
        patch.layer ?? null,
        patch.expiresAt === undefined ? before.expiresAt : patch.expiresAt,
        now,
        id,
      );
      const next = q.memoryById.get(id);
      return next === undefined ? null : toMemory(next);
    },
    deleteMemory: (id) => q.deleteMemory.run(id).changes > 0,
    touchMemory: (ids, now) => {
      for (const id of ids) q.touchMemory.run(now, id);
    },

    insertProposal: (p) => {
      q.insertProposal.run(p.id, p.scope, p.ownerId, p.text, p.layer, p.reason);
    },
    proposalById: (id) => {
      const r = q.proposalById.get(id);
      if (r === undefined) return null;
      return {
        id: str(r["id"]),
        scope: str(r["scope"]) as MemoryScope,
        ownerId: str(r["owner_id"]),
        text: str(r["text"]),
        layer: str(r["layer"]) as "resident" | "reference",
        status: str(r["status"]),
      };
    },
    resolveProposal: (id, status) => {
      q.resolveProposal.run(status, id);
    },

    mcpServers: () => q.mcp.all().map(toMcp),
    insertMcp: (s) => {
      q.insertMcp.run(
        s.id,
        s.name,
        s.transport,
        s.command,
        JSON.stringify(s.args),
        JSON.stringify(s.readOnlyTools),
      );
    },
    removeMcp: (id) => q.removeMcp.run(id).changes > 0,

    sitesSeen: (conversationId) => {
      const raw = db.get(`sites:${conversationId}`);
      return raw === null ? [] : (JSON.parse(raw) as string[]);
    },
    addSiteSeen: (conversationId, host) => {
      const key = `sites:${conversationId}`;
      const raw = db.get(key);
      const list = raw === null ? [] : (JSON.parse(raw) as string[]);
      if (!list.includes(host)) {
        list.push(host);
        db.set(key, JSON.stringify(list));
      }
    },
  };

  return store;
}

/* ------------------------------------------------------------------ mappers */

function toBot(r: Row): Bot {
  return {
    id: str(r["id"]),
    name: str(r["name"]),
    role: str(r["role"]) as Bot["role"],
    model: str(r["model"]),
    norms: str(r["norms"]),
    archived: num(r["archived"]) === 1,
    createdAt: num(r["created_at"]),
  };
}

function toConversation(r: Row): Conversation {
  return {
    id: str(r["id"]),
    kind: str(r["kind"]) as Conversation["kind"],
    title: str(r["title"]),
    createdAt: num(r["created_at"]),
    // '[]' (old rows) or malformed JSON means "no members", which the protocol reads as all bots.
    members: jsonIds(r["members_json"]),
  };
}

function toMessage(r: Row): Message {
  return {
    id: str(r["id"]),
    conversationId: str(r["conversation_id"]),
    runId: maybeStr(r["run_id"]),
    role: str(r["role"]) as Message["role"],
    authorId: maybeStr(r["author_id"]),
    content: json<MessageContent>(r["content_json"], { kind: "text", text: "" }),
    createdAt: num(r["created_at"]),
  };
}

function toRun(r: Row): Run {
  return {
    id: str(r["id"]),
    conversationId: str(r["conversation_id"]),
    botId: str(r["bot_id"]),
    kind: str(r["kind"]) as Run["kind"],
    planId: maybeStr(r["plan_id"]),
    stepId: maybeStr(r["step_id"]),
    status: str(r["status"]) as RunStatus,
    errorCode: maybeStr(r["error_code"]),
    startedAt: num(r["started_at"]),
    finishedAt: maybeNum(r["finished_at"]),
  };
}

function toApproval(r: Row): Approval {
  return {
    id: str(r["id"]),
    runId: maybeStr(r["run_id"]),
    botId: str(r["bot_id"]),
    conversationId: maybeStr(r["conversation_id"]),
    category: str(r["category"]) as GrantCategory,
    question: str(r["question"]),
    tool: maybeStr(r["tool"]) ?? undefined,
    argsSummary: maybeStr(r["args_summary"]) ?? undefined,
    reasonCode: str(r["reason_code"]),
    steps: json(r["steps_json"], []),
    factsHash: str(r["facts_hash"]),
    scopeHint: r["scope_json"] === null ? null : json<GrantScope | null>(r["scope_json"], null),
    status: str(r["status"]) as Approval["status"],
    decision: maybeStr(r["decision"]) as Approval["decision"],
    createdAt: num(r["created_at"]),
    expiresAt: num(r["expires_at"]),
    decidedAt: maybeNum(r["decided_at"]),
  };
}

function toGrant(r: Row): Grant {
  return {
    id: str(r["id"]),
    botId: str(r["bot_id"]),
    conversationId: maybeStr(r["conversation_id"]),
    category: str(r["category"]) as GrantCategory,
    scope: json<GrantScope>(r["scope_json"], { kind: "folder", path: "" }),
    createdAt: num(r["created_at"]),
    revokedAt: maybeNum(r["revoked_at"]),
  };
}

function normalizePlan(plan: Plan | null): Plan | null {
  if (plan === null) return null;
  return { ...plan, autoApproveScopes: plan.autoApproveScopes ?? [] };
}

function toCustomTemplate(r: Row): CustomTemplate {
  return {
    id: str(r["id"]),
    name: str(r["name"]),
    description: str(r["description"]),
    topicLabel: str(r["topic_label"]),
    defaultTitle: str(r["default_title"]),
    budgetUsd: num(r["budget_usd"]),
    source: "custom",
    steps: JSON.parse(str(r["steps_json"])) as unknown[],
    createdAt: num(r["created_at"]),
  };
}

function toApiKey(r: Row): ApiKey {
  return {
    id: str(r["id"]),
    name: str(r["name"]),
    prefix: str(r["prefix"]),
    dailyBudgetUsd: num(r["daily_budget_usd"]),
    enabled: num(r["enabled"]) === 1,
    createdAt: num(r["created_at"]),
    lastUsedAt: maybeNum(r["last_used_at"]),
  };
}

function toSchedule(r: Row): Schedule {
  return {
    id: str(r["id"]),
    projectId: maybeStr(r["project_id"]),
    templateId: str(r["template_id"]),
    title: str(r["title"]),
    topic: str(r["topic"]),
    frequency: str(r["frequency"]) as Schedule["frequency"],
    hour: num(r["hour"]),
    minute: num(r["minute"]),
    weekday: maybeNum(r["weekday"]),
    enabled: num(r["enabled"]) === 1,
    nextRunAt: num(r["next_run_at"]),
    lastRunAt: maybeNum(r["last_run_at"]),
    lastJobId: maybeStr(r["last_job_id"]),
    createdAt: num(r["created_at"]),
  };
}

function toUsage(r: Row): UsageEvent {
  return {
    id: str(r["id"]),
    runId: maybeStr(r["run_id"]),
    conversationId: str(r["conversation_id"]),
    planId: maybeStr(r["plan_id"]),
    apiKeyId: maybeStr(r["api_key_id"]),
    stepId: maybeStr(r["step_id"]),
    botId: maybeStr(r["bot_id"]),
    model: str(r["model"]),
    inputTokens: num(r["input_tokens"]),
    outputTokens: num(r["output_tokens"]),
    usd: num(r["usd"]),
    createdAt: num(r["created_at"]),
  };
}

function toJob(r: Row): Job {
  return {
    id: str(r["id"]),
    conversationId: str(r["conversation_id"]),
    planId: maybeStr(r["plan_id"]),
    apiKeyId: maybeStr(r["api_key_id"]),
    projectId: maybeStr(r["project_id"]),
    title: str(r["title"]),
    templateId: maybeStr(r["template_id"]),
    // The cache stores the last derived status; the server recomputes it from the plan on read.
    status: "awaiting_confirmation",
    createdAt: num(r["created_at"]),
    updatedAt: num(r["updated_at"]),
    acceptedAt: maybeNum(r["accepted_at"]),
  };
}

function toProject(r: Row): Project {
  return {
    id: str(r["id"]),
    name: str(r["name"]),
    description: str(r["description"]),
    instructions: str(r["instructions"]),
    archived: num(r["archived"]) === 1,
    createdAt: num(r["created_at"]),
    updatedAt: num(r["updated_at"]),
  };
}

function toNotification(r: Row): Notification {
  return {
    id: str(r["id"]),
    kind: str(r["kind"]) as Notification["kind"],
    title: str(r["title"]),
    body: str(r["body"]),
    conversationId: maybeStr(r["conversation_id"]),
    jobId: maybeStr(r["job_id"]),
    approvalId: maybeStr(r["approval_id"]),
    createdAt: num(r["created_at"]),
    readAt: maybeNum(r["read_at"]),
  };
}

function toArtifact(r: Row): Artifact {
  return {
    id: str(r["id"]),
    conversationId: str(r["conversation_id"]),
    planId: str(r["plan_id"]),
    stepId: str(r["step_id"]),
    runId: maybeStr(r["run_id"]),
    path: str(r["path"]),
    kind: str(r["kind"]) as Artifact["kind"],
    bytes: num(r["bytes"]),
    sha256: str(r["sha256"]),
    createdAt: num(r["created_at"]),
    acceptedAt: maybeNum(r["accepted_at"]),
  };
}

function toAudit(r: Row): AuditItem {
  const detail = r["detail_json"] === null ? undefined : json(r["detail_json"], undefined);
  return {
    id: str(r["id"]),
    ts: num(r["ts"]),
    kind: str(r["kind"]) as AuditKind,
    origin: str(r["origin"]) as AuditItem["origin"],
    botId: maybeStr(r["bot_id"]),
    runId: maybeStr(r["run_id"]),
    conversationId: maybeStr(r["conversation_id"]),
    summary: str(r["summary"]),
    detail: detail as AuditItem["detail"],
  };
}

function toEvent(r: Row): OutboxEvent {
  return {
    seq: num(r["seq"]),
    planId: str(r["plan_id"]),
    cycleId: str(r["cycle_id"]),
    kind: str(r["kind"]) as OutboxEvent["kind"],
    fact: json(r["fact_json"], {}),
    runId: maybeStr(r["run_id"]),
    createdAt: num(r["created_at"]),
  };
}

function toMemory(r: Row): MemoryItem {
  return {
    id: str(r["id"]),
    scope: str(r["scope"]) as MemoryItem["scope"],
    ownerId: str(r["owner_id"]),
    layer: str(r["layer"]) as MemoryItem["layer"],
    text: str(r["text"]),
    source: str(r["source"]),
    confirmed: num(r["confirmed"]) === 1,
    createdAt: num(r["created_at"]),
    updatedAt: num(r["updated_at"]) || num(r["created_at"]),
    expiresAt: maybeNum(r["expires_at"]),
    lastUsedAt: maybeNum(r["last_used_at"]),
  };
}

function toMcp(r: Row): McpServer {
  return {
    id: str(r["id"]),
    name: str(r["name"]),
    transport: "stdio",
    command: str(r["command"]),
    args: json(r["args_json"], []),
    enabled: num(r["enabled"]) === 1,
    readOnlyTools: json(r["read_only_json"], []),
  };
}
