import type { z } from "zod";
import { RpcCode, RpcError } from "./errors.ts";

/**
 * A Port is the only thing a peer knows about its transport. Seven-ish methods that a
 * MessagePort, a WebSocket, a worker channel or an in-memory pair can all satisfy — which is
 * what lets the browser and the server run the exact same RPC code.
 */
export interface Port {
  send(data: string): void;
  onMessage(handler: (data: string) => void): () => void;
  close(): void;
  onClose(handler: () => void): () => void;
}

export interface MethodSpec {
  params: z.ZodType;
  result: z.ZodType;
  timeoutMs?: number;
}

export type MethodTable = Record<string, MethodSpec>;
export type EventTable = Record<string, z.ZodType>;

type Frame =
  | { t: "req"; id: string; m: string; p: unknown }
  | { t: "res"; id: string; m: string; r: unknown }
  | { t: "err"; id: string; c: number; msg: string; d?: unknown }
  | { t: "evt"; s: number; e: string; p: unknown }
  | { t: "resume"; after: number };

export const DEFAULT_TIMEOUT_MS = 30_000;
const EVENT_BUFFER_CAPACITY = 500;

export interface PeerOptions {
  port: Port;
  methods: MethodTable;
  events: EventTable;
  role?: string;
  /** Report a line per failure. Must never receive payloads — only names and codes. */
  log?: (line: string) => void;
  /** Fired when a resume cannot be satisfied: the caller must re-fetch state, not patch it. */
  onResumeFailed?: () => void;
  /** Set to false to skip result validation on the caller (tests measure both ways). */
  validateResults?: boolean;
}

export interface Peer {
  call<K extends string>(
    method: K,
    params: unknown,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<unknown>;
  handle(method: string, fn: (params: unknown) => Promise<unknown> | unknown): void;
  emit(event: string, payload: unknown): void;
  on(handler: (event: string, payload: unknown) => void): () => void;
  /** Replay buffered events after `after`; returns the last known sequence number. */
  resume(after: number): void;
  dispose(): void;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createPeer(opts: PeerOptions): Peer {
  const { port, methods, events } = opts;
  const validateResults = opts.validateResults !== false;
  const log = opts.log ?? (() => {});

  const handlers = new Map<string, (params: unknown) => Promise<unknown> | unknown>();
  const pending = new Map<string, Pending>();
  const listeners = new Set<(event: string, payload: unknown) => void>();

  const buffer: { seq: number; event: string; payload: unknown }[] = [];
  let nextSeq = 1;
  let disposed = false;
  let callCounter = 0;

  function send(frame: Frame): void {
    if (disposed) return;
    try {
      port.send(JSON.stringify(frame));
    } catch (error) {
      log(`port.send failed: ${String(error)}`);
    }
  }

  function failPending(error: RpcError): void {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    pending.clear();
  }

  const offMessage = port.onMessage((raw) => {
    let frame: Frame;
    try {
      frame = JSON.parse(raw) as Frame;
    } catch {
      log("frame.parse_failed");
      return;
    }

    if (frame.t === "req") {
      void handleIncoming(frame);
      return;
    }
    if (frame.t === "res") {
      const p = pending.get(frame.id);
      if (!p) return;
      pending.delete(frame.id);
      clearTimeout(p.timer);
      const spec = methods[frame.m];
      if (validateResults && spec) {
        const parsed = spec.result.safeParse(frame.r);
        if (!parsed.success) {
          // A result that does not match its contract is a server bug, not a client one.
          p.reject(new RpcError(RpcCode.internal, `result_invalid:${frame.m}`));
          return;
        }
        p.resolve(parsed.data);
        return;
      }
      p.resolve(frame.r);
      return;
    }
    if (frame.t === "err") {
      if (frame.id === "resume") {
        // Not tied to a call: the event stream itself is unrecoverable.
        log(`resume.failed:${frame.c}`);
        opts.onResumeFailed?.();
        return;
      }
      const p = pending.get(frame.id);
      if (!p) return;
      pending.delete(frame.id);
      clearTimeout(p.timer);
      p.reject(new RpcError(frame.c, frame.msg, frame.d));
      return;
    }
    if (frame.t === "evt") {
      const spec = events[frame.e];
      const parsed = spec ? spec.safeParse(frame.p) : { success: true as const, data: frame.p };
      if (!parsed.success) {
        log(`event.invalid:${frame.e}`);
        return;
      }
      for (const listener of listeners) listener(frame.e, parsed.data);
      return;
    }
    if (frame.t === "resume") {
      replayAfter(frame.after);
    }
  });

  async function handleIncoming(frame: {
    t: "req";
    id: string;
    m: string;
    p: unknown;
  }): Promise<void> {
    const spec = methods[frame.m];
    const handler = handlers.get(frame.m);
    if (!spec || !handler) {
      send({
        t: "err",
        id: frame.id,
        c: RpcCode.methodNotFound,
        msg: `method_not_found:${frame.m}`,
      });
      return;
    }
    const parsed = spec.params.safeParse(frame.p);
    if (!parsed.success) {
      // strictObject: an extra field is a contract violation, not something to strip quietly.
      send({
        t: "err",
        id: frame.id,
        c: RpcCode.invalidParams,
        msg: `invalid_params:${frame.m}`,
        d: parsed.error.issues.map((i) => `${i.path.join(".")}:${i.code}`).slice(0, 4),
      });
      return;
    }
    try {
      const result = await handler(parsed.data);
      const check = spec.result.safeParse(result);
      if (!check.success) {
        // Field paths only: enough to debug a contract mismatch, never the payload itself.
        const where = check.error.issues
          .map((i) => `${i.path.join(".")}:${i.code}`)
          .slice(0, 5)
          .join(",");
        log(`handler.result_invalid:${frame.m} [${where}]`);
        send({
          t: "err",
          id: frame.id,
          c: RpcCode.internal,
          msg: `result_invalid:${frame.m}`,
        });
        return;
      }
      send({ t: "res", id: frame.id, m: frame.m, r: check.data });
    } catch (error) {
      if (error instanceof RpcError) {
        send({ t: "err", id: frame.id, c: error.code, msg: error.message, d: error.data });
      } else {
        log(`handler.threw:${frame.m}:${(error as Error).name}`);
        send({
          t: "err",
          id: frame.id,
          c: RpcCode.internal,
          msg: `internal:${frame.m}`,
        });
      }
    }
  }

  function replayAfter(after: number): void {
    if (buffer.length === 0) return;
    const first = buffer[0]!.seq;
    if (after < first - 1) {
      // The gap is real: the caller must re-fetch state instead of pretending it caught up.
      send({ t: "err", id: "resume", c: RpcCode.resumeUnavailable, msg: "resume_unavailable" });
      return;
    }
    for (const item of buffer) {
      if (item.seq > after) {
        send({ t: "evt", s: item.seq, e: item.event, p: item.payload });
      }
    }
  }

  return {
    call(method, params, opts) {
      if (disposed) return Promise.reject(new RpcError(RpcCode.closed, "closed"));
      const spec = methods[method];
      const timeoutMs = opts?.timeoutMs ?? spec?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const id = `c${++callCounter}`;

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new RpcError(RpcCode.timeout, `timeout:${method}`));
        }, timeoutMs);

        pending.set(id, { resolve, reject, timer });

        if (opts?.signal) {
          if (opts.signal.aborted) {
            clearTimeout(timer);
            pending.delete(id);
            reject(new RpcError(RpcCode.closed, "aborted"));
            return;
          }
          opts.signal.addEventListener(
            "abort",
            () => {
              const p = pending.get(id);
              if (!p) return;
              pending.delete(id);
              clearTimeout(p.timer);
              p.reject(new RpcError(RpcCode.closed, "aborted"));
            },
            { once: true },
          );
        }

        send({ t: "req", id, m: method, p: params });
      });
    },

    handle(method, fn) {
      handlers.set(method, fn);
    },

    emit(event, payload) {
      const spec = events[event];
      if (!spec) throw new Error(`unknown_event:${event}`);
      const parsed = spec.safeParse(payload);
      if (!parsed.success) throw new Error(`event_payload_invalid:${event}`);

      const seq = nextSeq++;
      buffer.push({ seq, event, payload: parsed.data });
      if (buffer.length > EVENT_BUFFER_CAPACITY) buffer.shift();
      send({ t: "evt", s: seq, e: event, p: parsed.data });
    },

    on(handler) {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },

    resume(after) {
      send({ t: "resume", after });
    },

    dispose() {
      disposed = true;
      failPending(new RpcError(RpcCode.closed, "closed"));
      offMessage();
      port.close();
    },
  };
}
