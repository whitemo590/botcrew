import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { sendMessage, useStore } from "../store.ts";

const MAX_LENGTH = 4000;
const MAX_HEIGHT_PX = 190;

export function Composer() {
  const activeConversationId = useStore((state) => state.activeConversationId);
  const connection = useStore((state) => state.connection);
  const [text, setText] = useState("");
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
            : "发消息给这个协作小组…（Enter 发送，Shift+Enter 换行）"
        }
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label="消息输入框"
      />
      <div className="composer-side">
        <button
          type="button"
          className="btn btn-primary composer-send"
          disabled={disabled || text.trim().length === 0}
          onClick={submit}
        >
          发送
        </button>
        <span className="composer-hint">
          {text.length > MAX_LENGTH - 200 ? `${text.length}/${MAX_LENGTH}` : "Enter 发送"}
        </span>
      </div>
    </div>
  );
}
