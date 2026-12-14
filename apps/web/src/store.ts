import type {
  Approval,
  ApprovalDecision,
  Bot,
  Conversation,
  EventPayload,
  GrantCategory,
  Job,
  Message,
  Plan,
  PlanPatch,
} from "@botcrew/protocol";
import { Events } from "@botcrew/protocol";
import { describeRpcError, previewText, shorten } from "./format.ts";
import { connectPeer, rpc } from "./peer.ts";
import { state, set, fail, isRunTerminal, type ConversationPreview, type RunView } from "./state/core.ts";
export { getState, useStore, isRunTerminal, type AppState, type ConversationPreview, type RunView } from "./state/core.ts";
import { loadUsage, scheduleUsageRefresh, applySettings } from "./state/settings.ts";
export * from "./state/settings.ts";
import { loadProjects, loadTemplates } from "./state/projects.ts";
export * from "./state/projects.ts";
import { loadNotifications } from "./state/activity.ts";
export * from "./state/activity.ts";
import { loadArtifacts } from "./state/artifacts.ts";
export * from "./state/artifacts.ts";
import { loadSchedules } from "./state/schedules.ts";
export * from "./state/schedules.ts";

/* ---------------------------------------------------------------- lifecycle */

let started = false;
let bootstrapping = false;
let resyncing = false;
let messageLoadToken = 0;
let olderLoadToken = 0;
let jobsLoadToken = 0;
let jobsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let clientMessageSeq = 0;
const finalRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Plans whose one-shot `plans.get` is in flight; prevents a remount loop while it loads. */
const loadingPlans = new Set<string>();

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

    const tasks: Promise<void>[] = [
      loadApprovals(),
      loadJobs(),
      loadProjects(),
      loadTemplates(),
      loadNotifications(),
      loadSchedules(),
      loadUsage(),
    ];
    if (activeConversationId !== null) {
      tasks.push(
        loadMessages(activeConversationId, "replace"),
        loadLatestPlan(activeConversationId),
        loadArtifacts(activeConversationId),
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

/**
 * A card that survived a reload only knows its plan id. Fetch it once on mount; without this,
 * every plan except the newest rendered "计划数据尚未加载" forever.
 */
export async function ensurePlan(planId: string): Promise<void> {
  if (state.plans[planId] !== undefined || loadingPlans.has(planId)) return;
  loadingPlans.add(planId);
  try {
    const plan = await rpc("plans.get", { planId });
    if (plan !== null) putPlan(plan);
  } catch (error) {
    fail(error);
  } finally {
    loadingPlans.delete(planId);
  }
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
    const tasks: Promise<void>[] = [
      loadApprovals(),
      loadJobs(),
      loadProjects(),
      loadTemplates(),
      loadNotifications(),
      loadSchedules(),
      loadUsage(),
    ];
    if (conversationId !== null) {
      tasks.push(
        loadMessages(conversationId, "replace"),
        loadLatestPlan(conversationId),
        loadArtifacts(conversationId),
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
  if (conversationId === state.activeConversationId) {
    closeMobileDrawers();
    return;
  }
  // A paged read that lands after the switch belongs to the conversation we just left.
  olderLoadToken += 1;
  set({
    activeConversationId: conversationId,
    mobileSidebarOpen: false,
    mobilePanelOpen: false,
    messages: [],
    messagesLoading: true,
    messagesCursor: null,
    messagesLoadingOlder: false,
    artifacts: [],
    artifactsLoading: true,
    error: null,
  });
  try {
    await Promise.all([
      loadMessages(conversationId, "replace"),
      loadLatestPlan(conversationId),
      loadArtifacts(conversationId),
    ]);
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

/** Stop a run. The server aborts the model loop and the tool signal, then the plan blocks. */
export async function abortRun(runId: string): Promise<void> {
  try {
    await rpc("chat.abort", { runId });
  } catch (error) {
    fail(error);
  }
}

export async function resolveApproval(
  approvalId: string,
  decision: ApprovalDecision,
): Promise<void> {  try {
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
  autoApproveScopes?: GrantCategory[],
): Promise<void> {
  try {
    const plan = await rpc("plans.resolve", {
      planId,
      action,
      ...(patch === undefined ? {} : { patch }),
      ...(autoApproveScopes === undefined ? {} : { autoApproveScopes }),
    });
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

/** Manual retry: the server bumps retrySeq, so this creates a new run, not a no-op. */
export async function retryStep(planId: string, stepId: string): Promise<void> {
  try {
    const plan = await rpc("steps.retry", { planId, stepId });
    putPlan(plan);
  } catch (error) {
    fail(error);
  }
}

export function dismissError(): void {
  set({ error: null });
}

/* -------------------------------------------------------------------- jobs */

export async function loadJobs(): Promise<void> {
  const token = ++jobsLoadToken;
  set({ jobsLoading: true });
  try {
    const list = await rpc("jobs.list", { limit: 50, offset: 0 });
    if (token !== jobsLoadToken) return;
    set({ jobs: list, jobsLoading: false });
    void loadNotifications();
  } catch (error) {
    if (token === jobsLoadToken) set({ jobsLoading: false });
    fail(error);
  }
}

function scheduleJobsRefresh(): void {
  if (jobsRefreshTimer !== null) clearTimeout(jobsRefreshTimer);
  jobsRefreshTimer = setTimeout(() => {
    jobsRefreshTimer = null;
    void loadJobs();
  }, 300);
}

export function openNewJob(): void {
  set({ newJobOpen: true, newJobError: null });
  if (state.templates.length === 0) void loadTemplates();
}

export function closeNewJob(): void {
  set({ newJobOpen: false, newJobBusy: false, newJobError: null });
}

export type JobOutcome =
  | { readonly ok: true; readonly job: Job }
  | { readonly ok: false; readonly message: string };

/**
 * Create a job from a built-in template. The server builds the plan (no model), so this is the
 * shortest path from "I want a brief about X" to a plan card the user can confirm.
 */
export async function createJob(input: {
  templateId: string;
  topic: string;
  title?: string;
  projectId?: string | null;
}): Promise<JobOutcome> {
  set({ newJobBusy: true, newJobError: null });
  try {
    const result = await rpc("jobs.create", {
      templateId: input.templateId,
      topic: input.topic,
      ...(input.title === undefined || input.title.trim() === ""
        ? {}
        : { title: input.title }),
      ...(input.projectId === undefined || input.projectId === null
        ? {}
        : { projectId: input.projectId }),
    });
    putPlan(result.plan);
    const conversation = {
      id: result.job.conversationId,
      kind: "group" as const,
      title: result.job.title,
      createdAt: result.job.createdAt,
      members: [],
    };
    // A conversation event can arrive before the response and already contain the real members.
    if (!state.conversations.some(item => item.id === conversation.id)) upsertConversation(conversation);
    set({
      activeProjectId: result.job.projectId,
      newJobOpen: false,
      newJobBusy: false,
      newJobError: null,
      jobs: [result.job, ...state.jobs.filter((job) => job.id !== result.job.id)],
    });
    await selectConversation(result.job.conversationId);
    return { ok: true, job: result.job };
  } catch (error) {
    const message = describeRpcError(error);
    set({ newJobBusy: false, newJobError: message });
    return { ok: false, message };
  }
}

/* --------------------------------------------------------------- schedules */

export async function runScheduleNow(scheduleId: string): Promise<boolean> {
  try {
    const result = await rpc("schedules.runNow", { scheduleId });
    putPlan(result.plan);
    await loadJobs();
    await selectConversation(result.job.conversationId);
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

/* ------------------------------------------------------------------- bots */

export function openBotEditor(botId: string | null): void {
  set({ botDialogOpen: true, editingBotId: botId, botError: null });
}

export function closeBotEditor(): void {
  set({ botDialogOpen: false, editingBotId: null, botBusy: false, botError: null });
}

/** On small screens the sidebar and the right panel become mutually exclusive drawers. */
export function toggleMobileSidebar(): void {
  set({
    mobileSidebarOpen: !state.mobileSidebarOpen,
    mobilePanelOpen: false,
  });
}

export function toggleMobilePanel(): void {
  set({
    mobilePanelOpen: !state.mobilePanelOpen,
    mobileSidebarOpen: false,
  });
}

export function closeMobileDrawers(): void {
  set({ mobileSidebarOpen: false, mobilePanelOpen: false });
}

export async function saveBot(input: {
  botId?: string;
  name: string;
  role: Bot["role"];
  model: string;
  norms: string;
}): Promise<boolean> {
  set({ botBusy: true, botError: null });
  try {
    const bot =
      input.botId === undefined
        ? await rpc("bots.create", {
            name: input.name,
            role: input.role,
            model: input.model,
            norms: input.norms,
          })
        : await rpc("bots.update", {
            botId: input.botId,
            name: input.name,
            role: input.role,
            model: input.model,
            norms: input.norms,
          });
    set({
      bots: state.bots.some((candidate) => candidate.id === bot.id)
        ? state.bots.map((candidate) => (candidate.id === bot.id ? bot : candidate))
        : [...state.bots, bot],
      botDialogOpen: false,
      editingBotId: null,
      botBusy: false,
      botError: null,
    });
    return true;
  } catch (error) {
    set({ botBusy: false, botError: describeRpcError(error) });
    return false;
  }
}

export async function setBotArchived(botId: string, archived: boolean): Promise<void> {
  set({ botBusy: true, botError: null });
  try {
    const bot = await rpc("bots.archive", { botId, archived });
    set({
      bots: state.bots.map((candidate) => (candidate.id === bot.id ? bot : candidate)),
      botBusy: false,
    });
  } catch (error) {
    set({ botBusy: false, botError: describeRpcError(error) });
  }
}

/** Returns the absolute, signed read-only URL for a receipt, or null on failure. */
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

/**
 * A persisted message, from the server. Replaces the streaming placeholder when there is one
 * (chat.delta creates a row keyed by runId before the final message exists) and otherwise
 * inserts in timestamp order.
 */
function upsertMessage(message: Message): void {
  const preview = previewPatch(message.conversationId, message);
  if (message.conversationId !== state.activeConversationId) {
    if (preview !== null) set(preview);
    return;
  }

  const existing = state.messages.findIndex((candidate) => candidate.id === message.id);
  if (existing !== -1) {
    const next = state.messages.slice();
    next[existing] = message;
    set({ messages: next, ...(preview === null ? {} : preview) });
    return;
  }

  const placeholder =
    message.runId === null
      ? -1
      : state.messages.findIndex(
          (candidate) =>
            candidate.id === message.runId &&
            candidate.runId === message.runId &&
            candidate.content.kind === "text",
        );
  if (placeholder !== -1) {
    const next = state.messages.slice();
    next[placeholder] = message;
    set({ messages: next, ...(preview === null ? {} : preview) });
    return;
  }

  let index = state.messages.length;
  for (let cursor = state.messages.length - 1; cursor >= 0; cursor -= 1) {
    const candidate = state.messages[cursor];
    if (candidate !== undefined && candidate.createdAt <= message.createdAt) {
      index = cursor + 1;
      break;
    }
  }
  const next = state.messages.slice();
  next.splice(index, 0, message);
  set({ messages: next, ...(preview === null ? {} : preview) });
}

function handleEvent(event: string, payload: unknown): void {
  switch (event) {
    case "chat.delta": {
      const parsed = Events["chat.delta"].safeParse(payload);
      if (parsed.success) applyDelta(parsed.data);
      return;
    }
    case "message.created": {
      const parsed = Events["message.created"].safeParse(payload);
      if (parsed.success) upsertMessage(parsed.data.message);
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
      scheduleJobsRefresh();
      scheduleUsageRefresh();
      return;
    }
    case "notifications.changed": {
      const parsed = Events["notifications.changed"].safeParse(payload);
      if (!parsed.success) return;
      const notification = parsed.data.notification;
      set({
        notifications: [
          notification,
          ...state.notifications.filter((item) => item.id !== notification.id),
        ].slice(0, 50),
      });
      return;
    }
    case "jobs.changed": {
      const parsed = Events["jobs.changed"].safeParse(payload);
      if (!parsed.success) return;
      set({
        jobs: [
          parsed.data.job,
          ...state.jobs.filter((job) => job.id !== parsed.data.job.id),
        ],
      });
      return;
    }
    case "schedules.changed": {
      void loadSchedules();
      return;
    }
    case "bots.changed": {
      const parsed = Events["bots.changed"].safeParse(payload);
      if (!parsed.success) return;
      const bot = parsed.data.bot;
      set({
        bots: state.bots.some((candidate) => candidate.id === bot.id)
          ? state.bots.map((candidate) => (candidate.id === bot.id ? bot : candidate))
          : [...state.bots, bot],
      });
      return;
    }
    case "artifacts.changed": {
      const parsed = Events["artifacts.changed"].safeParse(payload);
      if (!parsed.success) return;
      if (parsed.data.conversationId === state.activeConversationId) {
        void loadArtifacts(parsed.data.conversationId);
      }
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
