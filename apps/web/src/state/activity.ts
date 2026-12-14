import { rpc } from "../peer.ts";
import { state, set, fail } from "./core.ts";

let grantsLoadToken = 0;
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

let memoriesLoadToken = 0;

export async function loadMemories(
  scope: "bot" | "group" | "project",
  ownerId: string,
): Promise<void> {
  const token = ++memoriesLoadToken;
  set({ memoriesLoading: true });
  try {
    const list = await rpc("memory.list", { scope, ownerId });
    if (token !== memoriesLoadToken) return;
    set({ memories: list, memoriesLoading: false });
  } catch (error) {
    if (token === memoriesLoadToken) set({ memoriesLoading: false });
    fail(error);
  }
}

export async function addMemory(input: {
  scope: "bot" | "group" | "project";
  ownerId: string;
  text: string;
  layer: "resident" | "reference";
  expiresAt: number | null;
}): Promise<boolean> {
  try {
    const item = await rpc("memory.add", input);
    set({ memories: [item, ...state.memories] });
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

export async function editMemory(
  id: string,
  patch: { text?: string; layer?: "resident" | "reference"; expiresAt?: number | null },
): Promise<boolean> {
  try {
    const item = await rpc("memory.update", { id, ...patch });
    set({ memories: state.memories.map((memory) => (memory.id === id ? item : memory)) });
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

export async function forgetMemory(id: string): Promise<void> {
  try {
    await rpc("memory.forget", { id });
    set({ memories: state.memories.filter((memory) => memory.id !== id) });
  } catch (error) {
    fail(error);
  }
}

export async function loadNotifications(): Promise<void> {
  try {
    const notifications = await rpc("notifications.list", { limit: 50, unreadOnly: false });
    set({ notifications });
  } catch {
    // Notifications are secondary; a failed poll must not surface a blocking error.
  }
}

export async function markNotificationRead(id: string): Promise<void> {
  try {
    const updated = await rpc("notifications.markRead", { id });
    set({
      notifications: state.notifications.map((notification) =>
        notification.id === id ? updated : notification,
      ),
    });
  } catch (error) {
    fail(error);
  }
}

export async function markAllNotificationsRead(): Promise<void> {
  try {
    await rpc("notifications.markAllRead", {});
    const now = Date.now();
    set({
      notifications: state.notifications.map((notification) => ({
        ...notification,
        readAt: notification.readAt ?? now,
      })),
    });
  } catch (error) {
    fail(error);
  }
}

export async function loadGrants(botId: string, includeRevoked = false): Promise<void> {
  const token = ++grantsLoadToken;
  set({ grantsLoading: true });
  try {
    const list = await rpc("grants.list", { botId, includeRevoked });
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
