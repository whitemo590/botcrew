import { useMemo } from "react";
import {
  botName,
  formatTime,
  grantCategoryLabel,
  stepOwnerLabel,
} from "../format.ts";
import { selectConversation, useStore } from "../store.ts";

interface TodoEntry {
  readonly key: string;
  readonly kind: "approval" | "step";
  readonly conversationId: string | null;
  readonly selectors: readonly string[];
  readonly title: string;
  readonly meta: string;
  readonly ts: number;
}

/**
 * Two kinds of unfinished business: approvals still pending and plan steps the engine could
 * not finish. Clicking an entry switches conversation if needed, then scrolls the card into
 * view and flashes it, so the list and the stream stay linked.
 */
export function TodoTab() {
  const approvals = useStore((state) => state.approvals);
  const plans = useStore((state) => state.plans);
  const bots = useStore((state) => state.bots);
  const activeConversationId = useStore((state) => state.activeConversationId);

  const entries = useMemo(() => {
    const items: TodoEntry[] = [];
    for (const approval of Object.values(approvals)) {
      if (approval.status !== "pending") continue;
      items.push({
        key: `approval:${approval.id}`,
        kind: "approval",
        conversationId: approval.conversationId,
        selectors: [`[data-approval-id="${approval.id}"]`],
        title: approval.question,
        meta: `${botName(bots, approval.botId)} · ${formatTime(approval.createdAt)} · ${grantCategoryLabel(approval.category)}`,
        ts: approval.createdAt,
      });
    }
    for (const plan of Object.values(plans)) {
      for (const step of plan.steps) {
        if (step.state !== "blocked") continue;
        items.push({
          key: `step:${plan.id}:${step.id}`,
          kind: "step",
          conversationId: plan.conversationId,
          selectors: [
            `[data-handoff-for="${plan.id}:${step.id}"]`,
            `[data-plan-id="${plan.id}"]`,
          ],
          title: step.title,
          meta: `${stepOwnerLabel(step.owner, bots)} · ${formatTime(plan.createdAt)}`,
          ts: plan.createdAt,
        });
      }
    }
    items.sort((left, right) => right.ts - left.ts);
    return items;
  }, [approvals, plans, bots]);

  async function focusEntry(entry: TodoEntry): Promise<void> {
    if (entry.conversationId !== null && entry.conversationId !== activeConversationId) {
      await selectConversation(entry.conversationId);
    }
    // The conversation switch fetches messages asynchronously, so retry the lookup a few
    // times instead of assuming the card is on screen after a fixed delay.
    const reveal = (attemptsLeft: number): void => {
      for (const selector of entry.selectors) {
        const element = document.querySelector(selector);
        if (!(element instanceof HTMLElement)) continue;
        element.scrollIntoView({ behavior: "smooth", block: "center" });
        element.classList.add("flash");
        setTimeout(() => element.classList.remove("flash"), 1300);
        return;
      }
      if (attemptsLeft > 0) setTimeout(() => reveal(attemptsLeft - 1), 350);
    };
    setTimeout(() => reveal(4), 250);
  }

  if (entries.length === 0) {
    return (
      <div className="tab-pane">
        <p className="empty-hint">暂无待办。待审批的操作和受阻的步骤会出现在这里。</p>
      </div>
    );
  }

  return (
    <div className="tab-pane">
      <ul className="todo-list">
        {entries.map((entry) => (
          <li key={entry.key}>
            <button
              type="button"
              className="todo-item"
              onClick={() => {
                void focusEntry(entry);
              }}
            >
              <span
                className={
                  entry.kind === "approval"
                    ? "badge badge-todo badge-todo-approval"
                    : "badge badge-todo badge-todo-step"
                }
              >
                {entry.kind === "approval" ? "待审批" : "受阻"}
              </span>
              <span className="todo-title">{entry.title}</span>
              <span className="todo-meta">{entry.meta}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
