// The pages: approve or deny one request, connect an app, docs, privacy.

const BASE = `
  :root { --paper:#e9e7e1; --ink:#161616; --dim:#5f5e5a; --edge:#c8102e; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:ui-sans-serif, -apple-system, "Helvetica Neue", Arial, sans-serif; }`;

export const requestPage = (nonce) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Approve or deny · TS-01</title>
<style>${BASE}
  body { min-height:100vh; display:grid; place-items:center; background:#2b2b2b; padding:12px; }
  main { width:min(860px, 100%); }
  .deck { display:flex; background:#1b1b1b; padding:22px 0 22px 22px; border-radius:18px; box-shadow:0 20px 60px #0008; }
  .screen { flex:1; min-width:0; min-height:440px; overflow-wrap:anywhere; background:var(--paper); color:var(--ink); padding:34px 40px; display:flex; flex-direction:column; }
  .edge { flex:none; width:56px; margin-left:18px; background:var(--edge); border-radius:0 18px 18px 0; border:0; cursor:pointer; color:#fff; writing-mode:vertical-rl; font-weight:700; letter-spacing:.2em; font-size:13px; }
  .edge:disabled { background:#5a1a22; cursor:default; color:#fff9; }
  button:focus-visible { outline:3px solid #4c9dff; outline-offset:3px; }
  .top { font-size:15px; color:var(--dim); text-transform:uppercase; letter-spacing:.12em; }
  h1 { font-size:clamp(26px, 6vw, 44px); line-height:1.1; margin:22px 0 14px; }
  .detail { font-size:20px; line-height:1.4; flex:1; white-space:pre-wrap; }
  .meta { font-size:19px; margin-top:10px; } .meta b { display:inline-block; width:100px; color:var(--dim); font-weight:600; }
  .bar { display:flex; flex-wrap:wrap; gap:12px; justify-content:space-between; align-items:center; margin-top:18px; border-top:2px solid var(--ink); padding-top:14px; }
  .deny { background:none; border:2px solid var(--ink); color:var(--ink); padding:12px 20px; font-size:16px; cursor:pointer; }
  .idle { margin:auto; text-align:center; font-size:28px; }
  .go { display:inline-block; margin-top:20px; padding:14px 22px; font-size:18px; color:var(--paper); background:var(--ink); text-decoration:none; }
  .note { color:#c4c4c4; font-size:14px; line-height:1.5; text-align:center; margin:14px 0 0; } .note a { color:inherit; }
  @media (max-width:600px) { .deck { padding:12px 0 12px 12px; } .screen { padding:20px 18px; } .edge { margin-left:10px; } }
</style></head>
<body><main>
  <div class="deck">
    <div class="screen" id="screen" aria-live="polite"><div class="idle">Loading</div></div>
    <button class="edge" id="approve" disabled>PRESS TO APPROVE</button>
  </div>
  <p class="note">An AI agent wrote this text. Approve only if you asked for it. This page never asks for a password.<br>
  On-screen preview of the TS-01 desk device. <a href="/privacy">Privacy</a></p>
</main>
<script nonce="${nonce}">
const api = "/api" + location.pathname;
const screen_ = document.getElementById("screen");
const approve = document.getElementById("approve");
const SAY = {
  approved: "Approved. You can close this page.",
  denied: "Denied. You can close this page.",
  expired: "This request expired. Nothing was approved.",
  cancelled: "The agent withdrew this request.",
  gone: "Nothing here. The request is over or the link is incomplete.",
  signin: "Sign in to see this request.",
  other: "This request belongs to another Google account.",
};
let shown = false, busy = false, timer;
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.textContent = text;
  return n;
}
function finish(status) {
  clearInterval(timer);
  approve.disabled = true;
  const box = el("div", "idle", SAY[status] || SAY.gone);
  if (status === "signin" || status === "other") {
    const go = el("a", "go", status === "signin" ? "Sign in with Google" : "Switch account");
    go.href = "/login?r=" + location.pathname.slice(3);
    box.append(document.createElement("br"), go);
  }
  screen_.replaceChildren(box);
}
function meta(label, value) {
  const d = el("div", "meta", "");
  d.append(el("b", "", label), value);
  return d;
}
function show(it) {
  if (shown) return;
  shown = true;
  const bar = el("div", "bar", "");
  const deny = el("button", "deny", "Deny");
  deny.onclick = () => decide(false);
  const until = new Date(it.expires_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  bar.append(el("span", "", "Expires at " + until), deny);
  screen_.replaceChildren(...[
    el("div", "top", it.kind + " · asked by " + it.agent),
    el("h1", "", it.title),
    el("div", "detail", it.detail),
    it.amount && meta("Amount", it.amount),
    it.recipient && meta("To", it.recipient),
    bar,
  ].filter(Boolean));
  approve.disabled = false;
}
async function call(init) {
  const r = await fetch(api, { ...init, headers: { "x-ts01": "1", "content-type": "application/json" } });
  const known = { 401: "signin", 403: "other", 404: "gone" }[r.status];
  if (known) return { status: known };
  if (!r.ok) throw new Error("try again");
  return r.json();
}
async function tick() {
  if (busy) return;
  try {
    const it = await call({});
    if (busy) return;
    it.status === "pending" ? show(it) : finish(it.status);
  } catch { /* offline: keep the last picture, try again */ }
}
async function decide(yes) {
  if (busy) return;
  busy = true;
  approve.disabled = true;
  try {
    finish((await call({ method: "POST", body: JSON.stringify({ approve: yes }) })).status);
  } catch {
    busy = false;
    approve.disabled = false;
    alert("That didn't go through. Check your connection and press again.");
  }
}
approve.onclick = () => decide(true);
tick();
timer = setInterval(tick, 3000);
</script></body></html>`;

const doc = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${BASE}
  body { background:var(--paper); color:var(--ink); line-height:1.55; font-size:17px; padding:40px 20px 80px; }
  main { max-width:720px; margin:0 auto; } h1 { font-size:36px; line-height:1.15; margin:0 0 12px; } h2 { font-size:21px; margin:36px 0 8px; }
  a { color:#a50d26; } code { background:#dbd8d0; padding:2px 6px; overflow-wrap:anywhere; } table { border-collapse:collapse; width:100%; }
  button { font:inherit; padding:12px 20px; margin:16px 8px 0 0; border:2px solid var(--ink); background:none; color:var(--ink); cursor:pointer; } .yes { background:var(--ink); color:var(--paper); }
  td, th { text-align:left; vertical-align:top; padding:8px 12px 8px 0; border-bottom:1px solid #c9c6bd; }
</style></head><body><main>${body}</main></body></html>`;

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const messagePage = (text) => doc("TS-01 connector", `<h1>${escape(text)}</h1><p><a href="/">About the TS-01 connector</a></p>`);

// Everything here came from the app that asks, so all of it is escaped.
export const consentPage = (d, handle) => doc("Connect to TS-01", `
<h1>Connect ${escape(d.clientName)} to TS-01?</h1>
<p>${d.clientDomain ? `This app is published by <strong>${escape(d.clientDomain)}</strong>.` : "This app's name is not verified."} Access goes to <strong>${escape(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? "<p><strong>That is an app on this computer.</strong> Continue only if you just started connecting from it.</p>" : ""}
<table>
<tr><th>It can</th><td>Create approval requests for you, read your answers, and cancel its requests</td></tr>
<tr><th>It can't</th><td>Approve anything. Only you can, signed in on the approval page</td></tr>
</table>
<p>Next, Google asks which account to use. We get an account number, not your name or email.</p>
<form method="post"><input type="hidden" name="handle" value="${escape(handle)}">
<button name="decision" value="allow" class="yes">Continue with Google</button> <button name="decision" value="deny">Cancel</button></form>`);

export const HOME = doc("TS-01 connector", `
<h1>Claude asks before it acts</h1>
<p>This connector gives Claude a way to ask you first. Claude makes a page that shows the exact action. You open it and press approve or deny. Claude reads your answer.</p>
<p>It works in your browser. You sign in with Google, and you need no device. It previews the approval screen of TS-01, a desk device that Thirdstop is developing.</p>
<h2>Set it up</h2>
<p>In Claude, add a custom connector with this address, then sign in with Google.</p>
<p><code>https://ts01-mcp.codesavory.dev/mcp</code></p>
<h2>Try it</h2>
<ul>
<li>"Draft a reply to Priya, and ask me on TS-01 before you send it."</li>
<li>"Ask for my approval on TS-01 before you add anything to my calendar."</li>
<li>"Find a time to clean up my old files, and get my OK on TS-01 before each delete."</li>
</ul>
<h2>Tools</h2>
<table>
<tr><th>Tool</th><th>What it does</th></tr>
<tr><td><code>request_approval</code></td><td>Makes the page for one action and returns its link. Runs nothing.</td></tr>
<tr><td><code>get_decision</code></td><td>Reads the answer: pending, approved, denied, expired or cancelled.</td></tr>
<tr><td><code>cancel_request</code></td><td>Withdraws a request you haven't answered.</td></tr>
</table>
<h2>Good to know</h2>
<ul>
<li>This records your answer. It can't force an agent to wait for it, so keep Claude's own permission prompts on.</li>
<li>Only the Google account you connected can see or answer a request. The link alone is not enough.</li>
<li>An agent that controls a browser where you're signed in could press the button itself. Don't give one that access.</li>
<li>Requests expire after 15 minutes unless the agent asks for longer, up to 24 hours.</li>
</ul>
<h2>Help</h2>
<p><a href="mailto:support@codesavory.dev">support@codesavory.dev</a> · <a href="https://github.com/codesavory-dev/ts01-mcp">Source code</a> · <a href="/privacy">Privacy</a></p>`);

export const PRIVACY = doc("Privacy · TS-01 connector", `
<h1>Privacy</h1>
<p>For the TS-01 connector at ts01-mcp.codesavory.dev, run by Thirdstop, a Codesavory studio. Last updated 23 December 2026.</p>
<h2>What we store</h2>
<p>Two things:</p>
<ul>
<li>What the agent sends for one request: title, detail, type, amount, recipient and agent name.</li>
<li>A scrambled form (a hash) of your Google account number, to tie requests to you. We ask Google for nothing else, so we don't get your name, email or contacts.</li>
</ul>
<p></p>
<h2>How long</h2>
<table>
<tr><th>Data</th><th>Deleted</th></tr>
<tr><td>The request's text</td><td>As soon as you approve or deny, or when it is cancelled or expires (24 hours at most)</td></tr>
<tr><td>The answer and its times</td><td>One hour after that</td></tr>
<tr><td>The connection between the app and your account</td><td>30 days after you connect, or when the app disconnects. Then you sign in again</td></tr>
</table>
<h2>How we use it</h2>
<p>To show you the request and give the agent your answer. Nothing else. We don't sell it, use it for ads, or train AI on it.</p>
<h2>Who else handles it</h2>
<p>Google signs you in, so it knows you use this connector. It never sees your requests. Cloudflare hosts the connector. It processes requests for us, and sees technical data such as IP addresses, which we also use to block floods of requests. We keep no logs of request text. We share data with nobody else, unless the law requires it.</p>
<h2>Cookies</h2>
<p>Only the ones sign-in needs: one that keeps you signed in for 24 hours, and short ones while you sign in. We use no analytics or ads.</p>
<h2>Contact</h2>
<p>Questions or a deletion request: <a href="mailto:support@codesavory.dev">support@codesavory.dev</a></p>
<p><a href="/">Back to the connector</a></p>`);
