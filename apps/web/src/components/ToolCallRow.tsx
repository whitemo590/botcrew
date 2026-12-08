import { useState } from "react";
import type { ToolCallSummary } from "@botcrew/protocol";
import { shorten, toolStatusLabel } from "../format.ts";

interface ToolCallRowProps {
  readonly call: ToolCallSummary;
}

export function ToolCallRow({ call }: ToolCallRowProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="tool-row">
      <button
        type="button"
        className="tool-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="tool-icon" aria-hidden="true">
          ⚙
        </span>
        <span className="tool-name">{call.tool}</span>
        <span className="tool-args">{shorten(call.argsSummary, 72)}</span>
        <span className={`badge badge-tool badge-tool-${call.status}`}>{toolStatusLabel(call.status)}</span>
        <span className="tool-chevron" aria-hidden="true">
          {expanded ? "▾" : "▸"}
        </span>
      </button>
      {expanded ? (
        <div className="tool-body">
          <p className="tool-label">参数摘要</p>
          <p className="tool-text">{call.argsSummary}</p>
          <p className="tool-label">结果摘要</p>
          <p className="tool-text">{call.resultSummary ?? "这个工具还没有返回结果摘要。"}</p>
        </div>
      ) : null}
    </div>
  );
}
