// TS-01 online connector: a remote MCP server on Cloudflare Workers, no dependencies.
//
//   POST /mcp        MCP streamable HTTP, stateless, no sign-in
//   GET  /r/<id>     the page where the user approves or denies
//   *    /api/r/<id> what that page calls; needs the secret key from the link
//
// Every request lives in its own Durable Object, named by a random id, so there
// is no list that could show one person's requests to another. The link's key
// sits after the # in the URL, which browsers never send in the page request.
// No tool can approve anything: only the page can.

import { DurableObject } from "cloudflare:workers";
import { HOME, PRIVACY, requestPage } from "./pages.js";

const VERSION = "0.1.0";
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const KINDS = ["email", "message", "purchase", "booking", "code", "other"];
const DEFAULT_TTL_S = 900;
const MAX_TTL_S = 86400;
const MAX_WAIT_S = 25;
const KEEP_AFTER_MS = 60 * 60 * 1000; // status only; the text goes at once
const MAX_BODY = 16384;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class ApprovalRequest extends DurableObject {
  waiters = new Set();

  async create(item, key) {
    await this.ctx.storage.put({ item, key });
    await this.ctx.storage.setAlarm(Date.parse(item.expires_at));
    return item;
  }

  // The request as it stands now. A late alarm must not leave a stale "pending".
  async read() {
    const item = await this.ctx.storage.get("item");
    if (item?.status === "pending" && Date.now() >= Date.parse(item.expires_at)) return this.settle(item, "expired");
    return item;
  }

  // Ends a request: keeps the status for an hour, drops everything the agent wrote.
  async settle({ id, created_at, expires_at }, status) {
    const item = { id, status, created_at, expires_at, decided_at: new Date().toISOString() };
    await this.ctx.storage.put("item", item);
    await this.ctx.storage.delete("key");
    await this.ctx.storage.setAlarm(Date.now() + KEEP_AFTER_MS);
    for (const wake of [...this.waiters]) wake();
    return item;
  }

  async wait(seconds) {
    const item = await this.read();
    if (item?.status !== "pending" || !seconds) return item;
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, seconds * 1000);
      this.waiters.add(done);
    });
    return this.read();
  }

  async cancel() {
    const item = await this.read();
    return item?.status === "pending" ? this.settle(item, "cancelled") : item;
  }

  // Page side. A decided request has no key any more, so it only shows its status.
  async open(key) {
    const item = await this.read();
    if (!item) return { code: 404 };
    if (item.status !== "pending") return { code: 200, item: { status: item.status } };
    return sameText(key, await this.ctx.storage.get("key")) ? { code: 200, item } : { code: 403 };
  }

  async decide(key, approve) {
    const seen = await this.open(key);
    if (seen.item?.status !== "pending") return seen;
    const { status } = await this.settle(seen.item, approve ? "approved" : "denied");
    return { code: 200, item: { status } };
  }

  async alarm() {
    const item = await this.ctx.storage.get("item");
    if (item?.status === "pending") await this.settle(item, "expired");
    else await this.ctx.storage.deleteAll();
  }
}

function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
const stub = (env, id) => env.REQUESTS.get(env.REQUESTS.idFromName(id));

const idArg = { type: "string", minLength: 36, maxLength: 36, description: "Id returned by request_approval" };

const TOOLS = [
  {
    name: "request_approval",
    title: "Ask for approval",
    description:
      "Creates a page that shows the user one action and lets them approve or deny it. Runs nothing itself. " +
      "Returns an id with status pending, and approval_url, the private page the user opens to decide. " +
      "One approval covers exactly the action shown.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 80, description: "Short headline, e.g. 'Send email to Priya'" },
        detail: { type: "string", maxLength: 600, description: "Exactly what will happen, such as the full command. No passwords or keys" },
        kind: { type: "string", enum: KINDS, description: "Type of action" },
        amount: { type: "string", maxLength: 40, description: "Price with currency, for purchases, e.g. 'USD 24.99'" },
        recipient: { type: "string", maxLength: 120, description: "Who receives it, for emails and messages" },
        agent: { type: "string", maxLength: 40, description: "Name of the asking agent, e.g. 'Claude'" },
        expires_in_s: { type: "integer", minimum: 10, maximum: MAX_TTL_S, description: "Seconds before the request expires. Default 900" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: { title: "Ask for approval", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(a, env, origin) {
      const id = crypto.randomUUID();
      const key = newKey();
      const now = Date.now();
      const item = {
        id,
        status: "pending",
        title: a.title.trim(),
        detail: a.detail ?? "",
        kind: a.kind ?? "other",
        amount: a.amount ?? null,
        recipient: a.recipient ?? null,
        agent: a.agent ?? "agent",
        created_at: new Date(now).toISOString(),
        expires_at: new Date(now + (a.expires_in_s ?? DEFAULT_TTL_S) * 1000).toISOString(),
      };
      await stub(env, id).create(item, key);
      return { ...agentView(item), approval_url: `${origin}/r/${id}#${key}` };
    },
  },
  {
    name: "get_decision",
    title: "Check the decision",
    description:
      "Reads the status of a request: pending, approved, denied, expired or cancelled. " +
      "Only approved means the user said yes. Statuses are kept for one hour after the decision.",
    inputSchema: {
      type: "object",
      properties: {
        id: idArg,
        wait_s: { type: "integer", minimum: 0, maximum: MAX_WAIT_S, description: "Wait up to this many seconds for a decision before answering. Default 0" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { title: "Check the decision", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    run: async (a, env) => found(a.id, () => stub(env, a.id).wait(a.wait_s ?? 0)),
  },
  {
    name: "cancel_request",
    title: "Cancel a request",
    description: "Withdraws a pending request and deletes its text. Has no effect once the user has decided.",
    inputSchema: { type: "object", properties: { id: idArg }, required: ["id"], additionalProperties: false },
    annotations: { title: "Cancel a request", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: async (a, env) => found(a.id, () => stub(env, a.id).cancel()),
  },
];

const agentView = ({ id, status, created_at, expires_at, decided_at = null }) => ({ id, status, created_at, expires_at, decided_at });

async function found(id, get) {
  const item = UUID.test(id) ? await get() : undefined;
  if (!item) throw new Error(`No request with id ${id}. It may be over an hour old. Create a new one with request_approval.`);
  return agentView(item);
}

// Checks arguments against the small part of JSON Schema that the tools above use.
function check(schema, args) {
  if (typeof args !== "object" || args === null || Array.isArray(args)) throw new Error("arguments must be an object");
  for (const key of schema.required ?? []) {
    if (args[key] === undefined) throw new Error(`${key} is required`);
  }
  for (const [key, value] of Object.entries(args)) {
    const s = Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
    if (!s) throw new Error(`unknown argument ${key}`);
    if (s.type === "integer") {
      if (!Number.isInteger(value) || value < s.minimum || value > s.maximum) {
        throw new Error(`${key} must be a whole number from ${s.minimum} to ${s.maximum}`);
      }
      continue;
    }
    if (typeof value !== "string") throw new Error(`${key} must be text`);
    if (s.enum && !s.enum.includes(value)) throw new Error(`${key} must be one of ${s.enum.join(", ")}`);
    if (s.minLength && !value.trim()) throw new Error(`${key} is empty`);
    if (s.maxLength && value.length > s.maxLength) throw new Error(`${key} is longer than ${s.maxLength} characters`);
  }
}

async function callTool({ name, arguments: args = {} }, env, origin) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw Object.assign(new Error(`unknown tool ${name}`), { code: -32602 });
  try {
    check(tool.inputSchema, args);
    const result = await tool.run(args, env, origin);
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e.message }] };
  }
}

const METHODS = {
  initialize: ({ protocolVersion }, env, origin) => ({
    protocolVersion: PROTOCOLS.includes(protocolVersion) ? protocolVersion : PROTOCOLS[0],
    capabilities: { tools: {} },
    serverInfo: { name: "thirdstop-ts01", title: "Thirdstop TS-01", version: VERSION, websiteUrl: `${origin}/` },
  }),
  ping: () => ({}),
  "tools/list": () => ({ tools: TOOLS.map(({ run, ...tool }) => tool) }),
  "tools/call": callTool,
};

const json = (code, body, headers = {}) =>
  new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const rpcError = (code, id, rpc, message) => json(code, { jsonrpc: "2.0", id, error: { code: rpc, message } });

async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Error("body is too large");
  return JSON.parse(text);
}

async function mcp(request, env, origin) {
  if (request.method !== "POST") return json(405, { error: "use POST" }, { allow: "POST" });
  let msg;
  try {
    msg = await readBody(request);
  } catch (e) {
    return rpcError(400, null, -32700, e instanceof SyntaxError ? "invalid JSON" : e.message);
  }
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return rpcError(400, null, -32600, "send one JSON-RPC message");
  if (msg.id === undefined || !msg.method) return new Response(null, { status: 202 }); // notification
  const method = Object.hasOwn(METHODS, msg.method) ? METHODS[msg.method] : undefined;
  if (!method) return rpcError(200, msg.id, -32601, `unknown method ${msg.method}`);
  try {
    return json(200, { jsonrpc: "2.0", id: msg.id, result: await method(msg.params ?? {}, env, origin) });
  } catch (e) {
    return rpcError(200, msg.id, e.code ?? -32603, e.message);
  }
}

// The custom header forces a CORS preflight that is never granted, so other sites can't call this.
async function pageApi(request, env, id, origin) {
  const key = request.headers.get("x-ts01-key");
  const from = request.headers.get("origin");
  if (!key || (from && from !== origin)) return json(403, { error: "not allowed" });
  let out;
  if (request.method === "GET") out = await stub(env, id).open(key);
  else if (request.method === "POST") {
    const body = await readBody(request).catch(() => null);
    if (typeof body?.approve !== "boolean") return json(400, { error: "need {approve: true or false}" });
    out = await stub(env, id).decide(key, body.approve);
  } else return json(405, { error: "use GET or POST" });
  return json(out.code, out.item ?? { error: out.code === 404 ? "not found" : "wrong link" });
}

function page(html, nonce = "") {
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        `default-src 'none'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` +
        (nonce && `; script-src 'nonce-${nonce}'`),
      ...(nonce && { "x-robots-tag": "noindex, nofollow" }),
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === "http:" && !["127.0.0.1", "localhost"].includes(url.hostname)) {
      url.protocol = "https:"; // never put a link's text on the wire unencrypted
      return Response.redirect(url.href, 308);
    }
    const { pathname, origin } = url;
    const { success } = await env.LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "local" });
    if (!success) return json(429, { error: "Too many requests. Try again in a minute." }, { "retry-after": "60" });
    if (pathname === "/mcp") return mcp(request, env, origin);
    const api = pathname.match(/^\/api\/r\/([^/]+)$/)?.[1];
    if (api) return UUID.test(api) ? pageApi(request, env, api, origin) : json(404, { error: "not found" });
    if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "use GET" });
    if (pathname === "/") return page(HOME);
    if (pathname === "/privacy") return page(PRIVACY);
    if (UUID.test(pathname.match(/^\/r\/([^/]+)$/)?.[1] ?? "")) {
      const nonce = newKey();
      return page(requestPage(nonce), nonce);
    }
    return json(404, { error: "not found" });
  },
};
