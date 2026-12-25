import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, evaluate, parseConfig, loadConfig, callText } from "../plugin/hooks/rules.mjs";
import { actionHash } from "../plugin/hooks/gate.mjs";

const root = new URL("..", import.meta.url).pathname;
const gate = `${root}plugin/hooks/gate.mjs`;
const bash = (command) => ["Bash", { command }];
const held = (tool, input, cfg = parseConfig({})) => evaluate(tool, input, cfg)?.id ?? null;

// One row per default rule: calls it must hold, and near misses it must let through.
const CASES = {
  "gate-files": {
    hold: [bash("echo '{}' > ~/.claude/ts01-gate.json"), ["Edit", { file_path: "/Users/x/.claude/settings.json" }], ["Write", { file_path: "/p/.claude/settings.local.json" }], bash("sed -i '' d plugin/hooks/gate.mjs"),
      bash("cd plugin/hooks && node pair.mjs --off"), bash("cat x > plugin/hooks/gate.mjs"), bash("cat a | tee plugin/hooks/gate.mjs"), bash("cat $(node pair.mjs)"), bash("git diff --output=hooks/gate.mjs"), bash("cat hooks/gate.mjs\nnode evil.js"), bash("X=1 git diff hooks/gate.mjs"), ["Write", { file_path: "/h/.claude/ts01-gate-projects.json" }]],
    pass: [["Edit", { file_path: "/p/src/settings.js" }], bash("cat README.md"), bash("cat plugin/hooks/gate.mjs"), bash("cd p && grep -n x hooks/rules.mjs | head -5"), bash("git diff plugin/hooks/gate.mjs"), bash("ls ~/.claude/ts01-gate.json")],
  },
  rm: {
    hold: [bash("rm -rf build"), bash("cd x && rm -f a.txt"), bash("sudo rm -r /var/x"), bash("rm --recursive dist"), bash("FOO=1 rm -fr out"), bash("ls; rm -Rf tmp")],
    pass: [bash("ls"), bash("rm notes.txt"), bash("npm run format"), bash("git rm --cached x"), bash("echo confirm -f")],
  },
  "find-delete": { hold: [bash("find . -name '*.log' -delete")], pass: [bash("find . -name '*.log'")] },
  "git-clean": { hold: [bash("git clean -fd"), bash("git -C repo clean -xdf")], pass: [bash("git clean -n"), bash("git status")] },
  disk: { hold: [bash("dd if=/dev/zero of=/dev/disk2"), bash("diskutil erase disk2")], pass: [bash("echo add odd")] },
  "force-push": {
    hold: [bash("git push --force"), bash("git push -f origin main"), bash("git push origin +main"), bash("git push --force-with-lease"), bash("git push origin --delete old")],
    pass: [bash("git push origin main"), bash("git push -u origin feat")],
  },
  "reset-hard": { hold: [bash("git reset --hard HEAD~1")], pass: [bash("git reset HEAD file"), bash("git reset --soft HEAD~1")] },
  "branch-delete": { hold: [bash("git branch -D old")], pass: [bash("git branch -d merged"), bash("git branch")] },
  "pr-merge": { hold: [bash("gh pr merge 12 --squash"), bash("gh release create v1")], pass: [bash("gh pr view 12"), bash("gh pr create")] },
  deploy: {
    hold: [bash("npx wrangler@4 deploy"), bash("wrangler deploy --config a.jsonc"), bash("vercel --prod"), bash("terraform apply"), bash("kubectl delete pod x"), bash("docker push me/app")],
    pass: [bash("wrangler dev"), bash("vercel"), bash("terraform plan"), bash("kubectl get pods"), bash("docker build .")],
  },
  publish: { hold: [bash("npm publish"), bash("cargo publish")], pass: [bash("npm pack"), bash("npm install")] },
  "sql-drop": {
    hold: [bash('psql -c "DROP TABLE users"'), ["mcp__db__execute_sql", { query: "truncate table logs" }]],
    pass: [bash('psql -c "select * from users"')],
  },
  "sql-delete-all": {
    hold: [bash('psql -c "delete from users;"'), ["mcp__db__execute_sql", { query: "DELETE FROM users" }]],
    pass: [bash('psql -c "delete from users where id = 1"'), ["mcp__db__execute_sql", { query: "delete from users where id=1" }]],
  },
  "mcp-send": { hold: [["mcp__gmail__send_message", {}], ["mcp__buffer__create_post", {}], ["mcp__slack__slack_schedule_message", {}]], pass: [["mcp__gmail__search_threads", {}], ["mcp__gmail__get_message", {}]] },
  "mcp-pay": { hold: [["mcp__stripe__create_refund", {}], ["mcp__shop__checkout", {}]], pass: [["mcp__stripe__get_balance", {}]] },
  "mcp-delete": { hold: [["mcp__gmail__delete_draft", {}], ["mcp__gh__merge_pull_request", {}], ["mcp__vercel__deploy_to_vercel", {}]], pass: [["mcp__gmail__list_drafts", {}]] },
};

test("every default rule has cases", () => {
  assert.deepEqual(Object.keys(CASES).sort(), DEFAULTS.map((r) => r.id).sort());
});

for (const [id, { hold, pass }] of Object.entries(CASES)) {
  test(`rule ${id} holds what it should and nothing near it`, () => {
    for (const [tool, input] of hold) assert.equal(held(tool, input), id, `${tool} ${callText(tool, input)} should be held by ${id}`);
    for (const [tool, input] of pass) assert.notEqual(held(tool, input), id, `${tool} ${callText(tool, input)} should not be held by ${id}`);
  });
}

test("ordinary work passes untouched", () => {
  for (const [tool, input] of [bash("ls -la"), bash("npm test"), bash("git commit -m wip"), bash("git push origin main"), ["Read", { file_path: "/a" }], ["Edit", { file_path: "/p/src/a.js" }], ["Write", { file_path: "/p/b.md" }]])
    assert.equal(held(tool, input), null, callText(tool, input));
});

test("strict mode holds everything that can change something", () => {
  const cfg = parseConfig({ mode: "strict", allow: [{ tool: "Bash", match: "^npm test$" }] });
  assert.equal(held("Bash", { command: "python build.py" }, cfg), "strict");
  assert.equal(held("Write", { file_path: "/p/a.js" }, cfg), "strict");
  assert.equal(held("mcp__any__thing", {}, cfg), "strict");
  assert.equal(held("Read", { file_path: "/p/a.js" }, cfg), null);
  assert.equal(held("Grep", { pattern: "x" }, cfg), null);
  assert.equal(held("Bash", { command: "npm test" }, cfg), null);
});

test("the user's rules add holds and silence defaults, but not the locked ones", () => {
  const cfg = parseConfig({
    hold: [{ tool: "Bash", match: "\\bmake\\s+release\\b", why: "Cuts a release" }],
    allow: [{ tool: "Bash", match: "wrangler dev|wrangler(@\\S+)? deploy --dry-run" }, { tool: ".*", match: "ts01-gate" }],
  });
  assert.deepEqual(evaluate("Bash", { command: "make release" }, cfg), { id: "user-1", why: "Cuts a release" });
  assert.equal(held("Bash", { command: "wrangler deploy --dry-run" }, cfg), null);
  assert.equal(held("Bash", { command: "wrangler deploy" }, cfg), "deploy");
  assert.equal(held("Bash", { command: "rm ~/.claude/ts01-gate.json" }, cfg), "gate-files");
  assert.equal(held("Write", { file_path: "/h/.claude/ts01-gate.json" }, cfg), "gate-files");
});

test("a broken rules file closes the gate instead of opening it", () => {
  const dir = mkdtempSync(join(tmpdir(), "ts01-gate-"));
  const p = join(dir, "ts01-gate.json");
  assert.equal(loadConfig(p).mode, "rules"); // missing file: defaults
  for (const bad of ["{not json", '{"mode":"off"}', '{"hold":"all"}', '{"allow":[{"match":"("}]}', "[]"]) {
    writeFileSync(p, bad);
    const cfg = loadConfig(p);
    assert.equal(cfg.mode, "strict", bad);
    assert.equal(held("Bash", { command: "python x.py" }, cfg), "strict", bad);
    assert.equal(held("Bash", { command: "rm -rf x" }, cfg), "rm", bad);
  }
});

test("the hash changes with any part of the action", () => {
  const h = actionHash("Bash", { command: "rm -rf build", timeout: 5 }, "/p");
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(h, actionHash("Bash", { timeout: 5, command: "rm -rf build" }, "/p")); // key order does not matter
  assert.notEqual(h, actionHash("Bash", { command: "rm -rf build ", timeout: 5 }, "/p"));
  assert.notEqual(h, actionHash("Bash", { command: "rm -rf build", timeout: 5 }, "/q"));
  assert.notEqual(h, actionHash("Shell", { command: "rm -rf build", timeout: 5 }, "/p"));
});

// ---- the hook as Claude Code runs it ---------------------------------------

/** A stand-in for the approval service. `answer(request)` decides each wait. */
async function service(t, answer) {
  const seen = { calls: [], requests: [] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      seen.calls.push(`${req.method} ${url.pathname}`);
      const send = (code, obj) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(obj));
      if (req.headers.authorization !== "Bearer test-pair-key") return send(401, {});
      if (req.method === "POST" && url.pathname === "/hook/request") {
        seen.requests.push(JSON.parse(body));
        return send(200, { id: `r${seen.requests.length}` });
      }
      if (req.method === "GET" && url.pathname === "/hook/wait") {
        const r = seen.requests[Number(url.searchParams.get("id").slice(1)) - 1];
        return send(200, answer(r, seen));
      }
      send(404, {});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

function runHook(event, { url, key = "test-pair-key", config, projects = ["/proj"], project = "/proj" } = {}) {
  const home = mkdtempSync(join(tmpdir(), "ts01-home-"));
  mkdirSync(join(home, ".claude"));
  if (config) writeFileSync(join(home, ".claude", "ts01-gate.json"), typeof config === "string" ? config : JSON.stringify(config));
  if (projects) writeFileSync(join(home, ".claude", "ts01-gate-projects.json"), typeof projects === "string" ? projects : JSON.stringify(projects));
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TS01_GATE_URL: url ?? "http://127.0.0.1:9", ...(project && { CLAUDE_PROJECT_DIR: project }) };
  if (key) env.TS01_GATE_KEY = key;
  return new Promise((resolve) => {
    const child = spawn("node", [gate], { env, cwd: "/" });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out, decision: out ? JSON.parse(out).hookSpecificOutput : null }));
    child.stdin.end(typeof event === "string" ? event : JSON.stringify(event));
  });
}
const event = (tool_name, tool_input, cwd = "/proj") => ({ hook_event_name: "PreToolUse", tool_name, tool_input, cwd });
const RM = event("Bash", { command: "rm -rf build" });

test("hook: a harmless call passes with no output and no network", async (t) => {
  const { url, seen } = await service(t, () => ({ status: "approved" }));
  const r = await runHook(event("Bash", { command: "ls" }), { url });
  assert.deepEqual([r.code, r.out], [0, ""]);
  assert.deepEqual(seen.calls, []);
});

test("hook: a held call runs only after an approval of the same hash", async (t) => {
  const { url, seen } = await service(t, (r) => ({ status: "approved", hash: r.hash }));
  const r = await runHook(RM, { url });
  assert.equal(r.code, 0);
  assert.equal(r.decision.permissionDecision, "allow");
  const [sent] = seen.requests;
  assert.equal(sent.text, "rm -rf build"); // the exact command, built by the hook
  assert.equal(sent.tool, "Bash");
  assert.equal(sent.why, "Deletes files");
  assert.equal(sent.hash, actionHash("Bash", { command: "rm -rf build" }, "/proj"));
  assert.deepEqual([...new Set(seen.calls)], ["POST /hook/request", "GET /hook/wait"]); // files and reads, never decides
});

test("hook: it waits while the answer is pending", async (t) => {
  let asks = 0;
  const { url } = await service(t, (r) => (++asks < 3 ? { status: "pending" } : { status: "approved", hash: r.hash }));
  const r = await runHook(RM, { url });
  assert.equal(r.decision.permissionDecision, "allow");
  assert.equal(asks, 3);
});

test("hook: an approval for a different action does not release this one", async (t) => {
  const other = actionHash("Bash", { command: "rm -rf build2" }, "/proj");
  const { url } = await service(t, () => ({ status: "approved", hash: other }));
  const r = await runHook(RM, { url });
  assert.equal(r.decision.permissionDecision, "deny");
  assert.match(r.decision.permissionDecisionReason, /different action/);
  const noHash = await service(t, () => ({ status: "approved" }));
  assert.equal((await runHook(RM, { url: noHash.url })).decision.permissionDecision, "deny");
});

test("hook: denied, expired and unknown answers are a deny", async (t) => {
  for (const status of ["denied", "expired", "cancelled", "whatever"]) {
    const { url } = await service(t, (r) => ({ status, hash: r.hash }));
    assert.equal((await runHook(RM, { url })).decision.permissionDecision, "deny", status);
  }
});

test("hook: no answer in time is a deny", async (t) => {
  const { url } = await service(t, () => ({ status: "pending" }));
  const started = Date.now();
  const r = await runHook(RM, { url, config: { timeout_s: 2 } });
  assert.equal(r.decision.permissionDecision, "deny");
  assert.match(r.decision.permissionDecisionReason, /no answer in 2 s/);
  assert.ok(Date.now() - started < 6000);
});

test("hook: before pairing the gate is off and says nothing", async (t) => {
  const { url, seen } = await service(t, (r) => ({ status: "approved", hash: r.hash }));
  const r = await runHook(RM, { url, key: null });
  assert.deepEqual([r.code, r.out], [0, ""]);
  assert.deepEqual(seen.calls, []);
});

test("hook: a removed pairing, a dead service and bad input are all a deny", async (t) => {
  const { url } = await service(t, (r) => ({ status: "approved", hash: r.hash }));
  const removed = await runHook(RM, { url, key: "a-key-the-service-no-longer-knows" });
  assert.equal(removed.decision.permissionDecision, "deny");
  assert.match(removed.decision.permissionDecisionReason, /answered 401/);
  assert.equal((await runHook(RM, { url: "http://127.0.0.1:9" })).decision.permissionDecision, "deny");
  assert.equal((await runHook("not json", { url })).decision.permissionDecision, "deny");
  assert.equal((await runHook({ tool_input: {} }, { url })).decision.permissionDecision, "deny");
});

test("hook: a project the gate is not turned on for is never touched", async (t) => {
  const { url, seen } = await service(t, (r) => ({ status: "approved", hash: r.hash }));
  const other = event("Bash", { command: "rm -rf build" }, "/rocket");
  const silent = async (what, e, opts) => {
    const r = await runHook(e, { url, ...opts });
    assert.deepEqual([r.code, r.out], [0, ""], what);
  };
  await silent("another project", other, { project: "/rocket" });
  await silent("no project chosen yet", RM, { projects: null });
  await silent("strict mode", other, { project: "/rocket", config: { mode: "strict" } });
  await silent("a broken rules file", other, { project: "/rocket", config: "{not json" });
  await silent("unreadable input", "not json", { project: "/rocket" });
  assert.deepEqual(seen.calls, []);
});

test("hook: a covered project stays covered after a change of directory", async (t) => {
  const { url, seen } = await service(t, () => ({ status: "denied" }));
  const away = event("Bash", { command: "rm -rf build" }, "/tmp");
  assert.equal((await runHook(away, { url })).decision.permissionDecision, "deny");
  assert.equal((await runHook(RM, { url, project: "/rocket" })).decision.permissionDecision, "deny");
  assert.equal(seen.requests.length, 2);
});

test("hook: a damaged project list closes the gate", async (t) => {
  const { url } = await service(t, () => ({ status: "denied" }));
  for (const projects of ["{oops", '{"a":1}', '["relative/path"]']) assert.equal((await runHook(RM, { url, projects })).decision?.permissionDecision, "deny", projects);
});

test("hook: a request nobody answered says so", async (t) => {
  const { url } = await service(t, () => ({ status: "expired" }));
  assert.match((await runHook(RM, { url })).decision.permissionDecisionReason, /nobody answered/);
});

test("hook: long input is cut for the screen but hashed whole", async (t) => {
  const { url, seen } = await service(t, (r) => ({ status: "approved", hash: r.hash }));
  const command = `rm -rf ${"a".repeat(6000)}`;
  await runHook(event("Bash", { command }), { url });
  assert.ok(seen.requests[0].text.length < 4100);
  assert.match(seen.requests[0].text, /more characters not shown$/);
  assert.equal(seen.requests[0].hash, actionHash("Bash", { command }, "/proj"));
});

test("plugin wires the hook", () => {
  const hooks = JSON.parse(readFileSync(`${root}plugin/hooks/hooks.json`, "utf8"));
  const [entry] = hooks.hooks.PreToolUse;
  assert.equal(entry.matcher, "*");
  assert.match(entry.hooks[0].command, /\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/gate\.mjs/);
  // Claude Code runs the command if the hook outlives this, so it must be longer than our own wait.
  assert.ok(entry.hooks[0].timeout >= parseConfig({}).timeoutS + 30);
  assert.equal(parseConfig({ timeout_s: 9999 }).timeoutS, 900);
});
