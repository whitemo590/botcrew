import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { sendMessage, useStore } from "../store.ts";

const MAX_LENGTH = 4000;
const MAX_HEIGHT_PX = 190;

export function Composer() {
  const activeConversationId = useStore((state) => state.activeConversationId);
  const connection = useStore((state) => state.connection);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const text = activeConversationId ? drafts[activeConversationId] ?? "" : "";

  function setText(value: string) {
    if (!activeConversationId) return;
    setDrafts(previous => {
      const next = { ...previous };
      if (value) next[activeConversationId] = value;
      else delete next[activeConversationId];
      return next;
    });
  }
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const offline = connection !== "online";
  const disabled = activeConversationId === null || offline;

  // Grow with the draft instead of showing a manual resize handle: a 3-line brief should not
  // need the user to drag anything.
  useEffect(() => {
    const element = inputRef.current;
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text]);

  function submit(): void {
    const value = text.trim();
    if (disabled || value.length === 0) return;
    // Fire in the background: a turn can wait on a plan/approval, and the stream is what
    // tells the user it is progressing.
    void sendMessage(value);
    setText("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // Never send while an IME is composing (Chinese input commits with Enter too).
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <div className="composer">
      <textarea
        ref={inputRef}
        className="composer-input"
        value={text}
        rows={2}
        maxLength={MAX_LENGTH}
        placeholder={
          disabled
            ? offline
              ? "连接断开，正在重连…"
              : "先从左侧选择一个会话"
            : "描述任务，或直接提问…"
        }
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label="消息输入框"
      />
      <div className="composer-side">
        <button
          type="button"
          className="btn btn-primary composer-send" aria-label="发送" title="发送"
          disabled={disabled || text.trim().length === 0}
          onClick={submit}
        >
          <svg viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>
        </button>
        <span className="composer-hint">
          {text.length > MAX_LENGTH - 200 ? `${text.length}/${MAX_LENGTH}` : "Enter 发送　 Shift + Enter 换行"}
        </span>
      </div>
    </div>
  );
}
