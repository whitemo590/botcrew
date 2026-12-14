import assert from "node:assert/strict";
import test from "node:test";
import { BotCrewApiError, BotCrewClient } from "../src/index.ts";

test("the SDK sends the bearer token and parses the envelope", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ jobs: [{ id: "job_1" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const client = new BotCrewClient({
    baseUrl: "http://localhost:8787/api/",
    token: "secret",
    fetch: fakeFetch,
  });
  const jobs = await client.jobs();
  assert.equal(jobs.length, 1);
  assert.equal(calls[0]?.url, "http://localhost:8787/api/jobs");
  assert.equal((calls[0]?.init.headers as Record<string, string>)["authorization"], "Bearer secret");
});

test("the SDK turns a non-2xx response into a typed error", async () => {
  const fakeFetch = (async () =>
    new Response(JSON.stringify({ error: "job.not_done" }), { status: 409 })) as typeof fetch;
  const client = new BotCrewClient({ fetch: fakeFetch });
  await assert.rejects(
    () => client.acceptJob("job_1"),
    (error: unknown) =>
      error instanceof BotCrewApiError && error.status === 409 && error.code === "job.not_done",
  );
});
