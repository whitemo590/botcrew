/**
 * Canonical key: the payload's identity must not depend on property order.
 * `{a,b}` and `{b,a}` are the same call, and both must be distinguishable from a tampered one.
 */

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) out[key] = canonicalize(obj[key]);
    return out;
  }
  return value;
}

export interface PermitStore {
  issue(callId: string, tool: string, input: unknown): void;
  /** Returns false when the ticket is missing, already spent, or the payload changed. */
  consume(callId: string, tool: string, input: unknown): boolean;
  size(): number;
}

export function createPermitStore(): PermitStore {
  const tickets = new Map<string, string>();

  const key = (tool: string, input: unknown): string =>
    JSON.stringify([tool, canonicalize(input)]);

  return {
    issue(callId, tool, input) {
      tickets.set(callId, key(tool, input));
    },
    consume(callId, tool, input) {
      const stored = tickets.get(callId);
      if (stored === undefined) return false;
      tickets.delete(callId);
      return stored === key(tool, input);
    },
    size() {
      return tickets.size;
    },
  };
}
