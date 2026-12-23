// TS-01 plugin server: MCP over stdio, no dependencies.
//
// Same four tools as the ts01-mcp package. None of them can approve anything:
// approval only comes from the screen. The screen is a page on 127.0.0.1 that
// starts with the first request, so nothing listens until it is needed.
//
// Everything stays in this process's memory. Nothing is sent anywhere.
// stdout belongs to MCP, so logs go to stderr.

import { createInterface } from "node:readline";
import { ApprovalQueue } from "./queue.mjs";
import { createScreenServer, listenScreen } from "./screen.mjs";

const VERSION = "0.1.0";
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const queue = new ApprovalQueue();
let screen; // promise for the screen URL, set by the first request
const openScreen = () => (screen ??= listenScreen(createScreenServer({ queue })));

const id = { type: "string", minLength: 1, maxLength: 64, description: "Id returned by request_approval" };

const TOOLS = [
  {
    name: "request_approval",
    title: "Ask on the deck",
    description:
      "Show an action on the user's TS-01 screen and ask them to approve it. " +
      "Returns an id with status pending, and the screen_url where the user can press. " +
      "Do not run the action until get_decision says approved. " +
      "If any detail changes (price, recipient, scope), file a new request.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 80, description: "Short headline shown big on the screen, e.g. 'Delete the build folder'" },
        detail: { type: "string", maxLength: 600, description: "Exactly what will happen, such as the full command" },
        kind: { type: "string", enum: ApprovalQueue.kinds, description: "Type of action" },
        amount: { type: "string", maxLength: 40, description: "Price with currency, for purchases, e.g. 'USD 24.99'" },
        recipient: { type: "string", maxLength: 120, description: "Who receives it, for emails and messages" },
        agent: { type: "string", maxLength: 40, description: "Name of the asking agent, e.g. 'claude-code'" },
        expires_in_s: { type: "integer", minimum: 10, maximum: 86400, description: "Seconds before the request expires. Default 900" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: { title: "Ask on the deck", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(a) {
      const screen_url = await openScreen();
      const { expires_in_s: ttlS, ...rest } = a;
      return { ...view(queue.request({ ...rest, ttlS })), screen_url };
    },
  },
  {
    name: "get_decision",
    title: "Check the decision",
    description:
      "Read the status of a request: pending, approved, denied, expired or cancelled. " +
      "Only treat the action as allowed when status is approved.",
    inputSchema: {
      type: "object",
      properties: {
        id,
        wait_s: { type: "integer", minimum: 0, maximum: 50, description: "Wait up to this many seconds for a decision before answering. Default 0" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { title: "Check the decision", readOnlyHint: true, openWorldHint: false },
    run: async (a) => found(await queue.waitFor(a.id, a.wait_s ?? 0), a.id),
  },
  {
    name: "list_pending",
    title: "List what is waiting",
    description: "List requests still waiting on the screen, oldest first.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "List what is waiting", readOnlyHint: true, openWorldHint: false },
    async run() {
      const items = queue.pending().map(view);
      return { count: items.length, items };
    },
  },
  {
    name: "cancel_request",
    title: "Take it off the deck",
    description: "Withdraw a pending request, for example when the plan changed. Has no effect once decided.",
    inputSchema: { type: "object", properties: { id }, required: ["id"], additionalProperties: false },
    annotations: { title: "Take it off the deck", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a) => found(queue.cancel(a.id), a.id),
  },
];

// What an agent may see. The detail text is left out: the agent wrote it.
function view({ detail, agent, ...rest }) {
  return rest;
}

function found(it, wanted) {
  if (!it) throw new Error(`no request with id ${wanted}`);
  return view(it);
}

// Checks arguments against the small part of JSON Schema that the tools above use.
function check(schema, args) {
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
    if (s.minLength && value.trim().length < s.minLength) throw new Error(`${key} is required`);
    if (s.maxLength && value.length > s.maxLength) throw new Error(`${key} is longer than ${s.maxLength} characters`);
  }
}

async function callTool({ name, arguments: args = {} }) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw Object.assign(new Error(`unknown tool ${name}`), { code: -32602 });
  try {
    check(tool.inputSchema, args);
    const result = await tool.run(args);
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e.message }] };
  }
}

const METHODS = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion: PROTOCOLS.includes(protocolVersion) ? protocolVersion : PROTOCOLS[0],
    capabilities: { tools: {} },
    serverInfo: { name: "thirdstop-ts01", version: VERSION },
  }),
  ping: () => ({}),
  "tools/list": () => ({ tools: TOOLS.map(({ run, ...tool }) => tool) }),
  "tools/call": callTool,
};

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

async function handle(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ id: null, error: { code: -32700, message: "invalid JSON" } });
  }
  if (msg?.id === undefined || !msg.method) return; // notification or response, nothing to answer
  const method = Object.hasOwn(METHODS, msg.method) ? METHODS[msg.method] : undefined;
  if (!method) return send({ id: msg.id, error: { code: -32601, message: `unknown method ${msg.method}` } });
  try {
    send({ id: msg.id, result: await method(msg.params ?? {}) });
  } catch (e) {
    send({ id: msg.id, error: { code: e.code ?? -32603, message: e.message } });
  }
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => line.trim() && handle(line));
input.on("close", () => process.exit(0)); // the app closed, so close the screen too
