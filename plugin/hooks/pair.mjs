#!/usr/bin/env node
// Pair this computer with your TS-01 approval screen, and choose the projects
// the gate covers. Run it in the project's folder.
//
//   node pair.mjs            turn the gate on for this folder; pairs the computer the first time
//   node pair.mjs --off      turn the gate off for this folder
//   node pair.mjs --status   is this computer paired, and which projects are covered?
//   node pair.mjs --remove   unpair, delete the key and forget the projects
//
// The key is made here and stays here. The service gets only its SHA-256.

import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { getKey, removeKey, setKey } from "./keychain.mjs";
import { covers, loadProjects, saveProjects, tooWide, turnOff, turnOn } from "./scope.mjs";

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

const listed = (projects) =>
  projects === null
    ? "The list of projects is damaged, so the gate covers every project. Run --remove and pair again."
    : projects.length
      ? `The gate is on for:\n${projects.map((p) => `  ${p}`).join("\n")}`
      : "The gate is on for no project. Run pair.mjs in a project's folder to turn it on there.";

async function main(arg) {
  const key = getKey();
  const projects = loadProjects();
  const here = process.cwd();
  if (arg === "--status") {
    const s = await status(key);
    say(s.paired ? `Paired as "${s.label}".` : key ? "A key is saved, but pairing was not confirmed. Run pair again." : "Not paired. The gate is off until you pair.");
    return say(listed(projects));
  }
  if (arg === "--off") {
    if (projects === null) return say(listed(projects));
    const left = turnOff(projects, here);
    saveProjects(left);
    return say(covers(left, [here]) ? `This folder is inside a covered project. Run --off in that project's folder.\n${listed(left)}` : `The gate is off for ${here}.`);
  }
  if (arg === "--remove") {
    if (key) await call("DELETE", "/hook/pair", { key });
    removeKey();
    saveProjects([]);
    return say("Unpaired. The key is deleted from this computer and the gate is off for every project.");
  }
  if (arg) throw new Error(`unknown option ${arg}`);
  if (tooWide(here)) throw new Error("this folder holds all your projects. Go to one project's folder and run it there");
  if (projects === null) throw new Error("the list of projects is damaged. Run pair.mjs --remove, then pair again");
  const on = () => {
    saveProjects(turnOn(projects, here));
    say(`The gate is on for ${here} only. Run this in another project's folder to add it.`);
  };
  if ((await status(key)).paired) return on();

  const fresh = randomBytes(32).toString("base64url");
  const started = await call("POST", "/hook/pair", {
    body: { key_hash: createHash("sha256").update(fresh).digest("hex"), label: hostname().replace(/\.local$/, "").slice(0, 40) },
  });
  if (started.status !== 200) throw new Error(started.data.error ?? `the service answered ${started.status}`);
  setKey(fresh);
  on();
  say(`\nOpen this page and press Pair within 10 minutes:\n\n  ${started.data.url}\n\nCode: ${started.data.code}\n\nThen check with: pair.mjs --status`);
}

main(process.argv[2]).catch((e) => {
  process.stderr.write(`TS-01 pairing failed: ${e.message}\n`);
  process.exit(1);
});
