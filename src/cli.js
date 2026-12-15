#!/usr/bin/env node
// Run the TS-01 MCP server.
//
//   node src/cli.js --stdio            Claude Code and other local agents. Starts the
//                                      screen simulator at http://127.0.0.1:8788/
//                                      (no hardware needed). Add --no-sim to skip it.
//   TS01_API_KEY=... TS01_DEVICE_TOKEN=... node src/cli.js --http [--port 8787] [--sim]
//                                      Remote agents over HTTP, a real deck polls /device/*.
//
// Keys come from the environment only. Never commit them.
// stdout belongs to MCP in stdio mode, so everything else logs to stderr.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ApprovalQueue } from "./queue.js";
import { buildMcp, createHttpServer } from "./server.js";
import { createScreenServer, listenScreen } from "./screen.js";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const simPort = Number(opt("--sim-port", process.env.TS01_SIM_PORT || 8788));

async function startSim(queue) {
  const url = await listenScreen(createScreenServer({ queue }), simPort);
  console.error(`TS-01 screen simulator: ${url}`);
  return url;
}

const queue = new ApprovalQueue();

if (flag("--stdio")) {
  const screenUrl = flag("--no-sim") ? undefined : await startSim(queue);
  const mcp = buildMcp(queue, { screenUrl });
  await mcp.connect(new StdioServerTransport());
} else {
  const apiKey = process.env.TS01_API_KEY;
  const deviceToken = process.env.TS01_DEVICE_TOKEN;
  if (!apiKey || !deviceToken) {
    console.error("Set TS01_API_KEY and TS01_DEVICE_TOKEN before starting the HTTP server.");
    process.exit(1);
  }
  const port = Number(opt("--port", process.env.PORT || 8787));
  const host = opt("--host", "127.0.0.1");
  const screenUrl = flag("--sim") ? await startSim(queue) : undefined;
  const { server } = createHttpServer({ queue, apiKey, deviceToken, screenUrl });
  server.listen(port, host, () => console.error(`ts01-mcp on http://${host}:${port}  (MCP at /mcp)`));
}
