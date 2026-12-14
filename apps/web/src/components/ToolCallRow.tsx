import { useState } from "react";
import type { ToolCallSummary } from "@botcrew/protocol";
import { shorten, toolStatusLabel } from "../format.ts";

interface ToolCallRowProps {
  readonly call: ToolCallSummary;
}

const toolLabels: Readonly<Record<string, string>> = {
  write_file: "写入文件",
  read_file: "读取文件",
  generate_illustration: "生成插图",
  list_files: "列出文件",
  web_fetch: "读取网页",
  group_plan: "制定计划",
};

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
        <span className="tool-name" title={call.tool}>{toolLabels[call.tool] ?? call.tool}</span>
        <span className="tool-args">{shorten(call.argsSummary, 72)}</span>
        <span className={`badge badge-tool badge-tool-${call.status}`}>{toolStatusLabel(call.status)}</span>
        <span className="tool-chevron" aria-hidden="true">
          {expanded ? "▾" : "▸"}
        </span>
      </button>
      {expanded ? (
        <div className="tool-body">
          <p className="tool-label">{call.tool} · 参数摘要</p>
          <p className="tool-text">{call.argsSummary}</p>
          <p className="tool-label">结果摘要</p>
          <p className="tool-text">{call.resultSummary ?? "这个工具还没有返回结果摘要。"}</p>
        </div>
      ) : null}
    </div>
  );
}
