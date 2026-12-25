// TS-01 online connector: a remote MCP server on Cloudflare Workers.
//
//   POST /mcp        MCP streamable HTTP, stateless, needs a token from sign-in
//   GET  /authorize  Claude connects: consent, then Google (signin.js)
//   GET  /r/<id>     the page where the user approves or denies
//   *    /api/r/<id> what that page calls; needs the user's own session cookie
//   *    /hook/...   the gate: a paired computer files held actions (hook.js)
//   GET  /pair       the page where the user pairs a computer
//   GET  /inbox      the page that lists what waits for the user
//
// Every request lives in its own Durable Object, named by a random id, and
// belongs to the Google account that Claude is connected with. Only that account
// can see it, answer it or read the answer. No tool can approve: only the page can.

import { DurableObject } from "cloudflare:workers";
import { OAuthProvider, insufficientScope } from "@cloudflare/workers-oauth-provider";
import { alerts, computers, confirmPairing, hookApi, inbox, leaveInbox, statsPage } from "./hook.js";
export { GateStats, Inbox } from "./hook.js";
export { PushKey } from "./push.js";
import { HOME, PRIVACY, inboxPage, pairPage, requestPage } from "./pages.js";
import { SCOPE, sessionUser, signIn } from "./signin.js";
import { UUID, json, page, readBody } from "./util.js";

const VERSION = "0.4.0";
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const KINDS = ["email", "message", "purchase", "booking", "code", "other"];
const DEFAULT_TTL_S = 900;
const MAX_TTL_S = 86400;
const MAX_WAIT_S = 25;
const KEEP_AFTER_MS = 60 * 60 * 1000; // status only; the text goes at once

export class ApprovalRequest extends DurableObject {
  waiters = new Set();

  async create(item, owner) {
    await this.ctx.storage.put({ item, owner });
    await this.ctx.storage.setAlarm(Date.parse(item.expires_at));
    return item;
  }

  isOwner = async (user) => Boolean(user) && user === (await this.ctx.storage.get("owner"));

  // The request as it stands now. A late alarm must not leave a stale "pending".
  async read() {
    const item = await this.ctx.storage.get("item");
    if (item?.status === "pending" && Date.now() >= Date.parse(item.expires_at)) return this.settle(item, "expired");
    return item;
  }

  // Ends a request: keeps the status for an hour, drops everything the agent wrote.
  // A gate request also keeps its hash, so the hook can tell which action was answered.
  async settle({ id, created_at, expires_at, hash }, status) {
    const item = { id, status, created_at, expires_at, decided_at: new Date().toISOString(), ...(hash && { hash }) };
    await this.ctx.storage.put("item", item);
    await this.ctx.storage.setAlarm(Date.now() + KEEP_AFTER_MS);
    for (const wake of [...this.waiters]) wake();
    return item;
  }

  async wait(owner, seconds) {
    if (!(await this.isOwner(owner))) return undefined;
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

  async cancel(owner) {
    if (!(await this.isOwner(owner))) return undefined;
    const item = await this.read();
    return item?.status === "pending" ? this.settle(item, "cancelled") : item;
  }

  // Page side.
  async open(user) {
    const item = await this.read();
    if (!item) return { code: 404 };
    if (!(await this.isOwner(user))) return { code: 403 };
    return { code: 200, item: item.status === "pending" ? item : { status: item.status } };
  }

  async decide(user, approve) {
    const seen = await this.open(user);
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

const newNonce = () => crypto.randomUUID().replaceAll("-", "");
const stub = (env, id) => env.REQUESTS.get(env.REQUESTS.idFromName(id));

const idArg = { type: "string", minLength: 36, maxLength: 36, description: "Id returned by request_approval" };

const TOOLS = [
  {
    name: "request_approval",
    title: "Ask for approval",
    description:
      "Creates a page that shows the user one action and lets them approve or deny it. Runs nothing itself. " +
      "Returns an id with status pending, and approval_url, the page the user opens to decide, signed in with the same Google account. " +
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
    async run(a, env, user) {
      const id = crypto.randomUUID();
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
      await stub(env, id).create(item, user);
      return { ...agentView(item), approval_url: `${env.ORIGIN}/r/${id}` };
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
    run: async (a, env, user) => found(a.id, () => stub(env, a.id).wait(user, a.wait_s ?? 0)),
  },
  {
    name: "cancel_request",
    title: "Cancel a request",
    description: "Withdraws a pending request and deletes its text. Has no effect once the user has decided.",
    inputSchema: { type: "object", properties: { id: idArg }, required: ["id"], additionalProperties: false },
    annotations: { title: "Cancel a request", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: async (a, env, user) => found(a.id, () => stub(env, a.id).cancel(user)),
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

async function callTool({ name, arguments: args = {} }, env, user) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw Object.assign(new Error(`unknown tool ${name}`), { code: -32602 });
  try {
    check(tool.inputSchema, args);
    const result = await tool.run(args, env, user);
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e.message }] };
  }
}

const METHODS = {
  initialize: ({ protocolVersion }, env) => ({
    protocolVersion: PROTOCOLS.includes(protocolVersion) ? protocolVersion : PROTOCOLS[0],
    capabilities: { tools: {} },
    serverInfo: { name: "thirdstop-ts01", title: "Thirdstop TS-01", version: VERSION, websiteUrl: `${env.ORIGIN}/` },
  }),
  ping: () => ({}),
  "tools/list": () => ({ tools: TOOLS.map(({ run, ...tool }) => tool) }),
  "tools/call": callTool,
};

const rpcError = (code, id, rpc, message) => json(code, { jsonrpc: "2.0", id, error: { code: rpc, message } });

async function mcp(request, env, user) {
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
    return json(200, { jsonrpc: "2.0", id: msg.id, result: await method(msg.params ?? {}, env, user) });
  } catch (e) {
    return rpcError(200, msg.id, e.code ?? -32603, e.message);
  }
}

// SameSite=Strict keeps the cookie off other sites' requests. The Origin check
// and the custom header, which needs a CORS preflight we never grant, back it up.
async function pageUser(request, env) {
  const from = request.headers.get("origin");
  if (!request.headers.has("x-ts01") || (from && from !== env.ORIGIN)) return { refused: json(403, { error: "not allowed" }) };
  const user = await sessionUser(request, env);
  return user ? { user } : { refused: json(401, { error: "sign in" }) };
}

async function pageApi(request, env, id) {
  const { user, refused } = await pageUser(request, env);
  if (refused) return refused;
  let out;
  if (request.method === "GET") out = await stub(env, id).open(user);
  else if (request.method === "POST") {
    const body = await readBody(request).catch(() => null);
    if (typeof body?.approve !== "boolean") return json(400, { error: "need {approve: true or false}" });
    out = await stub(env, id).decide(user, body.approve);
    if (out.code === 200 || out.code === 404) await leaveInbox(env, user, id);
  } else return json(405, { error: "use GET or POST" });
  return json(out.code, out.item ?? { error: out.code === 404 ? "not found" : "another account" });
}

// The /pair page confirms a pairing code for the signed-in account.
async function pairApi(request, env) {
  const { user, refused } = await pageUser(request, env);
  if (refused) return refused;
  if (request.method !== "POST") return json(405, { error: "use POST" });
  const body = await readBody(request).catch(() => null);
  return confirmPairing(env, user, body?.code);
}

// Everything except /mcp and the token endpoint, which the OAuth library answers.
const site = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const api = pathname.match(/^\/api\/r\/([^/]+)$/)?.[1];
    if (api) return UUID.test(api) ? pageApi(request, env, api) : json(404, { error: "not found" });
    if (pathname.startsWith("/hook/")) return hookApi(request, env, stub);
    if (pathname === "/api/pair") return pairApi(request, env);
    if (["/api/inbox", "/api/computers", "/api/alerts"].includes(pathname)) {
      const { user, refused } = await pageUser(request, env);
      if (refused) return refused;
      if (pathname === "/api/computers") return computers(request, env, user);
      if (pathname === "/api/alerts") return alerts(request, env, user);
      return request.method === "GET" ? inbox(request, env, user) : json(405, { error: "use GET" });
    }
    if (pathname === "/stats.json") return statsPage(env);
    const response = await signIn(request, env);
    if (response) return response;
    if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "use GET" });
    if (pathname === "/") return page(HOME);
    if (pathname === "/privacy") return page(PRIVACY);
    if (pathname === "/pair" || pathname === "/inbox") {
      const nonce = newNonce();
      return page((pathname === "/pair" ? pairPage : inboxPage)(nonce), { nonce });
    }
    if (UUID.test(pathname.match(/^\/r\/([^/]+)$/)?.[1] ?? "")) {
      const nonce = newNonce();
      return page(requestPage(nonce), { nonce });
    }
    return json(404, { error: "not found" });
  },
};

const signedInMcp = {
  fetch(request, env, ctx) {
    if (!ctx.auth.scope.includes(SCOPE)) return insufficientScope(ctx.auth, [SCOPE]);
    return mcp(request, env, ctx.props.user);
  },
};

let provider;
const oauth = (env) =>
  (provider ??= new OAuthProvider({
    apiRoute: "/mcp",
    apiHandler: signedInMcp,
    defaultHandler: site,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    scopesSupported: [SCOPE],
    requiredScopes: [SCOPE],
    resourceMetadata: { resource: `${env.ORIGIN}/mcp`, authorization_servers: [env.ORIGIN], resource_name: "Thirdstop TS-01" },
    // Apps identify themselves by a web address they control. Open registration
    // stays off: it would let anyone write to our storage under any name.
    clientIdMetadataDocumentEnabled: true,
    // A token can ask and read answers, never approve, so 12 hours is enough care.
    accessTokenTTL: 12 * 60 * 60,
    onError: () => {}, // no logs
  }));

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // The worker's workers.dev address serves the hook API only. Programs on a
    // paired computer call it there, because the zone's bot challenge stops
    // anything that is not a browser. Every other path goes to the main address.
    const side = url.origin !== env.ORIGIN;
    if (side && !url.pathname.startsWith("/hook/")) return Response.redirect(env.ORIGIN + url.pathname + url.search, 308);
    const { success } = await env.LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "local" });
    if (!success) return json(429, { error: "Too many requests. Try again in a minute." }, { "retry-after": "60" });
    if (side) return hookApi(request, env, stub);
    return oauth(env).fetch(request, env, ctx);
  },
};
