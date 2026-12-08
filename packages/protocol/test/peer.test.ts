import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { createPeer, RpcCode, type Port } from "../src/index.ts";

/** An in-memory Port pair: the transport under test is the peer logic, not the socket. */
function pair(): [Port, Port] {
  const handlers = new Map<Port, Set<(d: string) => void>>();
  const make = (): Port => {
    const listeners = new Set<(d: string) => void>();
    const port: Port = {
      send(data) {
        const other = port === a ? b : a;
        for (const fn of handlers.get(other) ?? []) fn(data);
      },
      onMessage(fn) {
        const set = handlers.get(port) ?? new Set();
        set.add(fn);
        handlers.set(port, set);
        listeners.add(fn);
        return () => {
          set.delete(fn);
          listeners.delete(fn);
        };
      },
      close() {
        /* nothing to close in memory */
      },
      onClose() {
        return () => {};
      },
    };
    handlers.set(port, listeners);
    return port;
  };
  const a = make();
  const b = make();
  return [a, b];
}

const Methods = {
  "echo.value": {
    params: z.strictObject({ value: z.string() }),
    result: z.strictObject({ value: z.string() }),
  },
  "boom.now": {
    params: z.strictObject({}),
    result: z.strictObject({ ok: z.boolean() }),
  },
} as const;

const Events = {
  "thing.changed": z.strictObject({ id: z.string(), n: z.number() }),
} as const;

test("call/handle round trip", async () => {
  const [clientPort, serverPort] = pair();
  const server = createPeer({ port: serverPort, methods: Methods, events: Events });
  const client = createPeer({ port: clientPort, methods: Methods, events: Events });

  server.handle("echo.value", (params) => ({ value: (params as { value: string }).value }));

  const result = await client.call("echo.value", { value: "hi" });
  assert.deepEqual(result, { value: "hi" });
});

test("an extra field is a contract violation, not something to strip", async () => {
  const [clientPort, serverPort] = pair();
  const server = createPeer({ port: serverPort, methods: Methods, events: Events });
  const client = createPeer({ port: clientPort, methods: Methods, events: Events });
  server.handle("echo.value", (params) => ({ value: (params as { value: string }).value }));

  await assert.rejects(
    () => client.call("echo.value", { value: "hi", extra: true }),
    (error: unknown) => (error as { code: number }).code === RpcCode.invalidParams,
  );
});

test("events reach listeners", async () => {
  const [clientPort, serverPort] = pair();
  const server = createPeer({ port: serverPort, methods: Methods, events: Events });
  const client = createPeer({ port: clientPort, methods: Methods, events: Events });

  const seen: { id: string; n: number }[] = [];
  client.on((name, payload) => {
    if (name === "thing.changed") seen.push(payload as { id: string; n: number });
  });

  server.emit("thing.changed", { id: "a", n: 1 });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { id: "a", n: 1 });
});

test("a resume it cannot satisfy reports failure instead of pretending", async () => {
  const [clientPort, serverPort] = pair();
  const server = createPeer({ port: serverPort, methods: Methods, events: Events });
  let failed = false;
  const client = createPeer({
    port: clientPort,
    methods: Methods,
    events: Events,
    onResumeFailed: () => {
      failed = true;
    },
  });

  // Overflow the 500-entry buffer so sequence 1 is gone.
  for (let i = 0; i < 520; i += 1) server.emit("thing.changed", { id: "x", n: i });
  client.resume(0);
  assert.equal(failed, true);
});

test("a handler that throws becomes an internal error, not a leaked message", async () => {
  const [clientPort, serverPort] = pair();
  const server = createPeer({ port: serverPort, methods: Methods, events: Events });
  const client = createPeer({ port: clientPort, methods: Methods, events: Events });
  server.handle("boom.now", () => {
    throw new Error("secret path C:/users/real-name/file.txt");
  });

  await assert.rejects(
    () => client.call("boom.now", {}),
    (error: unknown) => {
      const e = error as { code: number; message: string };
      assert.equal(e.code, RpcCode.internal);
      assert.ok(!e.message.includes("real-name"), "the error message must not carry payloads");
      return true;
    },
  );
});
