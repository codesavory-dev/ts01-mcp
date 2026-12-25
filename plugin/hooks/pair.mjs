#!/usr/bin/env node
// Pair this computer with your TS-01 approval screen.
//
//   node pair.mjs            make a key, keep it in the keychain, print the code to confirm
//   node pair.mjs --status   is this computer paired?
//   node pair.mjs --remove   unpair and delete the key
//
// The key is made here and stays here. The service gets only its SHA-256.

import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { getKey, removeKey, setKey } from "./keychain.mjs";

// The connector's workers.dev address. Programs cannot use ts01-mcp.codesavory.dev:
// that domain's bot challenge only lets browsers through. Same worker, hook API only.
const BASE = (process.env.TS01_GATE_URL || "https://ts01-connector.surya-dakshina.workers.dev").replace(/\/+$/, "");
const say = (line) => process.stdout.write(line + "\n");

async function call(method, path, { key, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(key && { authorization: `Bearer ${key}` }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const status = async (key) => (key ? (await call("GET", "/hook/pair", { key })).data : { paired: false });

async function main(arg) {
  const key = getKey();
  if (arg === "--status") {
    const s = await status(key);
    return say(s.paired ? `Paired as "${s.label}".` : key ? "A key is saved, but pairing was not confirmed. Run pair again." : "Not paired. The gate is off until you pair.");
  }
  if (arg === "--remove") {
    if (key) await call("DELETE", "/hook/pair", { key });
    removeKey();
    return say("Unpaired. The key is deleted from this computer.");
  }
  if (arg) throw new Error(`unknown option ${arg}`);
  if ((await status(key)).paired) return say("This computer is already paired. To start over: pair.mjs --remove");

  const fresh = randomBytes(32).toString("base64url");
  const started = await call("POST", "/hook/pair", {
    body: { key_hash: createHash("sha256").update(fresh).digest("hex"), label: hostname().replace(/\.local$/, "").slice(0, 40) },
  });
  if (started.status !== 200) throw new Error(started.data.error ?? `the service answered ${started.status}`);
  setKey(fresh);
  say(`Open this page and press Pair within 10 minutes:\n\n  ${started.data.url}\n\nCode: ${started.data.code}\n\nThen check with: pair.mjs --status`);
}

main(process.argv[2]).catch((e) => {
  process.stderr.write(`TS-01 pairing failed: ${e.message}\n`);
  process.exit(1);
});
