import { useEffect, useState } from "react";
import { acceptJob, closeReceipt, downloadReceipt, shareReceipt, useStore } from "../store.ts";

function printReceipt(html: string): void {
  const popup = window.open("", "_blank");
  if (popup === null) {
    // Popup blocked: the download button is still available in the header.
    return;
  }
  popup.document.open();
  popup.document.write(html);
  popup.document.close();
  setTimeout(() => {
    popup.focus();
    popup.print();
  }, 300);
}

/**
 * The delivery receipt, rendered from the server's self-contained HTML. It is the artifact a
 * user can print or send: plan, artifact hashes, approvals, audit and cost in one page.
 */
export function ReceiptViewer() {
  const jobId = useStore((state) => state.receiptJobId);
  const receipt = useStore((state) => state.receipt);
  const loading = useStore((state) => state.receiptLoading);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (jobId === null) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") closeReceipt();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [jobId]);

  if (jobId === null) return null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeReceipt();
      }}
    >
      <div className="modal receipt-modal" role="dialog" aria-modal="true" aria-label="交付凭证">
        <header className="modal-head">
          <div>
            <h2>交付凭证</h2>
            <p>{receipt?.job.title ?? "正在生成…"}</p>
          </div>
          <div className="artifact-head-actions">
            {receipt !== null &&
            receipt.job.acceptedAt === null &&
            (receipt.job.status === "done" || receipt.job.status === "partial") ? (
              <button
                type="button"
                className="btn btn-primary btn-small"
                onClick={() => {
                  void acceptJob(receipt.job.id);
                }}
              >
                采纳成果
              </button>
            ) : null}
            {receipt !== null && receipt.job.acceptedAt !== null ? (
              <span className="badge badge-accepted">已采纳</span>
            ) : null}
            <button
              type="button"
              className="btn btn-small"
              disabled={receipt === null}
              onClick={downloadReceipt}
            >
              下载 HTML
            </button>
            <button
              type="button"
              className="btn btn-small"
              disabled={receipt === null}
              onClick={() => {
                if (receipt !== null) printReceipt(receipt.html);
              }}
            >
              打印 / PDF
            </button>
            <button
              type="button"
              className="btn btn-small"
              disabled={receipt === null}
              onClick={() => {
                if (receipt === null) return;
                void shareReceipt(receipt.job.id).then(async (url) => {
                  if (url === null) return;
                  try {
                    await navigator.clipboard.writeText(url);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2_000);
                  } catch {
                    window.prompt("复制这个只读链接", url);
                  }
                });
              }}
            >
              {copied ? "已复制" : "复制分享链接"}
            </button>
            <button type="button" className="icon-btn" aria-label="关闭凭证" onClick={closeReceipt}>
              ×
            </button>
          </div>
        </header>
        <div className="modal-body receipt-body">
          {loading ? <p className="muted">正在生成凭证…</p> : null}
          {!loading && receipt === null ? <p className="muted">无法生成这张凭证。</p> : null}
          {receipt !== null ? (
            <iframe
              className="receipt-frame"
              title="交付凭证"
              sandbox=""
              srcDoc={receipt.html}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
