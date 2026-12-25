// The online connector, through a real MCP client and its full sign-in. Needs it running:
//   npm run online          (in one terminal)
//   npm run test:online     (in another)

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.ONLINE_URL;
const it = (name, fn) => test(name, { skip: BASE ? false : "set ONLINE_URL", concurrency: true }, fn);
const { codeFor } = BASE ? await import("./fake-google.js") : {};

// A small browser: keeps cookies, never follows redirects by itself.
function browser() {
  const jar = new Map();
  return async (url, init = {}) => {
    const res = await fetch(url, { redirect: "manual", ...init, headers: { ...init.headers, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (const c of res.headers.getSetCookie()) {
      const [, k, v] = c.match(/^([^=]+)=([^;]*)/);
      /max-age=0/i.test(c) ? jar.delete(k) : jar.set(k, v);
    }
    return res;
  };
}
const goes = (res) => res.headers.get("location");
const back = (googleUrl, sub) =>
  `${BASE}/callback?${new URLSearchParams({ state: new URL(googleUrl).searchParams.get("state"), code: codeFor(googleUrl, sub) })}`;
const answer = (html, decision) => ({
  method: "POST",
  headers: { origin: BASE },
  body: new URLSearchParams({ handle: html.match(/name="handle" value="([^"]+)"/)[1], decision }),
});

// Claude Code's own public identity document, so this is the path real users take.
function claude() {
  let verifier, tokens;
  const p = {
    redirectUrl: "http://localhost:3118/callback",
    clientMetadataUrl: "https://claude.ai/oauth/claude-code-client-metadata",
    clientMetadata: { client_name: "test", redirect_uris: ["http://localhost:3118/callback"] },
    info: undefined,
    clientInformation: () => p.info,
    saveClientInformation: (i) => void (p.info = i),
    tokens: () => tokens,
    saveTokens: (t) => void (tokens = t),
    redirectToAuthorization: (u) => void (p.url = u.href),
    saveCodeVerifier: (v) => void (verifier = v),
    codeVerifier: () => verifier,
  };
  return p;
}

async function connect(sub, go = browser()) {
  const auth = claude();
  const url = new URL(`${BASE}/mcp`);
  const first = new StreamableHTTPClientTransport(url, { authProvider: auth });
  await assert.rejects(new Client({ name: "test", version: "1.0.0" }).connect(first), /Unauthorized/);
  const html = await (await go(auth.url)).text();
  const google = goes(await go(auth.url.split("?")[0], answer(html, "allow")));
  const done = goes(await go(back(google, sub)));
  await first.finishAuth(new URL(done).searchParams.get("code"));
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(url, { authProvider: auth }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return r.isError ? { error: r.content[0].text } : r.structuredContent;
  };
  return { client, call, go, auth, html };
}
const press = (go, url, body, headers = {}) =>
  go(`${BASE}/api${new URL(url).pathname}`, {
    method: body ? "POST" : "GET",
    headers: { "x-ts01": "1", "content-type": "application/json", ...headers },
    body: body && JSON.stringify(body),
  });

it("no token, no access", async () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  for (const headers of [{}, { authorization: "Bearer a:b:c" }]) {
    const res = await fetch(`${BASE}/mcp`, { method: "POST", headers, body });
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate"), /resource_metadata=/);
  }
  assert.equal((await fetch(`${BASE}/oauth/register`, { method: "POST", body: "{}" })).status, 405);
});

it("consent names the app, and every tool has a title and hints", async () => {
  const { client, html } = await connect("ana");
  assert.match(html, /Claude Code/);
  assert.match(html, /claude\.ai/);
  assert.match(html, /app on this computer/);
  assert.match(html, /<button[^>]*value="allow"[^>]*><img src="\/img\/google-g\.png"[^>]*>Sign in with Google</);
  assert.match(html, /accounts\.google\.com/);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["request_approval", "get_decision", "cancel_request"]);
  for (const t of tools) assert.ok(t.title && typeof t.annotations.readOnlyHint === "boolean");
});

for (const [approve, status] of [[true, "approved"], [false, "denied"]]) {
  it(`a waiting agent hears ${status}, and the text is gone after`, async () => {
    const { call, go } = await connect("ana");
    const r = await call("request_approval", { title: "Send it", detail: "secret detail" });
    assert.equal((await (await press(go, r.approval_url)).json()).detail, "secret detail");
    const started = Date.now();
    const waiting = call("get_decision", { id: r.id, wait_s: 20 });
    await new Promise((ok) => setTimeout(ok, 500));
    assert.equal((await press(go, r.approval_url, { approve })).status, 200);
    assert.equal((await waiting).status, status);
    assert.ok(Date.now() - started < 5000, "the wait ends with the press");
    assert.deepEqual(await (await press(go, r.approval_url)).json(), { status });
    assert.deepEqual(await (await press(go, r.approval_url, { approve: !approve })).json(), { status });
  });
}

it("another account, no account, the agent's token or another site can't read or press", async () => {
  const ana = await connect("ana");
  const ben = await connect("ben");
  const r = await ana.call("request_approval", { title: "Mine", detail: "private" });
  const bearer = { authorization: `Bearer ${ana.auth.tokens().access_token}` };
  for (const [code, ...args] of [
    [403, ben.go, r.approval_url],
    [403, ben.go, r.approval_url, { approve: true }],
    [401, browser(), r.approval_url, { approve: true }],
    [401, browser(), r.approval_url, { approve: true }, bearer],
    [403, ana.go, r.approval_url, { approve: true }, { origin: "https://evil.example" }],
  ]) {
    const res = await press(...args);
    assert.equal(res.status, code);
    assert.ok(!(await res.text()).includes("private"));
  }
  assert.match((await ben.call("get_decision", { id: r.id })).error, /No request/);
  assert.match((await ben.call("cancel_request", { id: r.id })).error, /No request/);
  assert.equal((await ana.call("get_decision", { id: r.id })).status, "pending");
});

it("opening a link signs in and comes back to it, only in the same browser", async () => {
  const { call } = await connect("ana");
  const r = await call("request_approval", { title: "Phone" });
  const phone = browser();
  const google = goes(await phone(`${BASE}/login?r=${r.id}`));
  assert.equal(new URL(google).searchParams.get("scope"), "openid");
  assert.equal((await browser()(back(google, "ana"))).status, 400, "a stolen sign-in link is useless elsewhere");
  assert.equal(goes(await phone(back(google, "ana"))), r.approval_url);
  assert.equal((await (await press(phone, r.approval_url)).json()).title, "Phone");
  assert.equal((await browser()(`${BASE}/login?r=https://evil.example`)).status, 400);
});

it("a forged session or consent is refused", async () => {
  const { call, auth } = await connect("ana");
  const r = await call("request_approval", { title: "x" });
  const fake = Buffer.from(JSON.stringify({ user: "ana", exp: Date.now() + 1e6 })).toString("base64url");
  const res = await fetch(`${BASE}/api${new URL(r.approval_url).pathname}`, { headers: { "x-ts01": "1", cookie: `__Host-ts01-session=${fake}.AAAA` } });
  assert.equal(res.status, 401);
  const html = await (await browser()(auth.url)).text();
  assert.equal((await browser()(`${BASE}/authorize`, answer(html, "allow"))).status, 400, "consent from another browser");
  const go = browser();
  const denied = goes(await go(`${BASE}/authorize`, answer(await (await go(auth.url)).text(), "deny")));
  assert.match(denied, /^http:\/\/localhost:3118\/callback\?.*access_denied/);
});

it("cancelled and expired requests can't be approved", async () => {
  const { call, go } = await connect("ana");
  const a = await call("request_approval", { title: "A" });
  assert.equal((await call("cancel_request", { id: a.id })).status, "cancelled");
  assert.deepEqual(await (await press(go, a.approval_url, { approve: true })).json(), { status: "cancelled" });
  const b = await call("request_approval", { title: "B", expires_in_s: 10 });
  assert.equal((await call("get_decision", { id: b.id, wait_s: 15 })).status, "expired");
  assert.deepEqual(await (await press(go, b.approval_url, { approve: true })).json(), { status: "expired" });
});

it("bad input gets a clear error", async () => {
  const { call } = await connect("ana");
  assert.match((await call("request_approval", { title: " " })).error, /title is empty/);
  assert.match((await call("request_approval", { title: "x", kind: "nope" })).error, /kind must be one of/);
  assert.match((await call("get_decision", { id: crypto.randomUUID() })).error, /No request with id/);
});

it("pages carry safety headers and can't be framed", async () => {
  for (const path of ["/", "/privacy", `/r/${crypto.randomUUID()}`]) {
    const res = await fetch(BASE + path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  }
});

// ---- the gate: pairing, the hook's API, and the real hook ---------------------

const { createHash, randomBytes } = await import("node:crypto");
const { spawn } = await import("node:child_process");
const sha = (text) => createHash("sha256").update(text).digest("hex");
const HASH = sha("an action");
const hook = (method, path, key, body) =>
  fetch(BASE + path, { method, headers: { "content-type": "application/json", ...(key && { authorization: `Bearer ${key}` }) }, body: body && JSON.stringify(body) });
const asPage = (go, path, body) =>
  go(BASE + path, { method: body ? "POST" : "GET", headers: { "x-ts01": "1", "content-type": "application/json" }, body: body && JSON.stringify(body) });

async function signedIn(sub) {
  const go = browser();
  const done = await go(back(goes(await go(`${BASE}/login?to=pair`)), sub));
  assert.equal(goes(done), `${BASE}/pair`);
  return go;
}
async function paired(sub, label = "test-mac") {
  const key = randomBytes(32).toString("base64url");
  const started = await (await hook("POST", "/hook/pair", null, { key_hash: sha(key), label })).json();
  const go = await signedIn(sub);
  assert.equal((await asPage(go, "/api/pair", { code: started.code })).status, 200);
  return { key, go, started };
}
const action = (over = {}) => ({ tool: "Bash", text: "rm -rf build", why: "Deletes files", hash: HASH, cwd: "/proj", ttl_s: 60, ...over });

it("gate: a computer is paired only by the signed-in account, with a code that works once", async () => {
  const key = randomBytes(32).toString("base64url");
  const res = await hook("POST", "/hook/pair", null, { key_hash: sha(key), label: "Ana's Mac" });
  const started = await res.json();
  assert.match(started.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(started.url, `${BASE}/pair#${started.code}`);
  assert.deepEqual(await (await hook("GET", "/hook/pair", key)).json(), { paired: false, label: null });
  assert.equal((await hook("POST", "/hook/request", key, action())).status, 401);

  const body = { code: started.code };
  assert.equal((await asPage(browser(), "/api/pair", body)).status, 401); // no session
  const go = await signedIn("ana-pair");
  assert.equal((await go(`${BASE}/api/pair`, { method: "POST", body: JSON.stringify(body) })).status, 403); // not from our page
  assert.equal((await asPage(go, "/api/pair", { code: "AAAA-AAAA" })).status, 404);
  assert.deepEqual(await (await asPage(go, "/api/pair", { code: started.code.toLowerCase().replace("-", " ") })).json(), { paired: true, label: "Ana's Mac" });
  assert.equal((await asPage(go, "/api/pair", body)).status, 404); // used
  assert.deepEqual(await (await hook("GET", "/hook/pair", key)).json(), { paired: true, label: "Ana's Mac" });
  assert.equal((await hook("POST", "/hook/pair", null, { key_hash: sha(key) })).status, 409);

  assert.equal((await hook("DELETE", "/hook/pair", key)).status, 200);
  assert.equal((await hook("POST", "/hook/request", key, action())).status, 401);
  const html = await (await fetch(`${BASE}/pair`)).text();
  assert.match(html, /Pair this computer\?/);
});

it("gate: a held action shows its exact text, and the answer carries its hash", async () => {
  const { key, go } = await paired("ana-gate");
  const filed = await (await hook("POST", "/hook/request", key, action())).json();
  assert.deepEqual(await (await hook("GET", `/hook/wait?id=${filed.id}&wait_s=0`, key)).json(), { id: filed.id, status: "pending", hash: HASH });
  assert.deepEqual((await (await asPage(go, "/api/inbox")).json()).requests.map((r) => r.id), [filed.id]);
  const seen = await (await press(go, filed.approval_url)).json();
  assert.equal(seen.detail, "rm -rf build");
  assert.equal(seen.title, "Deletes files");
  assert.equal(seen.agent, "Bash on test-mac");
  const started = Date.now();
  const waiting = hook("GET", `/hook/wait?id=${filed.id}`, key).then((r) => r.json());
  await new Promise((ok) => setTimeout(ok, 400));
  assert.equal((await press(go, filed.approval_url, { approve: true })).status, 200);
  assert.deepEqual(await waiting, { id: filed.id, status: "approved", hash: HASH });
  assert.ok(Date.now() - started < 5000, "the wait ends with the press");
  assert.deepEqual(await (await press(go, filed.approval_url)).json(), { status: "approved" }); // the text is gone
  assert.deepEqual((await (await asPage(go, "/api/inbox")).json()).requests, []);
});

it("gate: a pair key can file and read, and nothing else", async () => {
  const ana = await paired("ana-limits");
  const ben = await paired("ben-limits", "ben-pc");
  const filed = await (await hook("POST", "/hook/request", ana.key, action())).json();
  const api = `/api/r/${filed.id}`;
  // The key is not a session: it cannot press, with or without the page's header.
  for (const headers of [{}, { "x-ts01": "1" }]) {
    const res = await fetch(BASE + api, { method: "POST", headers: { authorization: `Bearer ${ana.key}`, "content-type": "application/json", ...headers }, body: '{"approve":true}' });
    assert.ok([401, 403].includes(res.status));
  }
  for (const path of ["/hook/approve", "/hook/decide", `/hook/request/${filed.id}`]) assert.equal((await hook("POST", path, ana.key, { id: filed.id, approve: true })).status, 404);
  // Another account: its key cannot read the answer, its browser cannot see or press.
  assert.equal((await hook("GET", `/hook/wait?id=${filed.id}&wait_s=0`, ben.key)).status, 404);
  assert.equal((await asPage(ben.go, api)).status, 403);
  assert.equal((await asPage(ben.go, api, { approve: true })).status, 403);
  assert.deepEqual((await (await asPage(ben.go, "/api/inbox")).json()).requests, []);
  assert.equal((await hook("GET", `/hook/wait?id=${filed.id}&wait_s=0`, ana.key).then((r) => r.json())).status, "pending");
  // Bad keys and bad input.
  assert.equal((await hook("POST", "/hook/request", randomBytes(32).toString("base64url"), action())).status, 401);
  assert.equal((await hook("POST", "/hook/request", null, action())).status, 401);
  for (const bad of [{ hash: "abc" }, { text: "x".repeat(5000) }, { tool: "" }, { why: 5 }]) assert.equal((await hook("POST", "/hook/request", ana.key, action(bad))).status, 400, JSON.stringify(bad).slice(0, 40));
  assert.equal((await hook("GET", "/hook/wait?id=nope", ana.key)).status, 404);
});

for (const approve of [true, false]) {
  it(`gate: the real hook ${approve ? "runs the command after an approval" : "blocks the command after a deny"}`, async () => {
    const { key, go } = await paired(`ana-hook-${approve}`);
    const gate = new URL("../plugin/hooks/gate.mjs", import.meta.url).pathname;
    const home = mkdtempSync(join(tmpdir(), "ts01-home-"));
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude", "ts01-gate-projects.json"), '["/proj"]');
    const child = spawn("node", [gate], { env: { PATH: process.env.PATH, HOME: home, TS01_GATE_URL: BASE, TS01_GATE_KEY: key } });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    const closed = new Promise((ok) => child.on("close", ok));
    child.stdin.end(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm -rf build" }, cwd: "/proj" }));
    let requests = [];
    for (let i = 0; i < 40 && !requests.length; i++) {
      await new Promise((ok) => setTimeout(ok, 250));
      ({ requests } = await (await asPage(go, "/api/inbox")).json());
    }
    assert.equal(requests.length, 1, "the held action reached the inbox");
    const api = `/api/r/${requests[0].id}`;
    assert.equal((await (await asPage(go, api)).json()).detail, "rm -rf build");
    assert.equal(out, "", "the hook is still waiting");
    assert.equal((await asPage(go, api, { approve })).status, 200);
    await closed;
    assert.equal(JSON.parse(out).hookSpecificOutput.permissionDecision, approve ? "allow" : "deny");
  });
}

it("gate: the inbox hears a new action within seconds, and shows only what still waits", async () => {
  const { key, go } = await paired("ana-inbox");
  assert.deepEqual((await (await asPage(go, "/api/inbox")).json()).requests, []);
  const started = Date.now();
  const waiting = asPage(go, "/api/inbox?wait_s=20&have=").then((r) => r.json());
  await new Promise((ok) => setTimeout(ok, 400));
  const a = await (await hook("POST", "/hook/request", key, action())).json();
  assert.deepEqual((await waiting).requests.map((r) => r.id), [a.id]);
  assert.ok(Date.now() - started < 5000, "shown within 5 s");
  const b = await (await hook("POST", "/hook/request", key, action({ text: "git push --force", ttl_s: 10 }))).json();
  assert.deepEqual((await (await asPage(go, `/api/inbox?wait_s=20&have=${a.id}`)).json()).requests.map((r) => r.id).sort(), [a.id, b.id].sort());
  await press(go, a.approval_url, { approve: false });
  assert.deepEqual((await (await asPage(go, `/api/inbox?wait_s=20&have=${a.id},${b.id}`)).json()).requests.map((r) => r.id), [b.id]);
  assert.equal((await asPage(browser(), "/api/inbox")).status, 401);
  assert.equal((await fetch(`${BASE}/api/inbox`)).status, 403);
  const page = browser();
  assert.equal(goes(await page(back(goes(await page(`${BASE}/login?to=inbox`)), "ana-inbox"))), `${BASE}/inbox`);
  assert.match(await (await page(`${BASE}/inbox`)).text(), /Waiting for you/);
});

it("gate: the account lists its computers and can remove one", async () => {
  const { key, go } = await paired("ana-computers", "desk-mac");
  const other = await paired("ben-computers", "ben-pc");
  const { computers } = await (await asPage(go, "/api/computers")).json();
  assert.deepEqual(computers.map((c) => [c.id, c.label]), [[sha(key), "desk-mac"]]);
  assert.equal((await asPage(other.go, "/api/computers", { remove: sha(key) })).status, 404); // not theirs
  assert.equal((await hook("POST", "/hook/request", key, action())).status, 200);
  assert.equal((await asPage(go, "/api/computers", { remove: sha(key) })).status, 200);
  assert.equal((await hook("POST", "/hook/request", key, action())).status, 401);
  assert.deepEqual((await (await asPage(go, "/api/computers")).json()).computers, []);
});

it("gate: the weekly count goes up by one computer, however many actions it files", async () => {
  const week = async () => Object.values((await (await fetch(`${BASE}/stats.json`)).json()).active_computers_by_week).reduce((a, b) => a + b, 0);
  const { key } = await paired("ana-count");
  const before = await week();
  for (let i = 0; i < 3; i++) await hook("POST", "/hook/request", key, action());
  const after = await week();
  assert.ok(after >= before + 1, `${before} -> ${after}`);
  const text = JSON.stringify(await (await fetch(`${BASE}/stats.json`)).json());
  assert.match(text, /^\{"active_computers_by_week":\{("\d{4}-\d\d-\d\d":\d+,?)+\}\}$/); // numbers only
});

// ---- phone alerts -------------------------------------------------------------

const { createPublicKey, verify } = await import("node:crypto");
const { createServer } = await import("node:http");

// Stands in for Apple's or Google's push service, and keeps what it was sent.
async function pushService(status = 201) {
  const got = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    got.push({ path: req.url, headers: req.headers, body });
    res.writeHead(status).end();
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  server.unref();
  return { got, address: (name) => `http://127.0.0.1:${server.address().port}/${name}`, origin: `http://127.0.0.1:${server.address().port}` };
}
const until = async (ready) => {
  for (let i = 0; i < 40 && !ready(); i++) await new Promise((ok) => setTimeout(ok, 100));
};

it("alerts: a held action sends an empty, signed push to this account's devices only", async () => {
  const ana = await paired("ana-alerts");
  const ben = await signedIn("ben-alerts");
  const service = await pushService();
  const { key } = await (await asPage(ana.go, "/api/alerts")).json();
  assert.equal((await asPage(ana.go, "/api/alerts", { do: "on", address: service.address("ana") })).status, 200);
  assert.equal((await asPage(ben, "/api/alerts", { do: "on", address: service.address("ben") })).status, 200);
  await hook("POST", "/hook/request", ana.key, action());
  await until(() => service.got.length);
  await new Promise((ok) => setTimeout(ok, 300));
  assert.deepEqual(service.got.map((g) => g.path), ["/ana"]);
  const [{ headers, body }] = service.got;
  assert.equal(body, "", "nothing about the action leaves");
  assert.ok(Number(headers.ttl) > 50 && Number(headers.ttl) <= 60, "the alert dies with the request");
  assert.equal(headers.urgency, "high");
  const [, jwt, k] = headers.authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, key);
  const [head, claims, mac] = jwt.split(".");
  const raw = Buffer.from(key, "base64url");
  const pub = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") } });
  assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(mac, "base64url")));
  const said = JSON.parse(Buffer.from(claims, "base64url"));
  assert.equal(said.aud, service.origin);
  assert.ok(said.exp > Date.now() / 1000 && said.exp < Date.now() / 1000 + 86400);

  await asPage(ana.go, "/api/alerts", { do: "off", address: service.address("ana") });
  await hook("POST", "/hook/request", ana.key, action());
  await new Promise((ok) => setTimeout(ok, 600));
  assert.equal(service.got.length, 1, "off means off");
});

it("alerts: a device the push service has dropped is forgotten, and a dead service holds nothing up", async () => {
  const { key, go } = await paired("ana-gone");
  const service = await pushService(410);
  const address = service.address("old");
  await asPage(go, "/api/alerts", { do: "on", address });
  await asPage(go, "/api/alerts", { do: "on", address: "http://127.0.0.1:9/dead" });
  const filed = await hook("POST", "/hook/request", key, action());
  assert.equal(filed.status, 200);
  await until(() => service.got.length);
  await new Promise((ok) => setTimeout(ok, 300));
  await hook("POST", "/hook/request", key, action());
  await new Promise((ok) => setTimeout(ok, 600));
  assert.equal(service.got.length, 1);
  assert.deepEqual(await (await asPage(go, "/api/alerts", { do: "test", address })).json(), { result: "gone" });
});

it("alerts: only a signed-in page may set them, and only for a real push service", async () => {
  const { key, go } = await paired("ana-strict");
  const good = "https://fcm.googleapis.com/fcm/send/x";
  assert.equal((await asPage(browser(), "/api/alerts", { do: "on", address: good })).status, 401);
  assert.equal((await fetch(`${BASE}/api/alerts`, { headers: { authorization: `Bearer ${key}`, "x-ts01": "1" } })).status, 401);
  for (const address of ["https://example.com/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.dev/x", "https://evilpush.apple.com/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "file:///etc/passwd", 5, undefined])
    assert.equal((await asPage(go, "/api/alerts", { do: "on", address })).status, 400, String(address));
  for (const address of [good, "https://web.push.apple.com/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-by3p.notify.windows.com/w/?token=x"]) {
    assert.equal((await asPage(go, "/api/alerts", { do: "on", address })).status, 200, address);
    await asPage(go, "/api/alerts", { do: "off", address });
  }
  assert.equal((await asPage(go, "/api/alerts", { do: "sing", address: good })).status, 400);
});
