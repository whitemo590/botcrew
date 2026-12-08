import { useState } from "react";
import type { MemoryProposal } from "@botcrew/protocol";
import { memoryLayerLabel, memoryScopeLabel } from "../format.ts";
import { resolveMemoryProposal, useStore } from "../store.ts";

interface MemoryCardProps {
  readonly proposalId: string;
}

export function MemoryCard({ proposalId }: MemoryCardProps) {
  const proposal = useStore((state) => state.proposals[proposalId] ?? null);
  const [busy, setBusy] = useState(false);

  if (proposal === null) {
    return (
      <section className="card card-muted" data-proposal-id={proposalId}>
        记忆提议尚未加载（{proposalId}）。
      </section>
    );
  }

  const pending = proposal.status === "pending";

  async function decide(current: MemoryProposal, action: "accept" | "reject"): Promise<void> {
    setBusy(true);
    try {
      await resolveMemoryProposal(current.id, action);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card memory-card" data-proposal-id={proposal.id}>
      <header className="card-head">
        <span className="card-kicker">建议记住</span>
        <span className="badge badge-layer">{memoryLayerLabel(proposal.layer)}</span>
        <span className="badge badge-scope">{memoryScopeLabel(proposal.scope)}</span>
        <span className={`badge badge-memory badge-memory-${proposal.status}`}>
          {proposal.status === "pending" ? "待确认" : proposal.status === "accepted" ? "已接受" : "已拒绝"}
        </span>
      </header>

      <p className="memory-text">会记住：{proposal.text}</p>
      <p className="muted small">理由：{proposal.reason}</p>

      <div className="card-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!pending || busy}
          onClick={() => {
            void decide(proposal, "accept");
          }}
        >
          接受
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={!pending || busy}
          onClick={() => {
            void decide(proposal, "reject");
          }}
        >
          拒绝
        </button>
        {busy ? <span className="muted small">正在提交…</span> : null}
      </div>
    </section>
  );
}
