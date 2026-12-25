#!/usr/bin/env node
// TS-01 gate: a Claude Code PreToolUse hook.
//
// Claude Code runs this before every tool call. A call that matches no rule
// passes untouched. A call that matches is held: the hook sends the exact
// tool input to your TS-01 approval screen and waits. It prints "allow" only
// when the answer is "approved" for the same hash it sent. Anything else
// (denied, no answer in time, a pairing that was removed, server unreachable,
// a reply for a different action) is a deny.
//
// It covers only the projects you turned it on for (scope.mjs), on a computer
// you paired. Everywhere else it stays out of the way, also when the plugin is
// installed for your whole account.
//
// The hook builds the text you read. The agent does not get to describe its
// own action. The pair key this computer holds can file a request and read
// the answer; the service has no call that lets it approve.

import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getKey } from "./keychain.mjs";
import { callText, evaluate, loadConfig } from "./rules.mjs";
import { covers, loadProjects } from "./scope.mjs";

// The connector's workers.dev address. Programs cannot use ts01-mcp.codesavory.dev:
// that domain's bot challenge only lets browsers through. Same worker, hook API only.
const BASE = (process.env.TS01_GATE_URL || "https://ts01-connector.surya-dakshina.workers.dev").replace(/\/+$/, "");
const MAX_TEXT = 4000;

const canonical = (v) =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
      : JSON.stringify(v ?? null);

/** One hash for one action: the tool, its whole input and where it runs. */
export const actionHash = (tool, input, cwd) =>
  createHash("sha256").update(canonical({ tool, input: input ?? {}, cwd: cwd ?? "" })).digest("hex");

const decide = (permissionDecision, permissionDecisionReason) =>
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason } }) + "\n");
const deny = (why) => decide("deny", `TS-01 gate: ${why}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, key, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...init.headers },
    signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
  });
  if (!res.ok) throw new Error(`the approval service answered ${res.status}`);
  return res.json();
}

async function readStdin() {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

async function main() {
  let event;
  try {
    event = JSON.parse(await readStdin());
  } catch {
    event = null;
  }
  // The project the session was started in, and the folder this call runs in.
  if (!covers(loadProjects(), [process.env.CLAUDE_PROJECT_DIR, event?.cwd])) return;
  if (!event) return deny("could not read the tool call, so it was not run");
  const tool = String(event.tool_name ?? "");
  const input = event.tool_input ?? {};
  if (!tool) return deny("the tool call had no name, so it was not run");

  const config = loadConfig();
  const held = evaluate(tool, input, config);
  if (!held) return; // not a risky call: say nothing, Claude Code carries on as usual

  const key = process.env.TS01_GATE_KEY || getKey();
  if (!key) return; // never paired: the gate is off, and Claude Code asks as it always does

  const full = callText(tool, input);
  const text = full.length > MAX_TEXT ? `${full.slice(0, MAX_TEXT)}\n… ${full.length - MAX_TEXT} more characters not shown` : full;
  const hash = actionHash(tool, input, event.cwd);
  const deadline = Date.now() + config.timeoutS * 1000;

  try {
    const { id } = await call("/hook/request", key, {
      method: "POST",
      body: JSON.stringify({ tool, text, why: held.why, hash, cwd: String(event.cwd ?? ""), ttl_s: config.timeoutS }),
    });
    if (!id) throw new Error("the approval service gave no request id");
    while (Date.now() < deadline) {
      const asked = Date.now();
      const left = deadline - asked;
      const r = await call(`/hook/wait?id=${encodeURIComponent(id)}`, key, { timeoutMs: Math.min(35_000, left + 1000) });
      if (r.status === "approved") {
        if (r.hash !== hash) return deny("the approval was for a different action, so this one was not run");
        return decide("allow", "Approved on your TS-01 screen");
      }
      if (r.status === "expired") return deny("nobody answered on your TS-01 screen in time. The action was not run.");
      if (r.status !== "pending") return deny(`the request was ${r.status} on your TS-01 screen. The action was not run.`);
      await sleep(Math.max(0, Math.min(1000 - (Date.now() - asked), deadline - Date.now())));
    }
    return deny(`no answer in ${config.timeoutS} s, so the action was not run. Ask again when you are ready.`);
  } catch (e) {
    const why = e.name === "TimeoutError" ? "the approval service did not answer" : e.message;
    return deny(`${why}, so the action was not run`);
  }
}

const isEntry = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (isEntry()) await main();
