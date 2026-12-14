import type {
  AppInfo,
  ApiKey,
  Approval,
  Artifact,
  ArtifactRead,
  AuditItem,
  Bot,
  Conversation,
  EventPayload,
  Grant,
  Job,
  JobReceipt,
  McpServer,
  McpToolInfo,
  MemoryItem,
  MemoryProposal,
  Message,
  ModelTestResult,
  Notification,
  Plan,
  Project,
  Schedule,
  SettingsView,
  SkillContent,
  SkillInfo,
  Template,
  UsageSummary,
} from "@botcrew/protocol";
import { useSyncExternalStore } from "react";
import type { ConnectionStatus } from "../peer.ts";
import { describeRpcError } from "../format.ts";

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
  readonly jobs: Job[];
  readonly jobsLoading: boolean;
  readonly projects: Project[];
  readonly projectsLoading: boolean;
  readonly activeProjectId: string | null;
  readonly templates: Template[];
  readonly newJobOpen: boolean;
  readonly newJobBusy: boolean;
  readonly newJobError: string | null;
  readonly receiptJobId: string | null;
  readonly receipt: JobReceipt | null;
  readonly receiptLoading: boolean;
  readonly schedules: Schedule[];
  readonly schedulesLoading: boolean;
  readonly usage: UsageSummary | null;
  readonly skills: SkillInfo[];
  readonly skillTexts: Record<string, SkillContent>;
  readonly skillsLoading: boolean;
  readonly mcpServers: McpServer[];
  readonly mcpTools: Record<string, McpToolInfo[]>;
  readonly mcpLoading: boolean;
  readonly apiKeys: ApiKey[];
  readonly botDialogOpen: boolean;
  readonly editingBotId: string | null;
  readonly botBusy: boolean;
  readonly botError: string | null;
  readonly mobileSidebarOpen: boolean;
  readonly mobilePanelOpen: boolean;
  readonly plans: Record<string, Plan>;
  readonly approvals: Record<string, Approval>;
  readonly proposals: Record<string, MemoryProposal>;
  readonly memories: MemoryItem[];
  readonly memoriesLoading: boolean;
  readonly notifications: Notification[];
  readonly grants: Record<string, Grant[]>;
  readonly grantsLoading: boolean;
  readonly grantsVersion: Record<string, number>;
  readonly audit: AuditItem[];
  readonly auditCursor: string | null;
  readonly auditLoading: boolean;
  readonly auditLoaded: boolean;
  readonly artifacts: Artifact[];
  readonly artifactsLoading: boolean;
  readonly previewArtifactId: string | null;
  readonly previewArtifact: ArtifactRead | null;
  readonly previewLoading: boolean;
  readonly runs: Record<string, RunView>;
  readonly settings: SettingsView | null;
  readonly settingsPage: "模型" | "运行" | "项目" | "高级";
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
  jobs: [],
  jobsLoading: false,
  projects: [],
  projectsLoading: false,
  activeProjectId: null,
  templates: [],
  newJobOpen: false,
  newJobBusy: false,
  newJobError: null,
  receiptJobId: null,
  receipt: null,
  receiptLoading: false,
  schedules: [],
  schedulesLoading: false,
  usage: null,
  skills: [],
  skillTexts: {},
  skillsLoading: false,
  mcpServers: [],
  mcpTools: {},
  mcpLoading: false,
  apiKeys: [],
  botDialogOpen: false,
  editingBotId: null,
  botBusy: false,
  botError: null,
  mobileSidebarOpen: false,
  mobilePanelOpen: false,
  plans: {},
  approvals: {},
  proposals: {},
  memories: [],
  memoriesLoading: false,
  notifications: [],
  grants: {},
  grantsLoading: false,
  grantsVersion: {},
  audit: [],
  auditCursor: null,
  auditLoading: false,
  auditLoaded: false,
  artifacts: [],
  artifactsLoading: false,
  previewArtifactId: null,
  previewArtifact: null,
  previewLoading: false,
  runs: {},
  settings: null,
  settingsPage: "模型",
  settingsOpen: false,
  settingsBusy: false,
  settingsTest: null,
  error: null,
};

export let state: AppState = initialState;

const listeners = new Set<() => void>();

export function set(patch: Partial<AppState>): void {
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

export function fail(error: unknown): void {
  set({ error: describeRpcError(error) });
}
