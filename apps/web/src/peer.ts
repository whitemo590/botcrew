/// <reference types="vite/client" />
import { createPeer } from "@botcrew/protocol";
import type {
  MethodName,
  MethodParams,
  MethodResults,
  Peer,
  Port,
} from "@botcrew/protocol";
import { Events, Methods, RpcCode, RpcError } from "@botcrew/protocol";

/**
 * Transport layer. The protocol owns the RPC engine (`createPeer`); this file only supplies a
 * WebSocket `Port`, tracks the event sequence the peer hides from listeners, and reconnects.
 */

export type ConnectionStatus = "connecting" | "online" | "reconnecting";

export interface PeerBridge {
  /** A validated event arrived. Payload is already checked against the protocol table. */
  onEvent(event: string, payload: unknown): void;
  onStatus(status: ConnectionStatus): void;
  /**
   * The server cannot replay from our sequence number (`-32002`): local state is stale and the
   * store must drop its caches and re-fetch.
   */
  onResyncNeeded(): void;
}

/**
 * Where the RPC socket lives. When the page is served by the very same server that speaks RPC
 * (the normal case, local or behind a tunnel/domain), the answer is "wherever this page came
 * from" — a hardcoded localhost would make every public visitor dial their own machine.
 */
function defaultWsUrl(): string {
  if (typeof window === "undefined") return "ws://localhost:8787/rpc";
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/rpc`;
}

/** Vite's env index signature is `any`; launder it through `unknown` before narrowing. */
const envUrl: unknown = import.meta.env.VITE_WS_URL;
const rawUrl =
  typeof envUrl === "string" && envUrl.trim().length > 0 ? envUrl.trim() : defaultWsUrl();

/**
 * A tunnel/public instance may require `AUTH_TOKEN`. The token arrives as `?token=...` once,
 * is kept in sessionStorage, and is appended to the WebSocket URL (the only channel that needs
 * it; static assets are not sensitive).
 */
const TOKEN_KEY = "botcrew.token";

function authToken(): string {
  if (typeof window === "undefined") return "";
  try {
    const fromQuery = new URL(window.location.href).searchParams.get("token");
    if (fromQuery !== null && fromQuery !== "") {
      window.sessionStorage.setItem(TOKEN_KEY, fromQuery);
      return fromQuery;
    }
    return window.sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

function withAuthToken(raw: string): string {
  const token = authToken();
  if (token === "") return raw;
  try {
    const url = new URL(raw);
    url.searchParams.set("token", token);
    return url.toString();
  } catch {
    return raw;
  }
}

export const WS_URL = withAuthToken(rawUrl);

const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 10_000;

interface Envelope {
  readonly t: string;
  readonly s?: number;
  readonly id?: string;
  readonly c?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * `createPeer` deliberately does not expose event sequence numbers — listeners only get
 * `(event, payload)`. The `s` field is transport framing, so we read it from the same socket
 * before the peer consumes the frame. This also lets us notice the `resume_unavailable` error
 * frame, which the peer drops because it has no pending call with id `"resume"`.
 */
function readEnvelope(raw: string): Envelope | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const type = parsed["t"];
  if (typeof type !== "string") return null;
  const seq = parsed["s"];
  const id = parsed["id"];
  const code = parsed["c"];
  return {
    t: type,
    ...(typeof seq === "number" ? { s: seq } : {}),
    ...(typeof id === "string" ? { id } : {}),
    ...(typeof code === "number" ? { c: code } : {}),
  };
}

function createPort(ws: WebSocket): Port {
  return {
    send(data) {
      ws.send(data);
    },
    onMessage(handler) {
      const listener = (event: MessageEvent) => {
        handler(String(event.data));
      };
      ws.addEventListener("message", listener);
      return () => {
        ws.removeEventListener("message", listener);
      };
    },
    close() {
      ws.close();
    },
    onClose(handler) {
      const listener = () => {
        handler();
      };
      ws.addEventListener("close", listener);
      return () => {
        ws.removeEventListener("close", listener);
      };
    },
  };
}

let bridge: PeerBridge | null = null;
let socket: WebSocket | null = null;
let peer: Peer | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;
let lastSeq = 0;
let hadSession = false;
/** Set when the server refused to replay. Until a fresh live event arrives we cannot resume. */
let cursorLost = false;
let stopped = false;

function setStatus(status: ConnectionStatus): void {
  bridge?.onStatus(status);
}

function inspectFrame(raw: string): void {
  const frame = readEnvelope(raw);
  if (frame === null) return;
  if (frame.t === "evt" && frame.s !== undefined && frame.s > lastSeq) {
    lastSeq = frame.s;
    cursorLost = false;
  }
  if (frame.t === "err" && frame.id === "resume" && frame.c === RpcCode.resumeUnavailable) {
    cursorLost = true;
    bridge?.onResyncNeeded();
  }
}

function scheduleReconnect(): void {
  if (stopped || reconnectTimer !== null) return;
  setStatus("reconnecting");
  const delay = Math.min(BACKOFF_BASE_MS * 2 ** attempt, BACKOFF_MAX_MS);
  attempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!stopped) openSocket();
  }, delay);
}

function openSocket(): void {
  setStatus(hadSession ? "reconnecting" : "connecting");

  let ws: WebSocket;
  try {
    ws = new WebSocket(WS_URL);
  } catch {
    scheduleReconnect();
    return;
  }
  socket = ws;

  // Registered before the peer's listener (which is installed on open), so the cursor is
  // up to date by the time the store sees the event.
  ws.addEventListener("message", (event) => {
    inspectFrame(String(event.data));
  });

  ws.addEventListener("open", () => {
    if (socket !== ws) return;
    attempt = 0;

    const created = createPeer({
      port: createPort(ws),
      methods: Methods,
      events: Events,
      log(line) {
        // Names and codes only — never payloads.
        console.warn("[rpc]", line);
      },
    });
    peer = created;
    created.on((event, payload) => {
      bridge?.onEvent(event, payload);
    });

    setStatus("online");

    if (hadSession) {
      if (cursorLost) {
        // Replaying from a dead cursor would silently skip events; ask for a full reload.
        bridge?.onResyncNeeded();
      } else {
        created.resume(lastSeq);
      }
    }
    hadSession = true;
  });

  ws.addEventListener("close", () => {
    if (socket !== ws) return;
    socket = null;
    if (peer !== null) {
      // Reject in-flight calls instead of letting them hang until their timeouts fire.
      peer.dispose();
      peer = null;
    }
    if (!stopped) scheduleReconnect();
  });

  ws.addEventListener("error", () => {
    // A close event always follows; reconnection is handled there.
  });
}

/** Connect (or start trying). Safe to call once at app start. */
export function connectPeer(nextBridge: PeerBridge): void {
  bridge = nextBridge;
  stopped = false;
  if (socket !== null || reconnectTimer !== null) return;
  openSocket();
}

/** Stop reconnecting and drop the current connection (used when the app tears down). */
export function disconnectPeer(): void {
  stopped = true;
  bridge = null;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (peer !== null) {
    peer.dispose();
    peer = null;
  }
  if (socket !== null) {
    socket.close();
    socket = null;
  }
}

/**
 * Typed façade over `Peer.call`. Results are validated inside `createPeer` against
 * `Methods[method].result`; the peer API is dynamic and therefore returns `unknown`, so this
 * single assertion is the boundary where the contract type is restored.
 */
export async function rpc<K extends MethodName>(
  method: K,
  params: MethodParams<K>,
): Promise<MethodResults<K>> {
  const current = peer;
  if (current === null) throw new RpcError(RpcCode.closed, "offline");
  const result = await current.call(method, params);
  return result as MethodResults<K>;
}
