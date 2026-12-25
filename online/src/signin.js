// Sign-in with Google, used twice: when Claude connects (OAuth, via Cloudflare's
// library) and when the user opens an approval page (a plain session cookie).
//
// We ask Google for "openid" only: an account number, no name and no email. We
// keep a hash of it, so a request can be tied to the account that asked.

import { AuthorizationError, CimdFetchError, authorizationErrorRedirect } from "@cloudflare/workers-oauth-provider";
import { consentPage, messagePage } from "./pages.js";
import { UUID, page } from "./util.js";

export const SCOPE = "approvals";
const SESSION = "__Host-ts01-session";
const LOGIN = "__Host-ts01-login";
const SESSION_S = 24 * 60 * 60;
const LOGIN_S = 10 * 60;
const PAGES = ["pair", "inbox"]; // pages, besides a request, that sign-in may return to

const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const sha256 = async (text) => b64(await crypto.subtle.digest("SHA-256", enc.encode(text)));
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));

// Tests stand in for Google. Only a server on this computer may do that.
function google(env) {
  if (env.FAKE_GOOGLE && new URL(env.ORIGIN).hostname === "127.0.0.1") {
    return { auth: `${env.FAKE_GOOGLE}/auth`, token: `${env.FAKE_GOOGLE}/token` };
  }
  return { auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token" };
}

// --- signed cookies -------------------------------------------------------

// One key per purpose, so a login cookie can never pass as a session.
async function key(env, purpose) {
  if (!env.GOOGLE_CLIENT_SECRET) throw new Error("GOOGLE_CLIENT_SECRET is not set");
  const root = await crypto.subtle.importKey("raw", enc.encode(env.GOOGLE_CLIENT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const derived = await crypto.subtle.sign("HMAC", root, enc.encode(`ts01 ${purpose} v1`));
  return crypto.subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function setCookie(env, name, data, seconds, sameSite) {
  const body = b64(enc.encode(JSON.stringify({ ...data, exp: Date.now() + seconds * 1000 })));
  const mac = b64(await crypto.subtle.sign("HMAC", await key(env, name), enc.encode(body)));
  return `${name}=${body}.${mac}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=${sameSite}`;
}

async function readCookie(env, request, name) {
  const raw = (request.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
  const [body, mac] = raw?.split(".") ?? [];
  if (!body || !mac) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await key(env, name), unb64(mac), enc.encode(body)))) return null;
    const data = JSON.parse(new TextDecoder().decode(unb64(body)));
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

export const sessionUser = async (request, env) => (await readCookie(env, request, SESSION))?.user ?? null;
const sessionCookie = (env, user) => setCookie(env, SESSION, { user }, SESSION_S, "Strict");

// --- Google ---------------------------------------------------------------

async function googleUrl(env, { state, nonce, verifier }) {
  const url = new URL(google(env).auth);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: `${env.ORIGIN}/callback`,
    response_type: "code",
    scope: "openid",
    state,
    nonce,
    code_challenge: await sha256(verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return url.href;
}

// Returns our id for the Google account. The id_token comes straight from Google
// over TLS, so its claims are checked here but its signature needn't be (OIDC 3.1.3.7).
async function googleUser(env, code, { nonce, verifier }) {
  const res = await fetch(google(env).token, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${env.ORIGIN}/callback`,
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw new SignInError("Google didn't accept the sign-in. Please try again.");
  const claims = JSON.parse(new TextDecoder().decode(unb64((await res.json()).id_token.split(".")[1])));
  const ok =
    ["https://accounts.google.com", "accounts.google.com"].includes(claims.iss) &&
    claims.aud === env.GOOGLE_CLIENT_ID &&
    claims.nonce === nonce &&
    claims.exp * 1000 > Date.now() &&
    typeof claims.sub === "string" && claims.sub;
  if (!ok) throw new SignInError("Google's answer didn't match this sign-in. Please try again.");
  return sha256(`google:${claims.sub}`);
}

class SignInError extends Error {}

const redirect = (to, headers = new Headers()) => {
  headers.set("location", to);
  headers.set("cache-control", "no-store");
  headers.set("referrer-policy", "no-referrer");
  return new Response(null, { status: 302, headers });
};

// --- routes ---------------------------------------------------------------

// Claude connects: show who is asking, and go to Google only after a yes.
async function authorize(request, env) {
  const oauth = env.OAUTH_PROVIDER;
  if (request.method === "GET") {
    const asked = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(asked);
    const { handle, headers } = await oauth.beginConsent(asked);
    return page(consentPage(details, handle), { headers, form: true });
  }
  if (request.method !== "POST") return page(messagePage("Not found"), { status: 405 });
  const form = await request.formData();
  const handle = String(form.get("handle"));
  if (form.get("decision") !== "allow") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] });
  const data = { nonce: random(), verifier: random() };
  const { state, headers } = await oauth.beginUpstream(approved.request, { data, headers: approved.headers });
  return redirect(await googleUrl(env, { state, ...data }), headers);
}

// The user opens an approval page, or the pairing page, without a session.
async function login(request, env) {
  const q = new URL(request.url).searchParams;
  const id = PAGES.includes(q.get("to")) ? q.get("to") : (q.get("r") ?? "");
  if (!PAGES.includes(id) && !UUID.test(id)) return page(messagePage("That link is incomplete."), { status: 400 });
  const data = { state: `page.${random()}`, nonce: random(), verifier: random(), id };
  return redirect(await googleUrl(env, data), new Headers({ "set-cookie": await setCookie(env, LOGIN, data, LOGIN_S, "Lax") }));
}

async function callback(request, env) {
  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  if (params.get("state")?.startsWith("page.")) {
    const data = await readCookie(env, request, LOGIN);
    if (!data || data.state !== params.get("state")) throw new SignInError("This sign-in expired. Open the link again.");
    const headers = new Headers({ "set-cookie": `${LOGIN}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax` });
    if (code) headers.append("set-cookie", await sessionCookie(env, await googleUser(env, code, data)));
    return redirect(PAGES.includes(data.id) ? `${env.ORIGIN}/${data.id}` : `${env.ORIGIN}/r/${data.id}`, headers);
  }
  const { request: asked, data, headers } = await env.OAUTH_PROVIDER.finishUpstream(request);
  if (!code) return redirect(authorizationErrorRedirect(asked, "access_denied"), headers);
  const user = await googleUser(env, code, data);
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: asked,
    userId: user,
    metadata: {},
    scope: asked.scope,
    props: { user },
  });
  headers.append("set-cookie", await sessionCookie(env, user));
  return redirect(redirectTo, headers);
}

const ROUTES = { "/authorize": authorize, "/login": login, "/callback": callback };

export async function signIn(request, env) {
  const route = ROUTES[new URL(request.url).pathname];
  if (!route) return null;
  try {
    return await route(request, env);
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return redirect(e.redirectTo);
    if (e instanceof AuthorizationError) return page(messagePage(e.description), { status: 400 });
    if (e instanceof CimdFetchError) return page(messagePage("The app that sent you here could not be verified."), { status: 400 });
    if (e instanceof SignInError) return page(messagePage(e.message), { status: 400 });
    throw e;
  }
}
