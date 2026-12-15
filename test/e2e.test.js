// End to end: a real MCP client talks streamable HTTP to the server, and a
// fake deck approves or denies over the device API.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHttpServer } from "../src/server.js";
import { ApprovalQueue } from "../src/queue.js";

const API_KEY = "test-api-key-123";
const DEVICE = "test-device-token-456";
let base, server, clock;

before(async () => {
  clock = { t: Date.parse("2026-12-11T12:00:00Z") };
  const queue = new ApprovalQueue({ now: () => clock.t });
  ({ server } = createHttpServer({ queue, apiKey: API_KEY, deviceToken: DEVICE }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function client(key = API_KEY) {
  const c = new Client({ name: "test-agent", version: "1.0.0" });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  return c;
}
const call = async (c, name, args = {}) => (await c.callTool({ name, arguments: args })).structuredContent;
const deck = (path, init = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${DEVICE}`, "content-type": "application/json" },
  });

test("lists exactly the 4 tools, none of which can approve", async () => {
  const c = await client();
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["cancel_request", "get_decision", "list_pending", "request_approval"]);
  const ro = Object.fromEntries(tools.map((t) => [t.name, t.annotations?.readOnlyHint === true]));
  assert.deepEqual(ro, { request_approval: false, get_decision: true, list_pending: true, cancel_request: false });
  await c.close();
});

test("request -> pending -> deck approves -> agent sees approved", async () => {
  const c = await client();
  const r = await call(c, "request_approval", {
    title: "Order lunch",
    detail: "Pad thai from Thai Basil, delivered 12:30",
    kind: "purchase",
    amount: "USD 18.40",
    agent: "claude-code",
  });
  assert.equal(r.status, "pending");

  const p = await call(c, "list_pending");
  assert.equal(p.count, 1);
  assert.equal(p.items[0].id, r.id);

  const onDeck = await (await deck("/device/pending")).json();
  assert.equal(onDeck.items[0].detail, "Pad thai from Thai Basil, delivered 12:30");

  const d = await deck("/device/decision", { method: "POST", body: JSON.stringify({ id: r.id, approve: true }) });
  assert.equal(d.status, 200);

  const g = await call(c, "get_decision", { id: r.id });
  assert.equal(g.status, "approved");
  assert.equal(g.decided_by, "deck_fingerprint");
  assert.equal((await call(c, "list_pending")).count, 0);
  await c.close();
});

test("deny, cancel and expiry", async () => {
  const c = await client();
  const a = await call(c, "request_approval", { title: "Email Priya", kind: "email", recipient: "Priya" });
  await deck("/device/decision", { method: "POST", body: JSON.stringify({ id: a.id, approve: false }) });
  assert.equal((await call(c, "get_decision", { id: a.id })).status, "denied");

  const b = await call(c, "request_approval", { title: "Book haircut", kind: "booking" });
  assert.equal((await call(c, "cancel_request", { id: b.id })).status, "cancelled");
  // A decided request stays decided: the deck cannot flip a cancelled one.
  await deck("/device/decision", { method: "POST", body: JSON.stringify({ id: b.id, approve: true }) });
  assert.equal((await call(c, "get_decision", { id: b.id })).status, "cancelled");

  const e = await call(c, "request_approval", { title: "Pay rent", kind: "purchase", expires_in_s: 60 });
  clock.t += 61_000;
  assert.equal((await call(c, "get_decision", { id: e.id })).status, "expired");
  await c.close();
});

test("auth: wrong API key and wrong device token are rejected", async () => {
  const bad = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { authorization: "Bearer nope", "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(bad.status, 401);
  await assert.rejects(client("nope"));

  const r = await fetch(`${base}/device/pending`, { headers: { authorization: `Bearer ${API_KEY}` } });
  assert.equal(r.status, 401, "agent key must not work on the device API");
});

test("bad input is an error, not a crash", async () => {
  const c = await client();
  const r = await c.callTool({ name: "get_decision", arguments: { id: "00000000-0000-4000-8000-000000000000" } });
  assert.equal(r.isError, true);
  await assert.rejects(c.callTool({ name: "request_approval", arguments: { title: "" } }).then((x) => {
    if (x.isError) throw new Error("rejected");
  }));
  await c.close();
});

// Screen simulator: the no-hardware path people try first.
import { createScreenServer, listenScreen } from "../src/screen.js";

test("simulator: page loads, guards hold, a press approves", async () => {
  const queue = new ApprovalQueue();
  const srv = createScreenServer({ queue });
  const url = await listenScreen(srv, 0);
  try {
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /PRESS TO APPROVE/);

    const it = queue.request({ title: "Run rm -rf build/", kind: "code", agent: "claude-code" });
    const H = { "x-ts01-sim": "1", "content-type": "application/json" };

    assert.equal((await fetch(`${url}api/pending`)).status, 403, "no custom header -> refused");
    const evil = await fetch(`${url}api/decision`, {
      method: "POST",
      headers: { ...H, origin: "https://evil.example" },
      body: JSON.stringify({ id: it.id, approve: true }),
    });
    assert.equal(evil.status, 403, "foreign origin -> refused");
    assert.equal(queue.get(it.id).status, "pending");

    const p = await (await fetch(`${url}api/pending`, { headers: H })).json();
    assert.equal(p.items[0].id, it.id);

    const d = await fetch(`${url}api/decision`, { method: "POST", headers: H, body: JSON.stringify({ id: it.id, approve: true }) });
    assert.equal(d.status, 200);
    assert.equal(queue.get(it.id).status, "approved");
    assert.equal(queue.get(it.id).decided_by, "simulator");
  } finally {
    srv.close();
  }
});

test("simulator: busy port falls back to a free one", async () => {
  const a = createScreenServer({ queue: new ApprovalQueue() });
  const b = createScreenServer({ queue: new ApprovalQueue() });
  const ua = await listenScreen(a, 0);
  const port = Number(new URL(ua).port);
  const ub = await listenScreen(b, port);
  try {
    assert.notEqual(new URL(ub).port, String(port));
    assert.equal((await fetch(ub)).status, 200);
  } finally {
    a.close();
    b.close();
  }
});
