import { useDismiss } from "./useDismiss.ts";
import { useEffect, useState } from "react";
import type { ArtifactRead } from "@botcrew/protocol";
import { artifactKindLabel, formatBytes, formatTime } from "../format.ts";
import { renderMarkdown } from "../markdown.ts";
import {
  acceptArtifact,
  closeArtifact,
  openArtifact,
  downloadArtifact,
  useStore,
  writeArtifact,
} from "../store.ts";

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function Body({ read }: { readonly read: ArtifactRead }) {
  const { artifact, text } = read;
  if (text === undefined) {
    return <p className="muted">这是一个二进制文件，请下载后查看。</p>;
  }
  switch (artifact.kind) {
    case "md":
      return (
        <div
          className="markdown artifact-markdown"
          // renderMarkdown escapes the source before adding a fixed tag set.
          dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }}
        />
      );
    case "html":
      return (
        <iframe
          className="artifact-frame"
          title={artifact.path}
          // No allow-scripts: a generated page is data, not an application.
          sandbox=""
          srcDoc={text}
        />
      );
    case "svg":
      return (
        <img
          className="artifact-svg"
          alt={artifact.path}
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`}
        />
      );
    case "json":
      return <pre className="artifact-pre">{prettyJson(text)}</pre>;
    default:
      return <pre className="artifact-pre">{text}</pre>;
  }
}

/**
 * One viewer for every entry point (artifact tab, plan card deliverable). It fetches the file
 * by id, so a stale link shows the real error instead of an empty modal.
 */
export function ArtifactViewer() {
  const artifactId = useStore((state) => state.previewArtifactId);
  const read = useStore((state) => state.previewArtifact);
  const loading = useStore((state) => state.previewLoading);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEditing(false);
    setDraft(read?.text ?? "");
  }, [artifactId, read?.artifact.id]);

  const changed = editing && draft !== read?.text;
  const dismiss = useDismiss(artifactId !== null, saving, changed, closeArtifact);
  const cancelEdit = () => {
    if (!changed || window.confirm("放弃这次编辑吗？")) setEditing(false);
  };

  if (artifactId === null) return null;
  const artifact = read?.artifact;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div
        className="modal artifact-modal"
        role="dialog"
        aria-modal="true"
        aria-label="产物预览"
      >
        <header className="modal-head">
          <div className="artifact-title">
            <h2>{artifact?.path.split("/").pop() ?? "交付物"}</h2>
            <p>
              {artifact === undefined
                ? (loading ? "正在读取…" : "读取失败")
                : `${artifactKindLabel(artifact.kind)} · ${formatBytes(artifact.bytes)} · ${formatTime(artifact.createdAt)}`}
            </p>
          </div>
          <div className="artifact-head-actions">
            {editing ? <span className="muted small">{changed ? "未保存" : "编辑中"}</span> : artifact === undefined ? null : artifact.acceptedAt === null ? (
              <button
                type="button"
                className="btn btn-primary btn-small"
                disabled={read?.stale}
                onClick={() => {
                  void acceptArtifact(artifact.id);
                }}
              >
                采纳这版
              </button>
            ) : (
              <span className="badge badge-accepted">已采纳</span>
            )}
            <button
              type="button"
              className="btn btn-small"
              disabled={editing || read === null || read.text === undefined || read.truncated || read.stale || saving}
              onClick={() => {
                setDraft(read?.text ?? "");
                setEditing(true);
              }}
            >
              编辑
            </button>
            <button
              type="button"
              className="btn btn-small"
              disabled={read === null || editing}
              onClick={() => {
                if (read !== null) downloadArtifact(read);
              }}
            >
              下载
            </button>
            <button type="button" className="icon-btn" aria-label="关闭预览" onClick={dismiss}>
              ×
            </button>
          </div>
        </header>

        <div className="modal-body artifact-body">
          {loading ? <p className="muted">正在读取文件…</p> : null}
          {!loading && read === null ? <div role="alert">
            <p>无法预览这个文件，请检查文件是否仍在工作区。</p>
            <button className="btn btn-small" onClick={() => openArtifact(artifactId)}>重新读取</button>
          </div> : null}
          {read?.stale === true ? (
            <p className="artifact-stale">文件在捕获后被修改过，当前显示磁盘内容，无法编辑或采纳原版本。</p>
          ) : null}
          {read?.truncated === true ? (
            <p className="muted small">仅预览部分内容，已关闭编辑。请下载完整文件查看。</p>
          ) : null}
          {read !== null && editing ? (
            <div className="artifact-editor">
              <textarea
                aria-label="编辑交付物" autoFocus disabled={saving}
                className="bot-norms artifact-editor-text"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                spellCheck={false}
              />
              <div className="card-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-small"
                  disabled={saving || !changed || draft === ""}
                  onClick={() => {
                    setSaving(true);
                    void writeArtifact(read.artifact.id, draft).then((ok) => {
                      setSaving(false);
                      if (ok) setEditing(false);
                    });
                  }}
                >
                  {saving ? "保存中…" : "保存为新版本"}
                </button>
                <button type="button" className="btn btn-small" disabled={saving} onClick={cancelEdit}>
                  取消
                </button>
                <span className="muted small">编辑会写入磁盘并生成新的产物版本，不会覆盖旧版本。</span>
              </div>
            </div>
          ) : read !== null ? (
            <div className="document-sheet"><Body read={read} /></div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
