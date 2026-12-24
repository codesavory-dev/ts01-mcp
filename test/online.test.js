// The online connector, through a real MCP client and its full sign-in. Needs it running:
//   npm run online          (in one terminal)
//   npm run test:online     (in another)

import { test } from "node:test";
import assert from "node:assert/strict";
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
