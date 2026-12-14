import type { ArtifactRead } from "@botcrew/protocol";
import { rpc } from "../peer.ts";
import { state, set, fail } from "./core.ts";
import { download } from "./download.ts";

let artifactsLoadToken = 0;
/* ----------------------------------------------------------------- artifacts */

/** Load the active conversation's delivered files. A newer switch wins; stale responses drop. */
export async function loadArtifacts(conversationId: string): Promise<void> {
  const token = ++artifactsLoadToken;
  set({ artifactsLoading: true });
  try {
    const list = await rpc("artifacts.list", { conversationId });
    if (token !== artifactsLoadToken) return;
    if (state.activeConversationId !== conversationId) {
      set({ artifactsLoading: false });
      return;
    }
    set({ artifacts: list, artifactsLoading: false });
  } catch (error) {
    if (token === artifactsLoadToken) set({ artifactsLoading: false });
    fail(error);
  }
}

export function openArtifact(artifactId: string): void {
  set({ previewArtifactId: artifactId, previewArtifact: null, previewLoading: true });
  void (async () => {
    try {
      const read = await rpc("artifacts.read", { artifactId });
      if (state.previewArtifactId !== artifactId) return;
      set({ previewArtifact: read, previewLoading: false });
    } catch (error) {
      if (state.previewArtifactId !== artifactId) return;
      set({ previewLoading: false });
      fail(error);
    }
  })();
}

export function closeArtifact(): void {
  set({ previewArtifactId: null, previewArtifact: null, previewLoading: false });
}

export async function acceptArtifact(artifactId: string): Promise<void> {
  try {
    const updated = await rpc("artifacts.accept", { artifactId });
    set({
      artifacts: state.artifacts.map((artifact) =>
        artifact.id === updated.id ? updated : artifact,
      ),
      previewArtifact:
        state.previewArtifact !== null && state.previewArtifact.artifact.id === updated.id
          ? { ...state.previewArtifact, artifact: updated }
          : state.previewArtifact,
    });
  } catch (error) {
    fail(error);
  }
}

export async function writeArtifact(
  artifactId: string,
  content: string,
): Promise<boolean> {
  try {
    const read = await rpc("artifacts.write", { artifactId, content });
    set({ previewArtifact: read });
    await loadArtifacts(read.artifact.conversationId);
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

export function downloadArtifact(read: ArtifactRead): void {
  const mime: Record<string, string> = {
    md: "text/markdown;charset=utf-8",
    html: "text/html;charset=utf-8",
    svg: "image/svg+xml;charset=utf-8",
    json: "application/json;charset=utf-8",
  };
  let blob: Blob;
  if (read.text !== undefined) {
    blob = new Blob([read.text], { type: mime[read.artifact.kind] ?? "text/plain;charset=utf-8" });
  } else if (read.base64 !== undefined) {
    const binary = atob(read.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    blob = new Blob([bytes], { type: "application/octet-stream" });
  } else {
    return;
  }
  download(blob, read.artifact.path.split("/").pop() ?? "artifact");
}

export async function acceptJob(jobId: string): Promise<void> {
  try {
    const updated = await rpc("jobs.accept", { jobId });
    set({
      jobs: state.jobs.map((job) => (job.id === updated.id ? updated : job)),
      receipt:
        state.receipt !== null && state.receipt.job.id === updated.id
          ? { ...state.receipt, job: updated }
          : state.receipt,
    });
  } catch (error) {
    fail(error);
  }
}

export async function openReceipt(jobId: string): Promise<void> {
  set({ receiptJobId: jobId, receipt: null, receiptLoading: true });
  try {
    const receipt = await rpc("jobs.receipt", { jobId });
    if (state.receiptJobId !== jobId) return;
    set({ receipt, receiptLoading: false });
  } catch (error) {
    if (state.receiptJobId !== jobId) return;
    set({ receiptLoading: false });
    fail(error);
  }
}

export function closeReceipt(): void {
  set({ receiptJobId: null, receipt: null, receiptLoading: false });
}

export function downloadReceipt(): void {
  const html = state.receipt?.html;
  if (html === undefined) return;
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  download(blob, `botcrew-receipt-${state.receipt?.job.id ?? "job"}.html`);
}

export async function shareReceipt(jobId: string): Promise<string | null> {
  try {
    const { path } = await rpc("jobs.share", { jobId });
    return new URL(path, window.location.origin).toString();
  } catch (error) {
    fail(error);
    return null;
  }
}
