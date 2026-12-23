import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { buildMcp } from "../src/server.js";
import { ApprovalQueue } from "../src/queue.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const root = new URL("..", import.meta.url).pathname;
const main = `${root}plugin/server/main.mjs`;
const read = (p) => readFileSync(root + p, "utf8");

async function connect(t) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: "node", args: [main], cwd: "/" }));
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return r.isError ? { error: r.content[0].text } : r.structuredContent;
  };
  return { client, call };
}
const press = (url, id, approve, headers = { "x-ts01-sim": "1" }) =>
  fetch(`${url}api/decision`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ id, approve }) });

test("plugin copies match src", () => {
  assert.equal(read("plugin/server/queue.mjs"), read("src/queue.js"));
  assert.equal(read("plugin/server/screen.mjs"), read("src/screen.js"));
  assert.equal(read("plugin/LICENSE"), read("LICENSE"));
});

test("plugin offers the same tools as the package", async (t) => {
  const { client } = await connect(t);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const ref = new Client({ name: "ref", version: "1" });
  await buildMcp(new ApprovalQueue()).connect(a);
  await ref.connect(b);
  t.after(() => ref.close());
  const shape = async (c) =>
    (await c.listTools()).tools.map((x) => [x.name, x.title, Object.keys(x.inputSchema.properties ?? {}), x.annotations.readOnlyHint]);
  assert.deepEqual(await shape(client), await shape(ref));
});

test("approve and deny reach the agent, waiting ends on the press", async (t) => {
  const { call } = await connect(t);
  for (const [approve, status] of [[true, "approved"], [false, "denied"]]) {
    const req = await call("request_approval", { title: "Delete build", detail: "rm -rf build", kind: "code" });
    assert.equal(req.status, "pending");
    const started = Date.now();
    const waiting = call("get_decision", { id: req.id, wait_s: 20 });
    assert.equal((await press(req.screen_url, req.id, approve)).status, 200);
    assert.equal((await waiting).status, status);
    assert.ok(Date.now() - started < 5000);
  }
  assert.equal((await call("list_pending")).count, 0);
});

test("the screen refuses other pages, a decision can't be changed", async (t) => {
  const { call } = await connect(t);
  const req = await call("request_approval", { title: "x" });
  assert.equal((await press(req.screen_url, req.id, true, {})).status, 403);
  assert.equal((await press(req.screen_url, req.id, true, { "x-ts01-sim": "1", origin: "https://evil.example" })).status, 403);
  assert.equal((await call("cancel_request", { id: req.id })).status, "cancelled");
  await press(req.screen_url, req.id, true);
  assert.equal((await call("get_decision", { id: req.id })).status, "cancelled");
});

test("bad input is refused", async (t) => {
  const { client, call } = await connect(t);
  for (const args of [{}, { title: " " }, { title: "x".repeat(81) }, { title: "x", kind: "nuke" }, { title: "x", expires_in_s: 1 }, { title: "x", approve: true }]) {
    assert.ok((await call("request_approval", args)).error, JSON.stringify(args));
  }
  assert.match((await call("get_decision", { id: "nope" })).error, /no request/);
  await assert.rejects(client.callTool({ name: "approve", arguments: {} }), /unknown tool/);
});

test("the program exits when the app closes, even with the screen open", async () => {
  const p = spawn("node", [main]);
  p.stdin.write('not json\n{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"request_approval","arguments":{"title":"x"}}}\n');
  let out = "";
  for await (const chunk of p.stdout) {
    out += chunk;
    if (out.split("\n").length > 2) break;
  }
  assert.match(out, /-32700/);
  assert.match(out, /screen_url/);
  p.stdin.end();
  const [code] = p.exitCode === null ? await once(p, "exit") : [p.exitCode];
  assert.equal(code, 0);
});
