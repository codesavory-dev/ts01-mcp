// The gate's side of the connector: what a paired computer's hook may call.
//
//   POST   /hook/pair     start pairing: the computer sends the hash of a key it made
//   GET    /hook/pair     is this key paired yet?
//   DELETE /hook/pair     unpair this computer
//   POST   /hook/request  file one held action for the paired account
//   GET    /hook/wait     wait for its answer
//
// A pair key can file and read. Nothing here approves: that takes the user's
// own signed-in session on the approval page. Pairing is confirmed there too
// (/pair), so a key is tied to an account only by that account.
//
// We store the SHA-256 of the key, never the key.

import { DurableObject } from "cloudflare:workers";
import { pushAddress, pushKey, sendPush } from "./push.js";
import { UUID, json, readBody } from "./util.js";

const HEX64 = /^[0-9a-f]{64}$/;
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // no I, L, O, U, 0, 1
const CODE_S = 10 * 60;
const MAX_TEXT = 4200;
const MAX_WAIT_S = 25;
const MAX_DEVICES = 10;

const sha256hex = async (text) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

export const cleanCode = (text) => String(text ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
const newCode = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ALPHABET[b % ALPHABET.length]).join("");
const pretty = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;
const text = (v, max) => (typeof v === "string" && v.length <= max ? v : null);

/**
 * One per account: the ids of gate requests that still wait for an answer.
 * No text lives here. A page can wait on it, so a new request shows at once.
 * It also keeps the addresses of the devices that asked for alerts.
 */
export class Inbox extends DurableObject {
  waiters = new Set();

  wake() {
    for (const done of [...this.waiters]) done();
  }
  async add(id, expiresAt) {
    await this.ctx.storage.put(`r:${id}`, expiresAt);
    await this.ctx.storage.setAlarm(expiresAt + 1000);
    this.wake();
    // Not awaited: a slow push service must not hold up the computer.
    this.ctx.waitUntil(this.alert(Math.max(1, Math.round((expiresAt - Date.now()) / 1000))));
  }
  // The push service drops the alert once the request has expired.
  async alert(ttlS) {
    const devices = [...(await this.ctx.storage.list({ prefix: "d:" })).keys()];
    return Promise.all(devices.map((key) => this.push(key, ttlS)));
  }
  async push(key, ttlS) {
    const result = await sendPush(this.env, key.slice(2), ttlS);
    if (result === "gone") await this.ctx.storage.delete(key);
    return result;
  }
  async addDevice(address) {
    await this.ctx.storage.put(`d:${address}`, Date.now());
    const all = [...(await this.ctx.storage.list({ prefix: "d:" }))].sort((a, b) => b[1] - a[1]);
    for (const [key] of all.slice(MAX_DEVICES)) await this.ctx.storage.delete(key);
  }
  async removeDevice(address) {
    await this.ctx.storage.delete(`d:${address}`);
  }
  async testDevice(address) {
    const key = `d:${address}`;
    return (await this.ctx.storage.get(key)) ? this.push(key, 60) : "gone";
  }
  async remove(id) {
    if (await this.ctx.storage.delete(`r:${id}`)) this.wake();
  }
  async list() {
    const now = Date.now();
    const live = [];
    const dead = [];
    for (const [key, expiresAt] of await this.ctx.storage.list({ prefix: "r:" })) {
      if (expiresAt > now) live.push({ id: key.slice(2), expires_at: new Date(expiresAt).toISOString() });
      else dead.push(key);
    }
    if (dead.length) await this.ctx.storage.delete(dead);
    return live.sort((a, b) => a.expires_at.localeCompare(b.expires_at));
  }
  // Answers when the list differs from what the page has, or after `seconds`.
  async wait(have, seconds) {
    const same = async () => (await this.list()).map((r) => r.id).sort().join(",") === have;
    if (seconds && (await same())) {
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, seconds * 1000);
        this.waiters.add(done);
      });
    }
    return this.list();
  }
  async alarm() {
    const left = await this.list();
    if (left.length) await this.ctx.storage.setAlarm(Date.parse(left[0].expires_at) + 1000);
    this.wake();
  }
}

/**
 * How many paired computers filed at least one request in a week. A count is
 * all we want, so it keeps a short hash of the pair, per week, for 8 weeks.
 */
export class GateStats extends DurableObject {
  async mark(pairHash) {
    await this.ctx.storage.put(`w:${weekOf(Date.now())}:${pairHash.slice(0, 16)}`, 1);
  }
  async weeks() {
    const out = {};
    const old = [];
    const cutoff = weekOf(Date.now() - 8 * 7 * 86400000);
    for (const key of (await this.ctx.storage.list({ prefix: "w:" })).keys()) {
      const week = key.slice(2, 12);
      if (week < cutoff) old.push(key);
      else out[week] = (out[week] ?? 0) + 1;
    }
    if (old.length) await this.ctx.storage.delete(old);
    return out;
  }
}

// The Monday (UTC) of the week a moment falls in, as YYYY-MM-DD.
export function weekOf(ms) {
  const d = new Date(ms);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const inboxOf = (env, user) => env.INBOX.get(env.INBOX.idFromName(user));
const stats = (env) => env.STATS.get(env.STATS.idFromName("gate"));

// The pair behind a request's key, or null.
async function pairOf(request, env) {
  const key = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/)?.[1];
  if (!key) return null;
  const hash = await sha256hex(key);
  const pair = await env.OAUTH_KV.get(`pair:${hash}`, "json");
  return { hash, ...(pair ?? {}), paired: Boolean(pair) };
}

async function startPairing(request, env) {
  const body = await readBody(request).catch(() => null);
  const label = text(body?.label, 40)?.trim() || "A computer";
  if (!HEX64.test(body?.key_hash ?? "")) return json(400, { error: "need key_hash, the SHA-256 of your key in hex" });
  if (await env.OAUTH_KV.get(`pair:${body.key_hash}`)) return json(409, { error: "this key is already paired" });
  const code = newCode();
  await env.OAUTH_KV.put(`paircode:${code}`, JSON.stringify({ key_hash: body.key_hash, label }), { expirationTtl: CODE_S });
  return json(200, { code: pretty(code), url: `${env.ORIGIN}/pair#${pretty(code)}`, expires_in_s: CODE_S });
}

/** The signed-in user confirms a code. Called by the /pair page. */
export async function confirmPairing(env, user, rawCode) {
  const code = cleanCode(rawCode);
  const waiting = code.length === 8 ? await env.OAUTH_KV.get(`paircode:${code}`, "json") : null;
  if (!waiting) return json(404, { error: "That code is wrong or over 10 minutes old. Run the pair command again." });
  const pair = { user, label: waiting.label, created_at: new Date().toISOString() };
  await env.OAUTH_KV.put(`pair:${waiting.key_hash}`, JSON.stringify(pair));
  await env.OAUTH_KV.put(`mine:${user}:${waiting.key_hash}`, JSON.stringify({ label: pair.label, created_at: pair.created_at }));
  await env.OAUTH_KV.delete(`paircode:${code}`);
  return json(200, { paired: true, label: pair.label });
}

async function fileRequest(request, env, pair, stub) {
  const b = await readBody(request).catch(() => null);
  const tool = text(b?.tool, 120);
  const shown = text(b?.text, MAX_TEXT);
  const why = text(b?.why, 80);
  const cwd = text(b?.cwd ?? "", 400);
  if (!tool || shown === null || !why || cwd === null || !HEX64.test(b?.hash ?? "")) return json(400, { error: "need tool, text, why, hash and cwd" });
  const ttl = Math.min(Math.max(Number(b.ttl_s) || 300, 10), 900);
  const id = crypto.randomUUID();
  const now = Date.now();
  await stub(env, id).create(
    {
      id,
      status: "pending",
      title: why,
      detail: shown,
      kind: "code",
      amount: null,
      recipient: null,
      agent: `${tool} on ${pair.label}`,
      source: "gate",
      cwd,
      hash: b.hash,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + ttl * 1000).toISOString(),
    },
    pair.user,
  );
  await inboxOf(env, pair.user).add(id, now + ttl * 1000);
  await stats(env).mark(pair.hash);
  return json(200, { id, approval_url: `${env.ORIGIN}/r/${id}` });
}

async function waitFor(request, env, pair, stub) {
  const q = new URL(request.url).searchParams;
  const id = q.get("id") ?? "";
  const seconds = Math.min(Math.max(Number(q.get("wait_s") ?? MAX_WAIT_S) || 0, 0), MAX_WAIT_S);
  const item = UUID.test(id) ? await stub(env, id).wait(pair.user, seconds) : undefined;
  if (!item) return json(404, { error: "no such request" });
  return json(200, { id: item.id, status: item.status, hash: item.hash ?? null });
}

/** Gate requests that still wait for this account. Ids only: the page loads each one's text. */
export async function inbox(request, env, user) {
  const q = new URL(request.url).searchParams;
  const seconds = Math.min(Math.max(Number(q.get("wait_s")) || 0, 0), MAX_WAIT_S);
  const have = (q.get("have") ?? "").split(",").filter((id) => UUID.test(id)).sort().join(",");
  return json(200, { requests: await inboxOf(env, user).wait(have, seconds) });
}
export const leaveInbox = (env, user, id) => inboxOf(env, user).remove(id);

/** Alerts on the device that asks: get our public key, then turn them on, off, or send a test. */
export async function alerts(request, env, user) {
  if (request.method === "GET") return json(200, { key: await pushKey(env).publicKey() });
  if (request.method !== "POST") return json(405, { error: "use GET or POST" });
  const body = await readBody(request).catch(() => null);
  const address = pushAddress(body?.address, env);
  if (!address) return json(400, { error: "This browser's alert service is not supported." });
  const box = inboxOf(env, user);
  if (body.do === "on") await box.addDevice(address);
  else if (body.do === "off") await box.removeDevice(address);
  else if (body.do === "test") return json(200, { result: await box.testDevice(address) });
  else return json(400, { error: "need do: on, off or test" });
  return json(200, { on: body.do === "on" });
}

/** The account's paired computers: list them, or remove one. */
export async function computers(request, env, user) {
  const prefix = `mine:${user}:`;
  if (request.method === "GET") {
    const { keys } = await env.OAUTH_KV.list({ prefix, limit: 50 });
    // A key that was just deleted can stay in the list for a while with no value: leave it out.
    const list = await Promise.all(keys.map(async (k) => [k.name.slice(prefix.length), await env.OAUTH_KV.get(k.name, "json")]));
    return json(200, { computers: list.filter(([, v]) => v).map(([id, v]) => ({ id, ...v })) });
  }
  if (request.method !== "POST") return json(405, { error: "use GET or POST" });
  const id = (await readBody(request).catch(() => null))?.remove;
  if (!HEX64.test(id ?? "") || !(await env.OAUTH_KV.get(prefix + id))) return json(404, { error: "no such computer" });
  await env.OAUTH_KV.delete(`pair:${id}`);
  await env.OAUTH_KV.delete(prefix + id);
  return json(200, { removed: true });
}

/** Public: a count per week, nothing else. */
export const statsPage = async (env) => json(200, { active_computers_by_week: await stats(env).weeks() });

export async function hookApi(request, env, stub) {
  const { pathname } = new URL(request.url);
  const m = request.method;
  if (pathname === "/hook/pair" && m === "POST") return startPairing(request, env);

  const pair = await pairOf(request, env);
  if (!pair) return json(401, { error: "send your pair key" }, { "www-authenticate": "Bearer" });
  if (pathname === "/hook/pair" && m === "GET") return json(200, { paired: pair.paired, label: pair.label ?? null });
  if (pathname === "/hook/pair" && m === "DELETE") {
    if (pair.paired) {
      await env.OAUTH_KV.delete(`pair:${pair.hash}`);
      await env.OAUTH_KV.delete(`mine:${pair.user}:${pair.hash}`);
    }
    return json(200, { paired: false });
  }
  if (!pair.paired) return json(401, { error: "this computer is not paired" }, { "www-authenticate": "Bearer" });
  if (pathname === "/hook/request" && m === "POST") return fileRequest(request, env, pair, stub);
  if (pathname === "/hook/wait" && m === "GET") return waitFor(request, env, pair, stub);
  return json(404, { error: "not found" });
}
