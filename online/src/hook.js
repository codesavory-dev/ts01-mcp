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

import { UUID, json, readBody } from "./util.js";

const HEX64 = /^[0-9a-f]{64}$/;
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // no I, L, O, U, 0, 1
const CODE_S = 10 * 60;
const MAX_TEXT = 4200;
const MAX_WAIT_S = 25;

const sha256hex = async (text) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

export const cleanCode = (text) => String(text ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
const newCode = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ALPHABET[b % ALPHABET.length]).join("");
const pretty = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;
const text = (v, max) => (typeof v === "string" && v.length <= max ? v : null);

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
  // So the account's inbox can find it. Holds no text, and goes when the request does.
  await env.OAUTH_KV.put(`inbox:${pair.user}:${id}`, "", { expirationTtl: Math.max(ttl, 60), metadata: { expires_at: now + ttl * 1000 } });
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

/** Gate requests that still wait for this account. Ids only: each page loads its own text. */
export async function inbox(env, user) {
  const prefix = `inbox:${user}:`;
  const { keys } = await env.OAUTH_KV.list({ prefix, limit: 50 });
  const requests = keys
    .filter((k) => (k.metadata?.expires_at ?? 0) > Date.now())
    .map((k) => ({ id: k.name.slice(prefix.length), expires_at: new Date(k.metadata.expires_at).toISOString() }));
  return json(200, { requests });
}
export const leaveInbox = (env, user, id) => env.OAUTH_KV.delete(`inbox:${user}:${id}`);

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
