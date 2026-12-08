import type {
  AuditItem,
  AuditKind,
  Approval,
  Bot,
  Conversation,
  Grant,
  GrantCategory,
  GrantScope,
  MemoryItem,
  Message,
  MessageContent,
  McpServer,
  Plan,
  Run,
  RunStatus,
} from "@botcrew/protocol";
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

export interface Store extends OrchestrationStore {
  bots(): Bot[];
  botById(id: string): Bot | null;
  botByRole(role: string): Bot | null;
  insertBot(bot: Bot): void;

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

  latestPlan(conversationId: string): Plan | null;
  savePlan(plan: Plan): void;

  appendEvent(input: {
    planId: string;
    cycleId: string;
    kind: string;
    fact: Record<string, unknown>;
  }): number;
  eventLog(limit: number): OutboxEvent[];

  memoryItems(scope: "bot" | "group", ownerId: string): MemoryItem[];
  insertMemory(item: MemoryItem): void;
  deleteMemory(id: string): boolean;
  touchMemory(ids: string[], now: number): void;

  insertProposal(p: {
    id: string;
    scope: "bot" | "group";
    ownerId: string;
    text: string;
    layer: "resident" | "reference";
    reason: string;
  }): void;
  proposalById(id: string): {
    id: string;
    scope: "bot" | "group";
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
      "INSERT INTO bots(id,name,role,model,norms,created_at) VALUES(?,?,?,?,?,?)",
    ),
    bots: db.raw.prepare("SELECT * FROM bots ORDER BY created_at"),
    botById: db.raw.prepare("SELECT * FROM bots WHERE id = ?"),
    botByRole: db.raw.prepare("SELECT * FROM bots WHERE role = ? LIMIT 1"),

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

    insertApproval: db.raw.prepare(
      "INSERT INTO approvals(id,run_id,bot_id,conversation_id,category,question,reason_code,steps_json,facts_hash,scope_json,status,decision,created_at,expires_at,decided_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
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

    savePlan: db.raw.prepare(
      "INSERT INTO plans(id,conversation_id,cycle_id,status,plan_json,created_at) VALUES(?,?,?,?,?,?) " +
        "ON CONFLICT(id) DO UPDATE SET status = excluded.status, plan_json = excluded.plan_json",
    ),
    loadPlan: db.raw.prepare("SELECT plan_json FROM plans WHERE id = ?"),
    latestPlan: db.raw.prepare(
      "SELECT plan_json FROM plans WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1",
    ),
    activePlans: db.raw.prepare(
      "SELECT plan_json FROM plans WHERE status IN ('pending','started') ORDER BY created_at LIMIT ?",
    ),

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
      "INSERT INTO memory_items(id,scope,owner_id,layer,text,source,confirmed,created_at,last_used_at) VALUES(?,?,?,?,?,?,?,?,?)",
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
        .map((r) => json<Plan | null>(r["plan_json"], null))
        .filter((p): p is Plan => p !== null);
    },

    bots: () => q.bots.all().map(toBot),
    botById: (id) => {
      const r = q.botById.get(id);
      return r === undefined ? null : toBot(r);
    },
    botByRole: (role) => {
      const r = q.botByRole.get(role);
      return r === undefined ? null : toBot(r);
    },
    insertBot: (b) => {
      q.insertBot.run(b.id, b.name, b.role, b.model, b.norms, b.createdAt);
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

    insertApproval: (a) => {
      q.insertApproval.run(
        a.id,
        a.runId,
        a.botId,
        a.conversationId,
        a.category,
        a.question,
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

    latestPlan: (conversationId) => {
      const r = q.latestPlan.get(conversationId);
      return r === undefined ? null : json<Plan | null>(r["plan_json"], null);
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
        item.lastUsedAt,
      );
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
        scope: str(r["scope"]) as "bot" | "group",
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
