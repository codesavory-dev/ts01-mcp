// The online connector, through a real MCP client. Needs it running:
//   npm run online          (in one terminal)
//   npm run test:online     (in another)

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.ONLINE_URL;
const it = (name, fn) => test(name, { skip: BASE ? false : "set ONLINE_URL", concurrency: true }, fn);

async function connect() {
  const c = new Client({ name: "test", version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`)));
  return async (name, args) => {
    const r = await c.callTool({ name, arguments: args });
    return r.isError ? { error: r.content[0].text } : r.structuredContent;
  };
}
const press = (url, body, headers = {}) => {
  const u = new URL(url);
  return fetch(`${BASE}/api${u.pathname}`, {
    method: body ? "POST" : "GET",
    headers: { "x-ts01-key": u.hash.slice(1), "content-type": "application/json", ...headers },
    body: body && JSON.stringify(body),
  });
};

it("every tool has a title and hints, and none can approve", async () => {
  const c = new Client({ name: "test", version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`)));
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["request_approval", "get_decision", "cancel_request"]);
  for (const t of tools) assert.ok(t.title && typeof t.annotations.readOnlyHint === "boolean");
});

for (const [approve, status] of [[true, "approved"], [false, "denied"]]) {
  it(`a waiting agent hears ${status}, and the text is gone after`, async () => {
    const call = await connect();
    const r = await call("request_approval", { title: "Send it", detail: "secret detail" });
    assert.equal(r.status, "pending");
    assert.equal((await (await press(r.approval_url)).json()).detail, "secret detail");
    const started = Date.now();
    const waiting = call("get_decision", { id: r.id, wait_s: 20 });
    await new Promise((ok) => setTimeout(ok, 500));
    assert.equal((await press(r.approval_url, { approve })).status, 200);
    assert.equal((await waiting).status, status);
    assert.ok(Date.now() - started < 5000, "the wait ends with the press");
    assert.deepEqual(await (await press(r.approval_url)).json(), { status });
    // A second press can't change the answer.
    assert.deepEqual(await (await press(r.approval_url, { approve: !approve })).json(), { status });
  });
}

it("a wrong key or another site can't read or press", async () => {
  const call = await connect();
  const r = await call("request_approval", { title: "Mine", detail: "private" });
  const wrong = r.approval_url.replace(/#.*/, `#${"0".repeat(32)}`);
  for (const res of [await press(wrong), await press(wrong, { approve: true }), await press(r.approval_url, { approve: true }, { origin: "https://evil.example" })]) {
    assert.equal(res.status, 403);
    assert.ok(!(await res.text()).includes("private"));
  }
  assert.equal((await call("get_decision", { id: r.id })).status, "pending");
});

it("cancelled and expired requests can't be approved", async () => {
  const call = await connect();
  const a = await call("request_approval", { title: "A" });
  assert.equal((await call("cancel_request", { id: a.id })).status, "cancelled");
  assert.deepEqual(await (await press(a.approval_url, { approve: true })).json(), { status: "cancelled" });
  const b = await call("request_approval", { title: "B", expires_in_s: 10 });
  assert.equal((await call("get_decision", { id: b.id, wait_s: 15 })).status, "expired");
  assert.deepEqual(await (await press(b.approval_url, { approve: true })).json(), { status: "expired" });
});

it("bad input gets a clear error", async () => {
  const call = await connect();
  assert.match((await call("request_approval", { title: " " })).error, /title is empty/);
  assert.match((await call("request_approval", { title: "x", kind: "nope" })).error, /kind must be one of/);
  assert.match((await call("get_decision", { id: crypto.randomUUID() })).error, /No request with id/);
  assert.equal((await fetch(`${BASE}/mcp`, { method: "POST", body: "{" })).status, 400);
  assert.equal((await fetch(`${BASE}/mcp`)).status, 405);
});

it("pages carry safety headers and the link page can't be framed", async () => {
  for (const path of ["/", "/privacy", `/r/${crypto.randomUUID()}`]) {
    const res = await fetch(BASE + path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  }
});
