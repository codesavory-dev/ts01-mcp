// TS-01 MCP server.
//
// Agent side (MCP, bearer API key):  POST /mcp  (streamable HTTP, stateless)
// Deck side (device token):          GET  /device/pending
//                                     POST /device/decision {id, approve}
// Health:                             GET  /health
//
// Four tools. None of them can approve anything: approval only comes from the
// deck. That keeps the human in the loop even if an agent misbehaves.

import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ApprovalQueue } from "./queue.js";

export const VERSION = "0.1.0";

const publicView = (it) =>
  it && {
    id: it.id,
    status: it.status,
    title: it.title,
    kind: it.kind,
    amount: it.amount,
    recipient: it.recipient,
    created_at: it.created_at,
    expires_at: it.expires_at,
    decided_at: it.decided_at,
    decided_by: it.decided_by,
  };

const ok = (obj) => ({
  content: [{ type: "text", text: JSON.stringify(obj) }],
  structuredContent: obj,
});
const fail = (msg) => ({ isError: true, content: [{ type: "text", text: msg }] });

export function buildMcp(queue, { screenUrl } = {}) {
  const mcp = new McpServer({ name: "thirdstop-ts01", version: VERSION });

  mcp.registerTool(
    "request_approval",
    {
      title: "Ask on the deck",
      description:
        "Show an action on the user's TS-01 deck and ask them to approve it with a fingerprint press. " +
        "Returns an id with status pending. Do not run the action until get_decision says approved. " +
        "If any detail changes (price, recipient, scope), file a new request.",
      inputSchema: {
        title: z.string().min(1).max(80).describe("Short headline shown big on the e-ink screen, e.g. 'Send email to Priya'"),
        detail: z.string().max(600).optional().describe("Exactly what will happen, shown when the user slides to read"),
        kind: z.enum(ApprovalQueue.kinds).optional().describe("Type of action"),
        amount: z.string().max(40).optional().describe("Price with currency, for purchases, e.g. 'USD 24.99'"),
        recipient: z.string().max(120).optional().describe("Who receives it, for emails and messages"),
        agent: z.string().max(40).optional().describe("Name of the asking agent, e.g. 'claude-code'"),
        expires_in_s: z.number().int().min(10).max(86400).optional().describe("Seconds before the request expires. Default 900"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (a) => {
      try {
        const it = queue.request({
          title: a.title,
          detail: a.detail,
          kind: a.kind,
          amount: a.amount ?? null,
          recipient: a.recipient ?? null,
          agent: a.agent,
          ttlS: a.expires_in_s,
        });
        // In simulator mode, tell the agent where the user can see and press it.
        return ok(screenUrl ? { ...publicView(it), screen_url: screenUrl } : publicView(it));
      } catch (e) {
        return fail(e.message);
      }
    },
  );

  mcp.registerTool(
    "get_decision",
    {
      title: "Check the decision",
      description:
        "Read the status of a request: pending, approved, denied, expired or cancelled. " +
        "Only treat the action as allowed when status is approved.",
      inputSchema: {
        id: z.string().uuid().describe("Id returned by request_approval"),
        wait_s: z.number().int().min(0).max(50).optional().describe("Wait up to this many seconds for a decision before answering. Default 0"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id, wait_s }) => {
      const it = await queue.waitFor(id, wait_s ?? 0);
      return it ? ok(publicView(it)) : fail(`no request with id ${id}`);
    },
  );

  mcp.registerTool(
    "list_pending",
    {
      title: "List what is waiting",
      description: "List requests still waiting on the deck, oldest first.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const items = queue.pending().map(publicView);
      return ok({ count: items.length, items });
    },
  );

  mcp.registerTool(
    "cancel_request",
    {
      title: "Take it off the deck",
      description: "Withdraw a pending request, for example when the plan changed. Has no effect once decided.",
      inputSchema: { id: z.string().uuid().describe("Id returned by request_approval") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const it = queue.cancel(id);
      return it ? ok(publicView(it)) : fail(`no request with id ${id}`);
    },
  );

  return mcp;
}

function tokenMatches(header, expected) {
  if (!expected) return false;
  const m = /^Bearer\s+(.+)$/i.exec(header || "");
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

const send = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
};

export function createHttpServer({ queue = new ApprovalQueue(), apiKey, deviceToken, screenUrl }) {
  if (!apiKey || !deviceToken) throw new Error("apiKey and deviceToken are required");

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    try {
      if (url.pathname === "/health" && req.method === "GET") {
        return send(res, 200, { ok: true, name: "thirdstop-ts01", version: VERSION });
      }

      if (url.pathname === "/mcp") {
        if (!tokenMatches(req.headers.authorization, apiKey)) {
          res.setHeader("www-authenticate", 'Bearer realm="ts01"');
          return send(res, 401, { error: "unauthorized" });
        }
        if (req.method !== "POST") return send(res, 405, { error: "use POST (stateless streamable HTTP)" });
        const body = await readJson(req);
        const mcp = buildMcp(queue, { screenUrl });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on("close", () => {
          transport.close();
          mcp.close();
        });
        await mcp.connect(transport);
        return transport.handleRequest(req, res, body);
      }

      if (url.pathname.startsWith("/device/")) {
        if (!tokenMatches(req.headers.authorization, deviceToken)) return send(res, 401, { error: "unauthorized" });
        if (url.pathname === "/device/pending" && req.method === "GET") {
          // The deck gets the full detail so the user can read exactly what runs.
          return send(res, 200, { items: queue.pending() });
        }
        if (url.pathname === "/device/decision" && req.method === "POST") {
          const b = (await readJson(req)) || {};
          if (typeof b.id !== "string" || typeof b.approve !== "boolean") {
            return send(res, 400, { error: "need {id: string, approve: boolean}" });
          }
          const it = queue.decide(b.id, b.approve, "deck_fingerprint");
          return it ? send(res, 200, publicView(it)) : send(res, 404, { error: "unknown id" });
        }
      }

      return send(res, 404, { error: "not found" });
    } catch (e) {
      if (!res.headersSent) send(res, 400, { error: e.message });
    }
  });

  return { server, queue };
}
