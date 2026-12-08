import { memo } from "react";
import type { Message } from "@botcrew/protocol";
import { formatTime, roleLabel } from "../format.ts";
import { isRunTerminal, useStore } from "../store.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { BotAvatar, UserAvatar } from "./BotAvatar.tsx";
import { HandoffCard } from "./HandoffCard.tsx";
import { MemoryCard } from "./MemoryCard.tsx";
import { PlanCard } from "./PlanCard.tsx";
import { ToolCallRow } from "./ToolCallRow.tsx";

interface MessageItemProps {
  readonly message: Message;
}

function renderContent(message: Message) {
  const content = message.content;
  switch (content.kind) {
    case "text":
      return <p className="bubble-text">{content.text}</p>;
    case "tool_call":
      return <ToolCallRow call={content.call} />;
    case "plan_card":
      return <PlanCard planId={content.planId} />;
    case "approval_card":
      return <ApprovalCard approvalId={content.approvalId} />;
    case "handoff_card":
      return (
        <HandoffCard
          planId={content.planId}
          stepId={content.stepId}
          reason={content.reason}
        />
      );
    case "memory_card":
      return <MemoryCard proposalId={content.proposalId} />;
    default:
      return null;
  }
}

/**
 * Memoised on the `message` object. The store only replaces the message that received a
 * `chat.delta`, so a streaming turn re-renders one row and leaves the rest of the stream
 * untouched (keys are the server message ids, which are stable across refreshes).
 */
export const MessageItem = memo(function MessageItem({ message }: MessageItemProps) {
  const bots = useStore((state) => state.bots);
  const runs = useStore((state) => state.runs);

  const author =
    message.authorId === null ? null : bots.find((bot) => bot.id === message.authorId) ?? null;
  const isUser = message.role === "user";
  const isSystem = message.role === "system";
  // Cards are posted by the engine, not by a bot, but they still belong to the coordinator's
  // voice — a grey "unknown bot" face on the group's own plan reads as a bug.
  const speaker =
    author ?? (isUser || isSystem ? null : bots.find((bot) => bot.role === "coordinator") ?? null);
  const authorName =
    message.role === "user" ? "我" : speaker?.name ?? (isSystem ? "系统" : "Bot");

  const run = message.runId === null ? undefined : runs[message.runId];
  // The avatar breathes while this very message is still being produced.
  const working = run !== undefined && !isRunTerminal(run.status);

  if (isSystem) {
    return (
      <article id={`msg-${message.id}`} className="msg msg-system" data-message-id={message.id}>
        <span className="system-note">
          {message.content.kind === "text" ? message.content.text : "系统消息"}
        </span>
      </article>
    );
  }

  return (
    <article
      id={`msg-${message.id}`}
      className={`msg ${isUser ? "msg-user" : "msg-bot"}`}
      data-message-id={message.id}
    >
      {isUser ? (
        <UserAvatar />
      ) : (
        <BotAvatar
          role={speaker?.role ?? "other"}
          name={authorName}
          size="lg"
          active={working}
        />
      )}

      <div className="msg-body">
        <header className="msg-head">
          <span className="msg-author">{authorName}</span>
          {!isUser && speaker !== null ? (
            <span className="msg-role">{roleLabel(speaker.role)}</span>
          ) : null}
          <time className="msg-time" dateTime={new Date(message.createdAt).toISOString()}>
            {formatTime(message.createdAt)}
          </time>
        </header>
        <div className={`msg-content ${message.content.kind === "text" ? "msg-text" : "msg-card"}`}>
          {renderContent(message)}
        </div>
      </div>
    </article>
  );
});
