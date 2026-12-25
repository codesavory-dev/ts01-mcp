// The pair command, with a stand-in keychain and a stand-in service.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

const pair = new URL("../plugin/hooks/pair.mjs", import.meta.url).pathname;

test("pair: covers the folder it runs in, one project at a time", { skip: process.platform === "win32" }, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ts01-pair-")));
  const dirs = ["shop", "shop/src", "rocket", "bin"].map((d) => join(home, d));
  dirs.forEach((d) => mkdirSync(d));
  const [shop, src, rocket, bin] = dirs;
  // One script plays `security` and `secret-tool`.
  for (const name of ["security", "secret-tool"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nk="${home}/key"\ncase "$1" in\nfind*|lookup) cat "$k";;\nadd*) for a; do :; done; printf %s "$a" > "$k";;\nstore) cat > "$k";;\n*) rm "$k";;\nesac\n`);
    chmodSync(join(bin, name), 0o755);
  }
  let paired = false;
  const server = createServer((req, res) => {
    if (req.method === "DELETE") paired = false;
    const body = req.method === "POST" ? { code: "ABCD-EFGH", url: "https://x/pair#ABCD-EFGH" } : { paired, label: "Mac" };
    if (req.method === "POST") paired = true;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => server.close());
  const run = (cwd, ...args) => new Promise((ok) => {
    const child = spawn(process.execPath, [pair, ...args], { cwd, env: { PATH: bin + delimiter + process.env.PATH, HOME: home, TS01_GATE_URL: `http://127.0.0.1:${server.address().port}` } });
    let out = "";
    for (const s of [child.stdout, child.stderr]) s.on("data", (c) => (out += c));
    child.on("close", (code) => ok({ code, out }));
  });
  const list = () => JSON.parse(readFileSync(join(home, ".claude", "ts01-gate-projects.json"), "utf8"));

  assert.match((await run(shop, "--status")).out, /Not paired[\s\S]*on for no project/);
  const wide = await run(home);
  assert.equal(wide.code, 1);
  assert.match(wide.out, /holds all your projects/);
  assert.equal(existsSync(join(home, "key")), false);

  assert.match((await run(shop)).out, /on for .*shop only[\s\S]*ABCD-EFGH/);
  assert.deepEqual(list(), [shop]);
  assert.doesNotMatch((await run(rocket)).out, /ABCD/); // already paired: no new code
  assert.deepEqual(list(), [shop, rocket]);
  await run(src);
  assert.deepEqual(list(), [shop, rocket]);
  assert.match((await run(src, "--off")).out, /inside a covered project/);
  assert.match((await run(rocket, "--off")).out, /off for/);
  assert.deepEqual(list(), [shop]);
  await run(shop, "--remove");
  assert.deepEqual(list(), []);
  assert.equal(existsSync(join(home, "key")), false);
});
