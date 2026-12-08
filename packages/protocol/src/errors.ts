import { z } from "zod";

/**
 * Two dimensions on purpose:
 *  - the numeric code is machine-facing and says "can I retry"
 *  - the string code is human-facing and gets a sentence from reason-copy
 * Mixing them is how you end up with a UI that retries a permanent failure.
 */
export const RpcCode = {
  parseError: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  timeout: -32000,
  closed: -32001,
  resumeUnavailable: -32002,
  policyDenied: -32010,
  approvalPending: -32011,
  modelUnavailable: -32012,
  planInvalid: -32013,
  stepBlocked: -32014,
  budgetExceeded: -32015,
} as const;

export type RpcCodeValue = (typeof RpcCode)[keyof typeof RpcCode];

export const AgentErrorCode = z.enum([
  "internal",
  "stream.gap",
  "policy.denied",
  "approval.required",
  "model.unavailable",
  "plan.invalid",
  "step.blocked",
  "budget.exceeded",
  "tool.not_authorized",
  "tool.failed",
  "workspace.missing",
  "command.timeout",
]);
export type AgentErrorCode = z.infer<typeof AgentErrorCode>;

export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }

  static internal(message: string): RpcError {
    return new RpcError(RpcCode.internal, message);
  }
}

/** Retryable means "the same request may succeed later" — the client uses this to decide. */
export function isRetryable(code: number): boolean {
  return code === RpcCode.timeout || code === RpcCode.closed;
}

export const ErrorEnvelopeSchema = z.strictObject({
  code: z.number().int(),
  agentCode: AgentErrorCode.optional(),
  message: z.string(),
  /** Only ever a reason code or a short label — never a path, a prompt or file content. */
  detail: z.string().optional(),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;
