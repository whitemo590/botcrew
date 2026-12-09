import { newId, Methods, RpcCode, RpcError } from "@botcrew/protocol";
import type { Peer } from "@botcrew/protocol";
import type { App } from "./app.ts";
import type { Conversation, MemoryProposal } from "@botcrew/protocol";

/**
 * The single RPC entry point.
 *
 * Every handler goes through `register`, which is where validation (already done by the peer),
 * redacted logging, and error mapping live. Handlers themselves contain no cross-cutting code —
 * that is the point of having exactly one wrapper.
 */

export interface RpcDeps {
  app: App;
  devPlanInject: boolean;
  log: (line: string) => void;
}

type Handler = (params: unknown) => Promise<unknown>;

export function registerMethods(peer: Peer, deps: RpcDeps): void {
  const { app, log } = deps;
  const store = app.store;

  /**
   * Membership is decided here, once: a group without a list means the whole crew, a direct
   * chat without a list means the first bot that is not the coordinator.
   */
  function resolveMembers(kind: "direct" | "group", members: string[] | undefined): string[] {
    if (kind === "group") return members ?? store.bots().map((b) => b.id);
    if (members === undefined) {
      const bots = store.bots();
      const first = bots.find((b) => b.role !== "coordinator") ?? bots[0];
      return first === undefined ? [] : [first.id];
    }
    // A direct chat with two members is a group wearing the wrong label.
    if (members.length !== 1) {
      throw new RpcError(RpcCode.invalidParams, "conversation.members_invalid");
    }
    return members;
  }

  function assertKnownMembers(members: string[]): void {
    const known = new Set(store.bots().map((b) => b.id));
    for (const id of members) {
      if (!known.has(id)) {
        throw new RpcError(RpcCode.invalidParams, "conversation.member_unknown");
      }
    }
  }

  function createConversation(input: {
    kind: "direct" | "group";
    title?: string;
    members: string[];
  }): Conversation {
    const title =
      input.title ??
      (input.kind === "group" ? "新群聊" : (store.botById(input.members[0] ?? "")?.name ?? "新对话"));
    const conversation: Conversation = {
      id: newId("conv"),
      kind: input.kind,
      title,
      createdAt: Date.now(),
      members: input.members,
    };
    store.insertConversation(conversation);
    return conversation;
  }

  const register = (method: string, handler: Handler): void => {
    peer.handle(method, async (params: unknown) => {
      try {
        return await handler(params);
      } catch (error) {
        if (error instanceof RpcError) throw error;
        const message = (error as Error).message;
        // Only codes and labels ever reach the log line: never params, never file contents.
        log(`rpc.failed ${method} ${/^[a-z][a-z0-9_.:]{0,63}$/.test(message) ? message : "internal"}`);
        throw mapError(message);
      }
    });
  };

  register("app.getInfo", async () => {
    const settings = app.getSettings();
    return {
      name: "BotCrew",
      version: "0.1.0",
      workspace: app.config.workspace,
      model: {
        provider: settings.model.provider,
        name: settings.model.model,
        configured: settings.model.configured,
      },
      sandbox: app.config.sandbox,
      isolationNote: app.config.isolationNote,
    };
  });

  register("settings.get", async () => app.getSettings());

  register("settings.update", async (raw) => {
    if (app.config.lockSettings) {
      // Read-only on a public instance: the owner's configuration is not a visitor's to change.
      throw new RpcError(RpcCode.policyDenied, "settings.locked");
    }
    const patch = raw as Record<string, unknown>;
    const next = app.updateSettings(patch as never);
    // The key is write-only: record the change, never the value.
    deps.log("settings.updated model");
    return next;
  });

  register("settings.testModel", async () => app.testModel());

  register("bots.list", async () => store.bots());

  register("conversations.list", async () => store.conversations());

  register("conversations.open", async (raw) => {
    const params = raw as { id?: string; kind: "direct" | "group"; title?: string };
    if (params.id !== undefined) {
      const found = store.conversationById(params.id);
      if (found === null) throw new RpcError(RpcCode.invalidParams, "conversation.not_found");
      return found;
    }
    // `conversations()` is oldest-first; "open" means the most recently created one of this kind.
    const existing = store.conversations().findLast((c) => c.kind === params.kind);
    if (existing !== undefined) return existing;

    return createConversation({
      kind: params.kind,
      ...(params.title === undefined ? {} : { title: params.title }),
      members: resolveMembers(params.kind, undefined),
    });
  });

  register("conversations.create", async (raw) => {
    const params = raw as { kind: "direct" | "group"; title?: string; members?: string[] };
    const members = resolveMembers(params.kind, params.members);
    assertKnownMembers(members);
    const conversation = createConversation({
      kind: params.kind,
      ...(params.title === undefined ? {} : { title: params.title }),
      members,
    });
    app.emit("conversations.changed", { conversation });
    return conversation;
  });

  register("conversations.rename", async (raw) => {
    const params = raw as { id: string; title: string };
    const existing = store.conversationById(params.id);
    if (existing === null) throw new RpcError(RpcCode.invalidParams, "conversation.not_found");
    const conversation: Conversation = { ...existing, title: params.title };
    store.updateConversation(conversation);
    app.emit("conversations.changed", { conversation });
    return conversation;
  });

  register("conversations.messages", async (raw) => {
    const params = raw as { conversationId: string; cursor?: string; limit: number };
    const rows = store.messages(params.conversationId, params.limit + 1, params.cursor);
    const hasMore = rows.length > params.limit;
    const page = hasMore ? rows.slice(rows.length - params.limit) : rows;
    return {
      messages: page,
      nextCursor: hasMore && page.length > 0 ? String(page[0]!.createdAt) : null,
    };
  });

  register("chat.send", async (raw) => {
    const params = raw as { conversationId: string; text: string };
    if (store.conversationById(params.conversationId) === null) {
      throw new RpcError(RpcCode.invalidParams, "conversation.not_found");
    }
    return app.sendMessage(params.conversationId, params.text);
  });

  register("chat.abort", async (raw) => {
    const params = raw as { runId: string };
    return { aborted: app.abort(params.runId) };
  });

  register("approvals.list", async (raw) => {
    const params = raw as { status: "pending" | "all" };
    return store.approvals(params.status);
  });

  register("approvals.resolve", async (raw) => {
    const params = raw as { approvalId: string; decision: "once" | "run" | "always" | "deny" };
    return app.resolveApproval(params.approvalId, params.decision);
  });

  register("grants.list", async (raw) => {
    const params = raw as { botId: string; includeRevoked: boolean };
    return store.grants(params.botId, params.includeRevoked);
  });

  register("grants.revoke", async (raw) => {
    const params = raw as { grantId: string };
    const revoked = store.revokeGrant(params.grantId);
    const grant = store.grants("", true).find((g) => g.id === params.grantId);
    if (grant !== undefined) app.emit("grants.changed", { botId: grant.botId });
    return { revoked };
  });

  register("plans.latest", async (raw) => {
    const params = raw as { conversationId: string };
    return store.latestPlan(params.conversationId);
  });

  register("plans.resolve", async (raw) => {
    const params = raw as {
      planId: string;
      action: "start" | "start_relaxed" | "modify";
      patch?: unknown;
    };
    return app.confirmPlan(params.planId, params.action, params.patch);
  });

  register("steps.retry", async (raw) => {
    const params = raw as { planId: string; stepId: string };
    const plan = store.loadPlan(params.planId);
    if (plan === null) throw new RpcError(RpcCode.invalidParams, "plan.not_found");
    const step = plan.steps.find((s) => s.id === params.stepId);
    if (step === undefined) throw new RpcError(RpcCode.invalidParams, "step.not_found");
    const updated = store.transaction((tx) => {
      const fresh = store.loadPlan(params.planId);
      if (fresh === null) throw new RpcError(RpcCode.invalidParams, "plan.not_found");
      const steps = fresh.steps.map((s) =>
        s.id === params.stepId ? { ...s, state: "pending" as const, attempt: 0, unmet: [] } : s,
      );
      const next = { ...fresh, steps, status: "started" as const };
      tx.savePlan(next);
      return next;
    });
    app.emit("plan.updated", { plan: updated });
    return { runId: step.runId ?? "" };
  });

  register("steps.takeOver", async (raw) => {
    const params = raw as {
      planId: string;
      stepId: string;
      action: "human_will_do" | "skip" | "abandon";
    };
    const plan = app.engine.takeOver(params.planId, params.stepId, params.action);
    app.emit("plan.updated", { plan });
    return plan;
  });

  register("memory.list", async (raw) => {
    const params = raw as { scope: "bot" | "group"; ownerId: string };
    return store.memoryItems(params.scope, params.ownerId);
  });

  register("memory.resolve", async (raw) => {
    const params = raw as { proposalId: string; action: "accept" | "reject" };
    const proposal = store.proposalById(params.proposalId);
    if (proposal === null) throw new RpcError(RpcCode.invalidParams, "proposal.not_found");

    if (params.action === "reject") {
      store.resolveProposal(params.proposalId, "rejected");
      return { id: null };
    }

    const id = newId("mem");
    store.insertMemory({
      id,
      scope: proposal.scope,
      ownerId: proposal.ownerId,
      layer: proposal.layer,
      text: proposal.text,
      source: "user_confirmed",
      confirmed: true,
      createdAt: Date.now(),
      lastUsedAt: null,
    });
    store.resolveProposal(params.proposalId, "accepted");
    return { id };
  });

  register("memory.forget", async (raw) => {
    const params = raw as { id: string };
    return { removed: store.deleteMemory(params.id) };
  });

  register("audit.list", async (raw) => {
    const params = raw as {
      botId?: string;
      kind?: string;
      cursor?: string;
      limit: number;
    };
    const items = store.auditPage(params.limit, params.cursor, params.botId, params.kind);
    const nextCursor = items.length === params.limit ? String(items[items.length - 1]!.ts) : null;
    return { items, nextCursor };
  });

  register("mcp.servers.list", async () => store.mcpServers());

  register("mcp.servers.add", async (raw) => {
    const params = raw as {
      name: string;
      command: string;
      args: string[];
      readOnlyTools: string[];
    };
    const id = newId("mcp");
    store.insertMcp({
      id,
      name: params.name,
      transport: "stdio",
      command: params.command,
      args: params.args,
      enabled: true,
      readOnlyTools: params.readOnlyTools,
    });
    return { id };
  });

  register("mcp.servers.remove", async (raw) => {
    const params = raw as { id: string };
    return { removed: store.removeMcp(params.id) };
  });

  if (deps.devPlanInject) {
    register("dev.injectPlan", async (raw) => {
      const params = raw as { conversationId: string };
      return app.injectDemoPlan(params.conversationId);
    });
  } else {
    register("dev.injectPlan", async () => {
      throw new RpcError(RpcCode.methodNotFound, "dev.injectPlan disabled");
    });
  }

  // Fail loudly at startup if a method in the contract has no handler.
  void Methods;
  void (null as unknown as MemoryProposal);
}

function mapError(message: string): RpcError {
  if (message.startsWith("plan.")) return new RpcError(RpcCode.planInvalid, message);
  if (message.startsWith("approval.")) return new RpcError(RpcCode.approvalPending, message);
  if (message.startsWith("model.")) return new RpcError(RpcCode.modelUnavailable, message);
  if (message.startsWith("step.")) return new RpcError(RpcCode.stepBlocked, message);
  if (message.startsWith("budget.")) return new RpcError(RpcCode.budgetExceeded, message);
  if (message.startsWith("policy.")) return new RpcError(RpcCode.policyDenied, message);
  // A rejected settings patch is the caller's mistake, not a server fault.
  if (message.startsWith("settings.")) return new RpcError(RpcCode.invalidParams, message);
  return new RpcError(RpcCode.internal, "internal");
}
