import WebSocket from "ws";
import { createPeer, Events, Methods, type Port } from "@botcrew/protocol";

/**
 * Dev helper: sends one message to a running server, so the UI can be inspected (or
 * screenshotted) with a real user turn in it. Not part of the app path.
 *
 *   node --experimental-strip-types scripts/say.ts "做一份关于 Node 内置 SQLite 的一页简报"
 */
const PORT = Number(process.env["PORT"] ?? 8787);
const text = process.argv[2] ?? "做一份关于 Node 内置 SQLite 的一页简报";

const ws = new WebSocket(`ws://localhost:${PORT}/rpc`);
await new Promise<void>((ok, bad) => {
  ws.once("open", () => ok());
  ws.once("error", (error) => bad(error));
});

const port: Port = {
  send: (data) => ws.send(data),
  onMessage: (handler) => {
    ws.on("message", (raw) => handler(String(raw)));
    return () => {};
  },
  close: () => ws.close(),
  onClose: (handler) => {
    ws.on("close", handler);
    return () => {};
  },
};

const peer = createPeer({ port, methods: Methods, events: Events });

const conversation = (await peer.call("conversations.open", {})) as { id: string; title: string };
const result = (await peer.call("chat.send", {
  conversationId: conversation.id,
  text,
})) as { runIds: string[] };

console.log(`sent to ${conversation.title} (${conversation.id}) → run ${result.runIds.join(",")}`);
// Give the turn a moment to write its reply before the socket closes.
await new Promise((resolve) => setTimeout(resolve, 1200));
peer.dispose();
process.exit(0);
