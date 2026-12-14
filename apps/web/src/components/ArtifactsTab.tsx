import { artifactKindLabel, formatBytes, formatTime } from "../format.ts";
import { openArtifact, useStore } from "../store.ts";

/**
 * The delivery surface. Before this tab existed, the only place a produced file showed up was
 * its path inside the plan card, and the user had to leave the app and open the workspace.
 */
export function ArtifactsTab() {
  const artifacts = useStore((state) => state.artifacts);
  const loading = useStore((state) => state.artifactsLoading);

  return (
    <div className="tab-pane artifacts-pane">
      <div className="artifacts-toolbar">
        <span className="artifacts-count">
          {artifacts.length === 0 ? "交付物" : `${artifacts.length} 个版本`}
        </span>
        <span className="muted small">点开可预览、下载、采纳</span>
      </div>

      <div className="artifacts-scroll">
        {artifacts.length === 0 && !loading ? (
          <p className="empty-hint">
            还没有产物。计划里的每一步完成后，它声明的交付文件会出现在这里。
          </p>
        ) : null}
        <ul className="artifact-list">
          {artifacts.map((artifact) => (
            <li key={artifact.id}>
              <button
                type="button"
                className="artifact-row"
                onClick={() => openArtifact(artifact.id)}
              >
                <span className={`artifact-kind artifact-kind-${artifact.kind}`}>
                  {artifactKindLabel(artifact.kind)}
                </span>
                <span className="artifact-main">
                  <span className="artifact-path">{artifact.path}</span>
                  <span className="artifact-meta">
                    {artifact.stepId} · {formatBytes(artifact.bytes)} ·{" "}
                    {formatTime(artifact.createdAt)}
                  </span>
                </span>
                {artifact.acceptedAt !== null ? (
                  <span className="badge badge-accepted">已采纳</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
        {loading ? <p className="muted small artifact-loading">正在加载产物…</p> : null}
      </div>
    </div>
  );
}
