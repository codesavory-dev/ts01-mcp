// Phone alerts: Web Push, sent without any content.
//
// A push says only "look at your inbox". It carries no text, so the browser's
// push service (Apple, Google, Mozilla or Microsoft) never sees a request.
// The service worker, public/sw.js, writes the words on the device.

import { DurableObject } from "cloudflare:workers";

const CONTACT = "mailto:support@codesavory.dev";
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64json = (value) => b64(new TextEncoder().encode(JSON.stringify(value)));

// The address comes from the user's browser and we call it, so only the real
// push services are allowed. Tests stand in for them on this computer only.
const SERVICES = /^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)$/;
export function pushAddress(raw, env) {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    if (url.hostname === "127.0.0.1" && new URL(env.ORIGIN).hostname === "127.0.0.1") return url.href;
    return url.protocol === "https:" && !url.port && SERVICES.test(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

/** One for the whole service: the key that proves a push comes from us. Made here on first use, never leaves. */
export class PushKey extends DurableObject {
  async pair() {
    return this.ctx.blockConcurrencyWhile(async () => {
      let pair = await this.ctx.storage.get("pair");
      if (!pair) {
        const made = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
        pair = { secret: await crypto.subtle.exportKey("jwk", made.privateKey), pub: b64(await crypto.subtle.exportKey("raw", made.publicKey)) };
        await this.ctx.storage.put("pair", pair);
      }
      return pair;
    });
  }
  async publicKey() {
    return (await this.pair()).pub;
  }
  // The signed header for one push service (RFC 8292).
  async authorization(audience) {
    const { secret, pub } = await this.pair();
    const key = await crypto.subtle.importKey("jwk", secret, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const body = `${b64json({ typ: "JWT", alg: "ES256" })}.${b64json({ aud: audience, exp: Math.floor(Date.now() / 1000) + 3600, sub: CONTACT })}`;
    const mac = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(body));
    return `vapid t=${body}.${b64(mac)}, k=${pub}`;
  }
}
export const pushKey = (env) => env.PUSH_KEY.get(env.PUSH_KEY.idFromName("push"));

/** Sends one empty push. "gone" means the browser dropped it, so forget the address. */
export async function sendPush(env, address, ttlS) {
  try {
    const res = await fetch(address, {
      method: "POST",
      redirect: "manual",
      headers: { authorization: await pushKey(env).authorization(new URL(address).origin), ttl: String(ttlS), urgency: "high", "content-length": "0" },
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel();
    return res.status === 404 || res.status === 410 ? "gone" : res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
