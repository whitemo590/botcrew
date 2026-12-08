import { Events } from "@botcrew/protocol";
import type {
  AppInfo,
  Approval,
  ApprovalDecision,
  AuditItem,
  Bot,
  Conversation,
  EventPayload,
  Grant,
  MemoryProposal,
  Message,
  ModelTestResult,
  Plan,
  PlanPatch,
  SettingsPatch,
  SettingsView,
} from "@botcrew/protocol";
import { useSyncExternalStore } from "react";
import { describeRpcError, previewText, shorten } from "./format.ts";
import { connectPeer, rpc } from "./peer.ts";
import type { ConnectionStatus } from "./peer.ts";

/**
 * One hand-written store, read through `useSyncExternalStore`. State is replaced immutably;
 * individual records (messages, plans, approvals) keep their identity unless they actually
 * changed, which is what lets `memo` skip the untouched parts of a streaming chat.
 */

/** Run status as the UI needs it — derived from the event payload instead of re-declared. */
export type RunView = Omit<EventPayload<"chat.runState">, "runId">;

/** A conversation's last known message, truncated once on the way in. */
export interface ConversationPreview {
  readonly text: string;
  readonly ts: number;
}

export interface AppState {
  readonly connection: ConnectionStatus;
  readonly boot: "idle" | "loading" | "ready" | "failed";
  readonly info: AppInfo | null;
  readonly bots: Bot[];
  readonly conversations: Conversation[];
  readonly activeConversationId: string | null;
  readonly messages: Message[];
  readonly messagesLoading: boolean;
  /** Cursor for the page *before* `messages`; null means the server has nothing older. */
  readonly messagesCursor: string | null;
  readonly messagesLoadingOlder: boolean;
  /**
   * Last message per conversation, for the sidebar. Only the active conversation is accurate:
   * filling the rest would mean one request per row, so those rows say so instead.
   */
  readonly previews: Record<string, ConversationPreview>;
  readonly newChatOpen: boolean;
  readonly plans: Record<string, Plan>;
  readonly approvals: Record<string, Approval>;
  readonly proposals: Record<string, MemoryProposal>;
  readonly grants: Record<string, Grant[]>;
  readonly grantsLoading: boolean;
  readonly grantsVersion: Record<string, number>;
  readonly audit: AuditItem[];
  readonly auditCursor: string | null;
  readonly auditLoading: boolean;
  readonly auditLoaded: boolean;
  readonly runs: Record<string, RunView>;
  readonly settings: SettingsView | null;
  readonly settingsOpen: boolean;
  readonly settingsBusy: boolean;
  readonly settingsTest: ModelTestResult | null;
  readonly error: string | null;
}

const initialState: AppState = {
  connection: "connecting",
  boot: "idle",
  info: null,
  bots: [],
  conversations: [],
  activeConversationId: null,
  messages: [],
  messagesLoading: false,
  messagesCursor: null,
  messagesLoadingOlder: false,
  previews: {},
  newChatOpen: false,
  plans: {},
  approvals: {},
  proposals: {},
  grants: {},
  grantsLoading: false,
  grantsVersion: {},
  audit: [],
  auditCursor: null,
  auditLoading: false,
  auditLoaded: false,
  runs: {},
  settings: null,
  settingsOpen: false,
  settingsBusy: false,
  settingsTest: null,
  error: null,
};

let state: AppState = initialState;

const listeners = new Set<() => void>();

function set(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getState(): AppState {
  return state;
}

/**
 * Selectors must return a stable reference (a record from state, a primitive, or null):
 * returning a freshly allocated object would make `useSyncExternalStore` loop forever.
 */
export function useStore<T>(selector: (current: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

const TERMINAL_RUN = new Set(["done", "failed", "aborted"]);

export function isRunTerminal(status: string): boolean {
  return TERMINAL_RUN.has(status);
}

/* ---------------------------------------------------------------- lifecycle */

let started = false;
let bootstrapping = false;
let resyncing = false;
let messageLoadToken = 0;
let olderLoadToken = 0;
let grantsLoadToken = 0;
let clientMessageSeq = 0;
const finalRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function start(): void {
  if (started) return;
  started = true;
  connectPeer({
    onStatus(status) {
      set({ connection: status });
      // First contact (or a retry after a failed bootstrap) seeds the whole view.
      if (status === "online" && state.boot !== "ready") void bootstrap();
    },
    onEvent: handleEvent,
    onResyncNeeded() {
      void resync();
    },
  });
}

async function bootstrap(): Promise<void> {
  if (bootstrapping) return;
  bootstrapping = true;
  set({ boot: "loading", error: null });
  try {
    const [info, bots, conversations] = await Promise.all([
      rpc("app.getInfo", {}),
      rpc("bots.list", {}),
      rpc("conversations.list", {}),
    ]);
    // A fresh install has nothing to open; create the demo group instead of showing an
    // empty shell that can never recover without a reload.
    const list =
      conversations.length > 0 ? conversations : [await rpc("conversations.open", { kind: "group" })];
    const activeConversationId = state.activeConversationId ?? list[0]?.id ?? null;
    set({ info, bots, conversations: list, activeConversationId, boot: "ready" });

    const tasks: Promise<void>[] = [loadApprovals()];
    if (activeConversationId !== null) {
      tasks.push(
        loadMessages(activeConversationId, "replace"),
        loadLatestPlan(activeConversationId),
      );
    }
    await Promise.all(tasks);
  } catch (error) {
    set({ boot: "failed" });
    fail(error);
  } finally {
    bootstrapping = false;
  }
}

/* ------------------------------------------------------------------- loading */

/** One screenful plus a bit. Small enough to be fast, large enough not to chain on every scroll. */
const MESSAGE_PAGE_SIZE = 80;

/** Sidebar preview width, in characters. Truncated here so every reader gets the same string. */
const PREVIEW_CHARS = 30;

/**
 * The state patch for a conversation's preview, or null when nothing moved. Kept separate so a
 * streaming delta can update the message list and the sidebar in the *same* `set` — two `set`
 * calls per token would double the re-renders of the whole tree.
 */
function previewPatch(
  conversationId: string,
  message: Message | undefined,
): { readonly previews: Record<string, ConversationPreview> } | null {
  if (message === undefined) return null;
  const current = state.previews[conversationId];
  // A refresh of an older page must never walk the preview backwards.
  if (current !== undefined && current.ts > message.createdAt) return null;
  const text = shorten(previewText(message.content), PREVIEW_CHARS);
  if (current !== undefined && current.ts === message.createdAt && current.text === text) {
    return null;
  }
  return { previews: { ...state.previews, [conversationId]: { text, ts: message.createdAt } } };
}

/**
 * Older pages are older than everything already on screen, so they go in front. The id filter is
 * belt-and-braces: a page boundary that moved while we were reading can overlap the current head.
 */
function prependOlder(local: Message[], incoming: Message[]): Message[] {
  if (incoming.length === 0) return local;
  const known = new Set(local.map((message) => message.id));
  const fresh = incoming.filter((message) => !known.has(message.id));
  return fresh.length === 0 ? local : [...fresh, ...local];
}

/**
 * One page of messages. `older` prepends the page before `messagesCursor` and never touches the
 * tail; `replace` reseeds the list, `merge` reseeds it while keeping an in-flight stream's rows.
 * Exported because the chat column owns *when* to page (it is the only place that knows where
 * the reader is scrolled); the guard below keeps a stale caller from hijacking a newer load.
 */
export async function loadMessages(
  conversationId: string,
  mode: "replace" | "merge" | "older",
): Promise<void> {
  // Only the active conversation owns the message list; a late call for a previous one must
  // not take over the load token and cancel the current conversation's fetch.
  if (state.activeConversationId !== conversationId) return;

  if (mode === "older") {
    const cursor = state.messagesCursor;
    // `nextCursor === null` is the server telling us we are at the beginning. Re-asking would
    // spin forever at the top of a fully loaded conversation.
    if (cursor === null || state.messagesLoadingOlder) return;
    const token = ++olderLoadToken;
    set({ messagesLoadingOlder: true });
    try {
      const page = await rpc("conversations.messages", {
        conversationId,
        cursor,
        limit: MESSAGE_PAGE_SIZE,
      });
      if (token !== olderLoadToken) return;
      if (state.activeConversationId !== conversationId) {
        set({ messagesLoadingOlder: false });
        return;
      }
      set({
        messages: prependOlder(state.messages, page.messages),
        messagesCursor: page.nextCursor,
        messagesLoadingOlder: false,
      });
    } catch (error) {
      if (token === olderLoadToken) set({ messagesLoadingOlder: false });
      fail(error);
    }
    return;
  }

  const token = ++messageLoadToken;
  set({ messagesLoading: true });
  try {
    const page = await rpc("conversations.messages", {
      conversationId,
      limit: MESSAGE_PAGE_SIZE,
    });
    if (token !== messageLoadToken) return;
    if (state.activeConversationId !== conversationId) {
      set({ messagesLoading: false });
      return;
    }
    const messages = mode === "merge" ? mergeStreaming(state.messages, page.messages) : page.messages;
    const newest = messages.length === 0 ? undefined : messages[messages.length - 1];
    const preview = previewPatch(conversationId, newest);
    set({
      messages,
      messagesLoading: false,
      messagesCursor: page.nextCursor,
      ...(preview === null ? {} : preview),
    });
  } catch (error) {
    if (token === messageLoadToken) set({ messagesLoading: false });
    fail(error);
  }
}

/**
 * A refresh can race the tail of a live stream: keep bot messages that were created from
 * `chat.delta` but are not in the server page yet, as long as their run is still open. For a
 * message both sides know, a longer local text wins until the run ends — a page read in the
 * middle of a stream can otherwise look shorter than what the user already saw.
 */
function mergeStreaming(local: Message[], incoming: Message[]): Message[] {
  const localById = new Map(local.map((message) => [message.id, message]));
  const merged = incoming.map((serverMessage): Message => {
    const localMessage = localById.get(serverMessage.id);
    if (
      localMessage !== undefined &&
      localMessage.content.kind === "text" &&
      serverMessage.content.kind === "text" &&
      localMessage.content.text.length > serverMessage.content.text.length &&
      serverMessage.runId !== null &&
      !isRunTerminal(state.runs[serverMessage.runId]?.status ?? "")
    ) {
      return {
        ...serverMessage,
        content: { kind: "text", text: localMessage.content.text },
      };
    }
    return serverMessage;
  });
  const incomingIds = new Set(merged.map((message) => message.id));
  const extras = local.filter(
    (message) =>
      !incomingIds.has(message.id) &&
      message.role === "bot" &&
      message.runId !== null &&
      !isRunTerminal(state.runs[message.runId]?.status ?? ""),
  );
  return extras.length === 0 ? merged : [...merged, ...extras];
}

async function loadLatestPlan(conversationId: string): Promise<void> {
  const plan = await rpc("plans.latest", { conversationId });
  if (plan !== null) putPlan(plan);
}

async function loadApprovals(): Promise<void> {
  const list = await rpc("approvals.list", { status: "all" });
  const approvals: Record<string, Approval> = {};
  for (const approval of list) approvals[approval.id] = approval;
  set({ approvals });
}

function putPlan(plan: Plan): void {
  set({ plans: { ...state.plans, [plan.id]: plan } });
}

function scheduleFinalRefresh(conversationId: string): void {
  const existing = finalRefreshTimers.get(conversationId);
  if (existing !== undefined) clearTimeout(existing);
  const timer = setTimeout(() => {
    finalRefreshTimers.delete(conversationId);
    if (state.activeConversationId === conversationId) void loadMessages(conversationId, "replace");
  }, 350);
  finalRefreshTimers.set(conversationId, timer);
}

/**
 * `resume_unavailable` means the event cursor is gone, so incremental state cannot be trusted.
 * Drop the message cache first (a stale streamed message must not survive the reload), then
 * re-fetch the three authoritative views the protocol exposes.
 */
async function resync(): Promise<void> {
  if (resyncing) return;
  resyncing = true;
  const conversationId = state.activeConversationId;
  olderLoadToken += 1;
  set({
    messages: [],
    messagesLoading: conversationId !== null,
    messagesCursor: null,
    messagesLoadingOlder: false,
    error: null,
  });
  try {
    const tasks: Promise<void>[] = [loadApprovals()];
    if (conversationId !== null) {
      tasks.push(
        loadMessages(conversationId, "replace"),
        loadLatestPlan(conversationId),
      );
    }
    await Promise.all(tasks);
  } catch (error) {
    fail(error);
  } finally {
    resyncing = false;
  }
}

/* ------------------------------------------------------------------- actions */

export async function selectConversation(conversationId: string): Promise<void> {
  if (conversationId === state.activeConversationId) return;
  // A paged read that lands after the switch belongs to the conversation we just left.
  olderLoadToken += 1;
  set({
    activeConversationId: conversationId,
    messages: [],
    messagesLoading: true,
    messagesCursor: null,
    messagesLoadingOlder: false,
    error: null,
  });
  try {
    await Promise.all([loadMessages(conversationId, "replace"), loadLatestPlan(conversationId)]);
  } catch (error) {
    fail(error);
  }
}

export async function sendMessage(text: string): Promise<void> {
  const conversationId = state.activeConversationId;
  const trimmed = text.trim();
  if (conversationId === null || trimmed.length === 0) return;
  clientMessageSeq += 1;
  const clientMsgId = `web_${Date.now().toString(36)}_${clientMessageSeq}`;
  try {
    const pending = rpc("chat.send", { conversationId, text: trimmed, clientMsgId });
    // A turn can stay open behind a plan and an approval, but the user message is persisted
    // before the run starts — fetch once early so the composer does not feel dead.
    setTimeout(() => {
      if (state.activeConversationId === conversationId) void loadMessages(conversationId, "merge");
    }, 350);
    const { runIds } = await pending;
    const queued: Record<string, RunView> = { ...state.runs };
    for (const runId of runIds) {
      // `chat.runState` may already have advanced the run while this call was open.
      if (queued[runId] === undefined) queued[runId] = { status: "queued", activity: null };
    }
    set({ runs: queued });
    // The user may have switched conversations while the request was in flight; a refresh
    // for an inactive conversation would cancel the active one's load.
    if (state.activeConversationId === conversationId) {
      await loadMessages(conversationId, "merge");
    }
  } catch (error) {
    fail(error);
  }
}

export async function resolveApproval(
  approvalId: string,
  decision: ApprovalDecision,
): Promise<void> {
  try {
    await rpc("approvals.resolve", { approvalId, decision });
    const current = state.approvals[approvalId];
    if (current === undefined) return;
    // Optimistic patch for responsiveness; `approvals.changed` is authoritative and lands
    // with the server's real decidedAt.
    set({
      approvals: {
        ...state.approvals,
        [approvalId]: {
          ...current,
          status: decision === "deny" ? "denied" : "allowed",
          decision,
          decidedAt: Date.now(),
        },
      },
    });
  } catch (error) {
    fail(error);
  }
}

export async function resolvePlan(
  planId: string,
  action: "start" | "start_relaxed" | "modify",
  patch?: PlanPatch,
): Promise<void> {
  try {
    const plan = await rpc("plans.resolve", { planId, action, patch });
    putPlan(plan);
  } catch (error) {
    fail(error);
  }
}

export async function takeOverStep(
  planId: string,
  stepId: string,
  action: "human_will_do" | "skip" | "abandon",
): Promise<void> {
  try {
    const plan = await rpc("steps.takeOver", { planId, stepId, action });
    putPlan(plan);
  } catch (error) {
    fail(error);
  }
}

export async function resolveMemoryProposal(
  proposalId: string,
  action: "accept" | "reject",
): Promise<void> {
  try {
    await rpc("memory.resolve", { proposalId, action });
    const current = state.proposals[proposalId];
    if (current === undefined) return;
    set({
      proposals: {
        ...state.proposals,
        [proposalId]: { ...current, status: action === "accept" ? "accepted" : "rejected" },
      },
    });
  } catch (error) {
    fail(error);
  }
}

export async function loadGrants(botId: string): Promise<void> {
  const token = ++grantsLoadToken;
  set({ grantsLoading: true });
  try {
    const list = await rpc("grants.list", { botId, includeRevoked: false });
    if (token !== grantsLoadToken) return;
    set({ grants: { ...state.grants, [botId]: list }, grantsLoading: false });
  } catch (error) {
    if (token === grantsLoadToken) set({ grantsLoading: false });
    fail(error);
  }
}

export async function revokeGrant(botId: string, grantId: string): Promise<void> {
  try {
    await rpc("grants.revoke", { grantId });
    const list = state.grants[botId];
    if (list === undefined) return;
    set({
      grants: {
        ...state.grants,
        [botId]: list.map((grant) =>
          grant.id === grantId ? { ...grant, revokedAt: Date.now() } : grant,
        ),
      },
    });
  } catch (error) {
    fail(error);
  }
}

export async function loadAudit(reset: boolean): Promise<void> {
  if (state.auditLoading) return;
  if (!reset && state.auditLoaded && state.auditCursor === null) return;
  set({ auditLoading: true });
  try {
    const page = await rpc("audit.list", {
      limit: 50,
      cursor: reset ? undefined : state.auditCursor ?? undefined,
    });
    if (reset) {
      set({
        audit: page.items,
        auditCursor: page.nextCursor,
        auditLoading: false,
        auditLoaded: true,
      });
      return;
    }
    const seen = new Set(state.audit.map((item) => item.id));
    const fresh = page.items.filter((item) => !seen.has(item.id));
    set({
      audit: [...state.audit, ...fresh],
      auditCursor: page.nextCursor,
      auditLoading: false,
      auditLoaded: true,
    });
  } catch (error) {
    set({ auditLoading: false });
    fail(error);
  }
}

export function dismissError(): void {
  set({ error: null });
}

function fail(error: unknown): void {
  set({ error: describeRpcError(error) });
}

/* ------------------------------------------------- conversations & contracts */

export interface NewConversationInput {
  readonly kind: Conversation["kind"];
  /** Groups may name themselves; a direct chat is named after the bot by the server. */
  readonly title?: string;
  readonly members?: readonly string[];
}

/**
 * A mutation the dialog renders inline instead of throwing. A failed create is a form error,
 * not a toast: the dialog stays open with the reason next to the fields that caused it.
 */
export type ConversationOutcome =
  | { readonly ok: true; readonly conversation: Conversation }
  | { readonly ok: false; readonly message: string };

function upsertConversation(conversation: Conversation): void {
  const index = state.conversations.findIndex((existing) => existing.id === conversation.id);
  if (index === -1) {
    set({ conversations: [...state.conversations, conversation] });
    return;
  }
  const next = state.conversations.slice();
  next[index] = conversation;
  set({ conversations: next });
}

export function openNewChat(): void {
  set({ newChatOpen: true });
}

export function closeNewChat(): void {
  set({ newChatOpen: false });
}

/**
 * Create, adopt, switch. The list is updated before the switch so the new conversation is
 * already there when the chat column looks it up; the broadcast that follows is idempotent.
 */
export async function createConversation(
  input: NewConversationInput,
): Promise<ConversationOutcome> {
  try {
    const conversation = await rpc("conversations.create", {
      kind: input.kind,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.members === undefined ? {} : { members: [...input.members] }),
    });
    upsertConversation(conversation);
    set({ newChatOpen: false });
    await selectConversation(conversation.id);
    return { ok: true, conversation };
  } catch (error) {
    return { ok: false, message: describeRpcError(error) };
  }
}

/** No UI entry yet; the action exists so a rename anywhere else lands in the same upsert. */
export async function renameConversation(
  conversationId: string,
  title: string,
): Promise<ConversationOutcome> {
  try {
    const conversation = await rpc("conversations.rename", { id: conversationId, title });
    upsertConversation(conversation);
    return { ok: true, conversation };
  } catch (error) {
    return { ok: false, message: describeRpcError(error) };
  }
}

/* -------------------------------------------------------------------- events */

function conversationForRun(runId: string): string | null {
  for (const message of state.messages) {
    if (message.runId === runId) return message.conversationId;
  }
  for (const plan of Object.values(state.plans)) {
    if (plan.steps.some((step) => step.runId === runId)) return plan.conversationId;
  }
  for (const approval of Object.values(state.approvals)) {
    if (approval.runId === runId) return approval.conversationId ?? state.activeConversationId;
  }
  return state.activeConversationId;
}

/**
 * `chat.delta` carries no author or conversation, so the identity comes from the message the
 * server already created. If that message has not reached us yet, a placeholder is appended
 * from the delta itself rather than dropping the stream on the floor.
 */
function applyDelta(data: EventPayload<"chat.delta">): void {
  const { runId, messageId, text } = data;
  let index = state.messages.findIndex((message) => message.id === messageId);
  if (index === -1) {
    // Fall back to the last bot text message of this run when the ids disagree.
    for (let cursor = state.messages.length - 1; cursor >= 0; cursor -= 1) {
      const candidate = state.messages[cursor];
      if (
        candidate !== undefined &&
        candidate.runId === runId &&
        candidate.role === "bot" &&
        candidate.content.kind === "text"
      ) {
        index = cursor;
        break;
      }
    }
  }

  if (index === -1) {
    const conversationId = conversationForRun(runId);
    if (conversationId === null || conversationId !== state.activeConversationId) return;
    const placeholder: Message = {
      id: messageId,
      conversationId,
      runId,
      role: "bot",
      authorId: null,
      content: { kind: "text", text },
      createdAt: Date.now(),
    };
    const preview = previewPatch(conversationId, placeholder);
    set({ messages: [...state.messages, placeholder], ...(preview === null ? {} : preview) });
    return;
  }

  const target = state.messages[index];
  if (target === undefined || target.content.kind !== "text") return;
  const updated: Message = {
    ...target,
    content: { kind: "text", text: target.content.text + text },
  };
  const messages = state.messages.slice();
  messages[index] = updated;
  const preview = previewPatch(target.conversationId, updated);
  set({ messages, ...(preview === null ? {} : preview) });
}

function handleEvent(event: string, payload: unknown): void {
  switch (event) {
    case "chat.delta": {
      const parsed = Events["chat.delta"].safeParse(payload);
      if (parsed.success) applyDelta(parsed.data);
      return;
    }
    case "chat.runState": {
      const parsed = Events["chat.runState"].safeParse(payload);
      if (!parsed.success) return;
      const { runId, status, activity } = parsed.data;
      set({ runs: { ...state.runs, [runId]: { status, activity } } });
      if (isRunTerminal(status)) {
        const conversationId = conversationForRun(runId);
        if (conversationId !== null) scheduleFinalRefresh(conversationId);
      }
      return;
    }
    case "approvals.changed": {
      const parsed = Events["approvals.changed"].safeParse(payload);
      if (!parsed.success) return;
      const { approval } = parsed.data;
      set({ approvals: { ...state.approvals, [approval.id]: approval } });
      return;
    }
    case "plan.updated": {
      const parsed = Events["plan.updated"].safeParse(payload);
      if (!parsed.success) return;
      putPlan(parsed.data.plan);
      return;
    }
    case "grants.changed": {
      const parsed = Events["grants.changed"].safeParse(payload);
      if (!parsed.success) return;
      const { botId } = parsed.data;
      set({
        grantsVersion: {
          ...state.grantsVersion,
          [botId]: (state.grantsVersion[botId] ?? 0) + 1,
        },
      });
      return;
    }
    case "audit.appended": {
      const parsed = Events["audit.appended"].safeParse(payload);
      if (!parsed.success) return;
      const { item } = parsed.data;
      if (state.audit.some((existing) => existing.id === item.id)) return;
      set({ audit: [item, ...state.audit].slice(0, 400) });
      return;
    }
    case "memory.proposed": {
      const parsed = Events["memory.proposed"].safeParse(payload);
      if (!parsed.success) return;
      const { proposal } = parsed.data;
      set({ proposals: { ...state.proposals, [proposal.id]: proposal } });
      return;
    }
    case "settings.changed": {
      const parsed = Events["settings.changed"].safeParse(payload);
      if (!parsed.success) return;
      applySettings(parsed.data.settings);
      return;
    }
    case "conversations.changed": {
      // Fired for a create anywhere in the app, and for renames: upsert (append or replace) so a
      // client that missed the RPC result still converges without a reload.
      const parsed = Events["conversations.changed"].safeParse(payload);
      if (!parsed.success) return;
      upsertConversation(parsed.data.conversation);
      return;
    }
    default:
      return;
  }
}

/* ---------------------------------------------------------------- settings */

/**
 * Settings live next to `info` because the sidebar reads its model line from `info`. Keeping the
 * two in sync here means a save and a broadcast touch exactly one place.
 */
function applySettings(settings: SettingsView): void {
  const info = state.info;
  set({
    settings,
    info:
      info === null
        ? info
        : {
            ...info,
            model: {
              provider: settings.model.provider,
              name: settings.model.model,
              configured: settings.model.configured,
            },
          },
  });
}

export function openSettings(): void {
  set({ settingsOpen: true, settingsTest: null });
  if (state.settings === null) void loadSettings();
}

export function closeSettings(): void {
  set({ settingsOpen: false, settingsTest: null });
}

export async function loadSettings(): Promise<void> {
  try {
    applySettings(await rpc("settings.get", {}));
  } catch (error) {
    set({ error: describeRpcError(error) });
  }
}

export async function saveSettings(patch: SettingsPatch): Promise<boolean> {
  set({ settingsBusy: true });
  try {
    applySettings(await rpc("settings.update", patch));
    set({ settingsBusy: false, settingsTest: null });
    return true;
  } catch (error) {
    set({ settingsBusy: false, error: describeRpcError(error) });
    return false;
  }
}

export async function testModelSettings(): Promise<void> {
  set({ settingsBusy: true, settingsTest: null });
  try {
    const result = await rpc("settings.testModel", {});
    set({ settingsTest: result, settingsBusy: false });
  } catch (error) {
    set({
      settingsBusy: false,
      settingsTest: { ok: false, latencyMs: 0, message: describeRpcError(error) },
    });
  }
}

