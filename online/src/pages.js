// The pages: approve or deny one request, connect an app, docs, privacy.

// The look is the TS-01 site's: e-ink paper, signal red, Tiro Tamil for headlines,
// Geist for text, Doto (dot matrix) for the product name. Everything is self-hosted.
const BASE = `
  @font-face { font-family:"Geist"; src:url("/fonts/Geist-Variable.woff2") format("woff2"); font-weight:100 900; font-display:swap; }
  @font-face { font-family:"Geist Mono"; src:url("/fonts/GeistMono-Variable.woff2") format("woff2"); font-weight:100 900; font-display:swap; }
  @font-face { font-family:"Doto"; src:url("/fonts/Doto-Variable-latin.woff2") format("woff2"); font-weight:100 900; font-display:swap; }
  @font-face { font-family:"Tiro Tamil"; src:url("/fonts/TiroTamil-latin.woff2") format("woff2"); font-display:swap; }
  :root { color-scheme:light dark; --bg:light-dark(#efede6,#0c0c0d); --panel:light-dark(#f8f7f2,#141416); --fg:light-dark(#111112,#ecebe6); --mut:light-dark(#57575c,#a3a3a9);
    --line:light-dark(#d0ccc0,#2c2c30); --dots:light-dark(#11111210,#ffffff0c); --link:light-dark(#a21f16,#fc867e); --red:#c8291e; --sig:light-dark(#c8291e,#f6574c); --ph1:light-dark(#fbfaf6,#26262a); --ph2:light-dark(#e4e1d8,#111113);
    --text:"Geist", ui-sans-serif, -apple-system, "Helvetica Neue", Arial, sans-serif; --serif:"Tiro Tamil", Georgia, serif; --dot:"Doto", ui-monospace, monospace; --mono:"Geist Mono", ui-monospace, Menlo, monospace;
    --paper:#e9e7e1; --ink:#161616; --dim:#5f5e5a; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:var(--text); }
  .google { display:inline-flex; align-items:center; justify-content:center; gap:12px; min-height:48px; padding:12px 16px; border:1px solid #747775; border-radius:4px;
    background:#fff; color:#1f1f1f; font:500 17px/24px "Google Sans", Roboto, var(--text); text-decoration:none; cursor:pointer; }
  .google:hover { background:#f7f8f8; } .google img { width:24px; height:24px; flex:none; }`;

// Google's branding rules for this button: their own G, in colour, on white, never redrawn.
// It is cropped from signin-assets.zip, https://developers.google.com/identity/branding-guidelines
const googleLabel = (text) => `<img src="/img/google-g.png" width="24" height="24" alt="">${text}`;

// The same header as ts01.codesavory.dev: product left, studio right.
const HEADER = `<header class="nav"><a class="mark" href="https://ts01.codesavory.dev/"><b>TS-01</b><span>AI Deck</span></a>
<a class="by" href="https://thirdstop.codesavory.dev/">By <svg width="14" height="14" viewBox="0 0 32 32" aria-hidden="true"><polygon points="16,3 27,9.5 27,22.5 16,29 5,22.5 5,9.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/><polygon points="16,3 27,9.5 22,12.5 16,9 10,12.5 5,9.5" fill="#c8291e"/></svg> Thirdstop</a></header>`;

export const requestPage = (nonce) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>Approve or deny · TS-01</title>
<style>${BASE}
  body { min-height:100vh; display:grid; place-items:center; background:#2b2b2b; padding:12px; }
  main { width:min(860px, 100%); }
  .deck { display:flex; background:#1b1b1b; padding:22px 0 22px 22px; border-radius:18px; box-shadow:0 20px 60px #0008; }
  .screen { flex:1; min-width:0; min-height:440px; overflow-wrap:anywhere; background:var(--paper); color:var(--ink); padding:34px 40px; display:flex; flex-direction:column; }
  .edge { flex:none; width:56px; margin-left:18px; background:var(--red); border-radius:0 18px 18px 0; border:0; cursor:pointer; color:#fff; writing-mode:vertical-rl; font-weight:700; letter-spacing:.2em; font-size:13px; }
  .edge:disabled { background:#5a1a22; cursor:default; color:#fff9; }
  button:focus-visible { outline:3px solid #4c9dff; outline-offset:3px; }
  .top { font-size:15px; color:var(--dim); text-transform:uppercase; letter-spacing:.12em; }
  h1 { font-size:clamp(26px, 6vw, 44px); line-height:1.1; margin:22px 0 14px; }
  .detail { font-size:20px; line-height:1.4; flex:1; white-space:pre-wrap; }
  .meta { font-size:19px; margin-top:10px; } .meta b { display:inline-block; width:100px; color:var(--dim); font-weight:600; }
  .bar { display:flex; flex-wrap:wrap; gap:12px; justify-content:space-between; align-items:center; margin-top:18px; border-top:2px solid var(--ink); padding-top:14px; }
  .deny { background:none; border:2px solid var(--ink); color:var(--ink); padding:12px 20px; font-size:16px; cursor:pointer; }
  .idle { margin:auto; text-align:center; font-size:28px; }
  .idle .google { margin-top:20px; }
  .idle .tell { display:inline-block; margin-top:22px; font-size:15px; color:inherit; }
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
<template id="signin"><a class="google">${googleLabel("Sign in with Google")}</a></template>
<template id="other"><a class="google">${googleLabel("Switch Google account")}</a></template>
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
    const go = document.getElementById(status).content.firstElementChild.cloneNode(true);
    go.href = "/login?r=" + location.pathname.slice(3);
    box.append(document.createElement("br"), go);
  }
  // After a decision: a plain link to the TS-01 site. This page collects nothing more.
  if (status === "approved" || status === "denied") {
    const ask = el("a", "tell", "Has an agent ever done something you didn't want? Tell us");
    ask.href = "https://ts01.codesavory.dev/#waitlist";
    ask.target = "_blank"; ask.rel = "noopener";
    box.append(document.createElement("br"), ask);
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

const doc = (title, body, css = "", head = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">${head}
<style>${BASE}
  body { min-height:100vh; background:radial-gradient(circle, var(--dots) 1px, transparent 1.2px) 0 0 / 6px 6px, var(--bg); color:var(--fg); line-height:1.55; font-size:17px; }
  main { max-width:760px; margin:0 auto; padding:28px 20px 80px; }
  .nav { display:flex; align-items:center; justify-content:space-between; gap:16px; min-height:56px; padding:0 20px; background:var(--bg); border-bottom:1px solid var(--line); }
  .nav a { display:inline-flex; align-items:center; gap:10px; min-height:44px; text-decoration:none; color:var(--mut); font:500 12px var(--mono); letter-spacing:.14em; text-transform:uppercase; }
  .mark b { font:800 21px/1 var(--dot); letter-spacing:.02em; color:var(--fg); } .nav .by { gap:7px; }
  h1 { font:400 clamp(36px, 6vw, 54px)/1.04 var(--serif); letter-spacing:-.01em; margin:44px 0 16px; text-wrap:balance; }
  h2 { font:400 27px/1.15 var(--serif); margin:44px 0 10px; }
  a { color:var(--link); } code { background:var(--panel); border:1px solid var(--line); padding:2px 6px; overflow-wrap:anywhere; } table { border-collapse:collapse; width:100%; }
  td:first-child code { white-space:nowrap; }
  td, th { text-align:left; vertical-align:top; padding:10px 14px 10px 0; border-bottom:1px solid var(--line); }
  button { font:inherit; color:inherit; cursor:pointer; }
  a:focus-visible, button:focus-visible { outline:3px solid light-dark(#1a66d6,#7aa6f5); outline-offset:3px; }
${css}</style></head><body>${body}</body></html>`;

const plain = (title, body, head) => doc(title, `${HEADER}<main>${body}</main>`, "", head);

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const messagePage = (text) => plain("TS-01 connector", `<h1>${escape(text)}</h1><p><a href="/">About the TS-01 connector</a></p>`);

const CONSENT_CSS = `
  main { max-width:1120px; padding:clamp(28px, 7vh, 72px) 24px 64px; display:grid; grid-template-columns:minmax(0, 1.1fr) minmax(0, 1fr); gap:clamp(32px, 5vw, 64px); align-items:center; }
  figure { margin:0; position:relative; aspect-ratio:4/3; display:grid; place-items:center; border:1px solid var(--line); border-radius:14px; background:radial-gradient(ellipse at 50% 55%, var(--ph1) 0%, var(--ph2) 80%); }
  figure img { display:block; width:86%; height:auto; }
  figcaption { position:absolute; right:14px; bottom:11px; font:500 11px var(--mono); letter-spacing:.14em; text-transform:uppercase; color:var(--mut); }
  .steps { display:flex; gap:8px 20px; flex-wrap:wrap; list-style:none; margin:0; padding:0; font-size:14px; color:var(--mut); }
  .steps li { display:flex; align-items:center; gap:7px; } .steps li::before { content:""; width:9px; height:9px; background:var(--line); }
  .steps .now { color:var(--fg); font-weight:600; } .steps .now::before { background:var(--fg); }
  h1 { margin:18px 0 12px; } h1 span { font:800 .98em/1 var(--dot); letter-spacing:-.03em; white-space:nowrap; color:var(--sig); }
  main p { margin:0; } main p + p { margin-top:10px; }
  dl { margin:20px 0 24px; border-top:1px solid var(--line); } dl div { display:grid; grid-template-columns:74px minmax(0, 1fr); padding:10px 0; border-bottom:1px solid var(--line); } dt { font-weight:600; } dd { margin:0; }
  .google { width:100%; margin:0 0 12px; } .small { font-size:15px; color:var(--mut); } .small strong { color:var(--fg); font-weight:600; }
  .cancel { display:block; margin:10px 0 0; padding:0; border:0; background:none; min-height:44px; text-decoration:underline; text-underline-offset:3px; }
  @media (max-width:860px) {
    main { grid-template-columns:minmax(0, 1fr); padding:16px 20px 32px; gap:22px; } figure { aspect-ratio:auto; height:176px; } figure img { width:min(76%, 300px); }
    .steps { gap:6px 12px; font-size:13px; } .steps li { gap:5px; } h1 { margin:14px 0 10px; } dl { margin:16px 0 20px; }
  }
`;

// Everything here came from the app that asks, so all of it is escaped.
export const consentPage = (d, handle) => doc("Connect to TS-01", `
${HEADER}
<main>
<figure><img src="/img/ts01.webp" width="1104" height="533" alt="TS-01, a thin aluminium desk device. Its e-ink screen asks: approve, run tests?"><figcaption>Render</figcaption></figure>
<section>
<ol class="steps"><li class="now" aria-current="step">Review</li><li>Sign in at Google</li><li>Back to ${escape(d.clientName)}</li></ol>
<h1>Connect ${escape(d.clientName)} to <span>TS-01?</span></h1>
<p>${d.clientDomain && d.clientDomain === d.redirectHost
    ? `This app is published by <strong>${escape(d.clientDomain)}</strong>, and access goes there.`
    : `${d.clientDomain ? `This app is published by <strong>${escape(d.clientDomain)}</strong>.` : "This app's name is not verified."} Access goes to <strong>${escape(d.redirectHost)}</strong>.`}</p>
${d.redirectIsLoopback ? "<p><strong>That is an app on this computer.</strong> Continue only if you just started connecting from it.</p>" : ""}
<dl>
<div><dt>It can</dt><dd>Ask for your approval, read your answers and cancel its requests</dd></div>
<div><dt>It can't</dt><dd>Approve anything. Only you can, signed in on the approval page</dd></div>
</dl>
<form method="post"><input type="hidden" name="handle" value="${escape(handle)}">
<button name="decision" value="allow" class="google">${googleLabel("Sign in with Google")}</button>
<p class="small">Google handles the sign-in on its own page, <strong>accounts.google.com</strong>. We never see your password. We get an account number, not your name or email. <a href="/privacy" target="_blank" rel="noopener">Privacy</a></p>
<button name="decision" value="deny" class="cancel">Cancel</button></form>
</section>
</main>`, CONSENT_CSS);

export const HOME = plain("TS-01 connector", `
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
<h2>The gate for Claude Code</h2>
<p>The tools above let an agent ask. The gate makes it wait. The <a href="https://github.com/codesavory-dev/ts01-mcp">TS-01 plugin</a> for Claude Code holds risky actions, such as deletes, force pushes and deploys, and shows the exact command in your <a href="/inbox">inbox</a>. The action runs only after you approve it there. Turn on alerts there and your phone tells you when something waits. You pair your computer once on the <a href="/pair">pair page</a> and choose which projects the gate covers. It never touches the others.</p>
<h2>Help</h2>
<p><a href="mailto:support@codesavory.dev">support@codesavory.dev</a> · <a href="https://github.com/codesavory-dev/ts01-mcp">Source code</a> · <a href="/privacy">Privacy</a></p>`);

export const PRIVACY = plain("Privacy · TS-01 connector", `
<h1>Privacy</h1>
<p>For the TS-01 connector at ts01-mcp.codesavory.dev, run by Thirdstop, a Codesavory studio. Last updated 25 December 2026.</p>
<h2>What we store</h2>
<p>Four things:</p>
<ul>
<li>What the agent sends for one request: title, detail, type, amount, recipient and agent name. For the gate in Claude Code, that is the tool's name, its exact input such as the command, the folder it runs in, and a fingerprint (a hash) of those.</li>
<li>If you pair a computer for the gate: a hash of the key that computer made, the computer's name, and the date. The key itself never leaves your computer.</li>
<li>A scrambled form (a hash) of your Google account number, to tie requests to you. We ask Google for nothing else, so we don't get your name, email or contacts.</li>
<li>If you turn on alerts: the address your browser gives us for sending them to that device.</li>
</ul>
<p></p>
<h2>How long</h2>
<table>
<tr><th>Data</th><th>Deleted</th></tr>
<tr><td>The request's text</td><td>As soon as you approve or deny, or when it is cancelled or expires (24 hours at most)</td></tr>
<tr><td>The answer, its times, and a gate request's fingerprint</td><td>One hour after that</td></tr>
<tr><td>The list of your requests that still wait</td><td>When each one is answered or expires</td></tr>
<tr><td>A paired computer</td><td>When you remove it on the inbox page or unpair it on the computer</td></tr>
<tr><td>A device's alert address</td><td>When you turn alerts off, or when we send an alert and the browser says the address is gone</td></tr>
<tr><td>A count of computers that used the gate each week</td><td>After 8 weeks. It holds a short hash per computer, no text</td></tr>
<tr><td>The connection between the app and your account</td><td>30 days after you connect, or when the app disconnects. Then you sign in again</td></tr>
</table>
<h2>How we use it</h2>
<p>To show you the request and give the agent your answer. Nothing else. We don't sell it, use it for ads, or train AI on it.</p>
<h2>Who else handles it</h2>
<p>Google signs you in, so it knows you use this connector. It never sees your requests. Cloudflare hosts the connector. It processes requests for us, and sees technical data such as IP addresses, which we also use to block floods of requests. We keep no logs of request text. If you turn on alerts, your browser's maker (Apple, Google, Mozilla or Microsoft) delivers them. An alert we send is empty: it tells them that something waits, never what. We share data with nobody else, unless the law requires it.</p>
<h2>Cookies</h2>
<p>Only the ones sign-in needs: one that keeps you signed in for 24 hours, and short ones while you sign in. We use no analytics or ads.</p>
<h2>Contact</h2>
<p>Questions or a deletion request: <a href="mailto:support@codesavory.dev">support@codesavory.dev</a></p>
<p><a href="/">Back to the connector</a></p>`);

// Pairing a computer with the signed-in account. The code comes from the pair
// command on that computer; everything shown is set as text, never as HTML.
export const pairPage = (nonce) => plain("Pair a computer · TS-01", `
<h1>Pair this computer?</h1>
<p>A paired computer can send you actions to approve. It can never approve one. Only do this if you just ran the pair command yourself.</p>
<p><label for="code">Code from your terminal</label><br>
<input id="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="9" style="font:600 22px ui-monospace,monospace; letter-spacing:.12em; padding:10px 12px; width:11em; margin:8px 0 14px"></p>
<p><button id="go" type="button" style="min-height:44px; padding:0 22px; font-weight:600">Pair</button></p>
<p id="say" role="status"></p>
<script nonce="${nonce}">
const input = document.getElementById("code"), go = document.getElementById("go"), say = document.getElementById("say");
const clean = (t) => t.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
const kept = clean(location.hash.slice(1)) || sessionStorage.getItem("ts01-pair") || "";
if (location.hash) history.replaceState(null, "", location.pathname);
if (kept) input.value = kept.slice(0, 4) + "-" + kept.slice(4);
go.onclick = async () => {
  const code = clean(input.value);
  if (code.length !== 8) return void (say.textContent = "The code has 8 letters and numbers.");
  sessionStorage.setItem("ts01-pair", code);
  go.disabled = true;
  try {
    const r = await fetch("/api/pair", { method: "POST", headers: { "x-ts01": "1", "content-type": "application/json" }, body: JSON.stringify({ code }) });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) {
      say.textContent = "Sign in first, then press Pair again. ";
      const a = document.createElement("a");
      a.href = "/login?to=pair";
      a.textContent = "Sign in with Google";
      say.append(a);
    } else if (r.ok) {
      sessionStorage.removeItem("ts01-pair");
      say.textContent = "Paired: " + data.label + ". You can close this page.";
      input.disabled = true;
      return;
    } else say.textContent = data.error || "That didn't work. Try again.";
  } catch {
    say.textContent = "No connection. Try again.";
  }
  go.disabled = false;
};
</script>`);

// The inbox: gate requests that wait for the signed-in account, newest list
// within seconds. Everything a computer sent is set as text, never as HTML.
export const inboxPage = (nonce) => plain("Inbox · TS-01", `
<style>
  .card { border:1px solid var(--line); border-radius:12px; padding:16px; margin:0 0 14px; }
  .card .from { font-size:13px; color:var(--mut); letter-spacing:.04em; }
  .card h2 { margin:6px 0 10px; font-size:22px; }
  .card pre { margin:0 0 14px; padding:12px; border-radius:8px; background:rgba(127,127,127,.14); font:500 15px/1.45 ui-monospace,monospace; white-space:pre-wrap; overflow-wrap:anywhere; max-height:40vh; overflow:auto; }
  .card .where { font-size:13px; color:var(--mut); margin:-6px 0 12px; overflow-wrap:anywhere; }
  .row { display:flex; gap:10px; } .row button { flex:1; min-height:48px; border-radius:10px; border:1px solid var(--line); font-weight:700; font-size:17px; background:none; }
  .row .yes { background:var(--sig); border-color:var(--sig); color:#fff; }
  #pcs li { display:flex; justify-content:space-between; align-items:center; gap:12px; padding:8px 0; border-bottom:1px solid var(--line); }
  #alerts { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; margin:0 0 22px; } #alerts:empty { display:none; } #alerts button { min-height:44px; padding:0 16px; border:1px solid var(--line); border-radius:10px; background:none; font-weight:600; font-size:16px; }
  #pcs { list-style:none; padding:0; margin:0; } #pcs button { min-height:36px; padding:0 12px; border:1px solid var(--line); border-radius:8px; background:none; }
</style>
<h1>Waiting for you</h1>
<p id="say" role="status">Loading.</p>
<div id="list"></div>
<div id="alerts" role="status"></div>
<h2>Paired computers</h2>
<ul id="pcs"></ul>
<p class="small">A paired computer can send actions here. It can never approve one. Turn on alerts on your phone, or keep this page open there while your agent works.</p>
<script nonce="${nonce}">
const H = { "x-ts01": "1", "content-type": "application/json" };
const list = document.getElementById("list"), say = document.getElementById("say"), pcs = document.getElementById("pcs");
const cards = new Map();
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
function signIn() {
  say.textContent = "Sign in to see your requests. ";
  const a = el("a", "", "Sign in with Google");
  a.href = "/login?to=inbox";
  say.append(a);
}
async function decide(id, approve, card) {
  for (const b of card.querySelectorAll("button")) b.disabled = true;
  const r = await fetch("/api/r/" + id, { method: "POST", headers: H, body: JSON.stringify({ approve }) }).catch(() => null);
  if (r && r.status === 401) return signIn();
  // The server answers with the status it recorded. A press after the time ran out comes back as "expired".
  const status = r && r.ok ? (await r.json().catch(() => ({}))).status : null;
  const word = { approved: "Approved.", denied: "Denied.", expired: "Too late. The time ran out, so the action was refused.", cancelled: "The agent took this request back." }[status];
  card.replaceChildren(el("div", "from", word || (r ? "That request is over." : "No connection. Your answer was not recorded.")));
  setTimeout(() => { card.remove(); cards.delete(id); count(); }, status === (approve ? "approved" : "denied") ? 1500 : 6000);
}
async function add(id) {
  const card = el("div", "card");
  cards.set(id, card);
  const r = await fetch("/api/r/" + id, { headers: H }).catch(() => null);
  const it = r && r.ok ? await r.json() : null;
  if (!it || it.status !== "pending") return void cards.delete(id);
  const until = new Date(it.expires_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
  const row = el("div", "row"), no = el("button", "", "Deny"), yes = el("button", "yes", "Approve");
  no.onclick = () => decide(id, false, card);
  yes.onclick = () => decide(id, true, card);
  row.append(no, yes);
  card.append(el("div", "from", it.agent + " · until " + until), el("h2", "", it.title), el("pre", "", it.detail), it.cwd ? el("div", "where", "in " + it.cwd) : "", row);
  list.prepend(card);
}
function count() {
  const n = list.children.length;
  say.textContent = n ? n + (n === 1 ? " action waits." : " actions wait.") : "Nothing is waiting.";
  document.title = (n ? "(" + n + ") " : "") + "Inbox · TS-01";
}
async function loop() {
  let first = true;
  for (;;) {
    const have = [...cards.keys()].join(",");
    const r = await fetch("/api/inbox?wait_s=" + (first ? 0 : 20) + "&have=" + have, { headers: H }).catch(() => null);
    first = false;
    if (r && r.status === 401) return signIn();
    if (!r || !r.ok) { say.textContent = "No connection. Trying again."; await new Promise((ok) => setTimeout(ok, 3000)); continue; }
    const ids = (await r.json()).requests.map((x) => x.id);
    for (const [id, card] of cards) if (!ids.includes(id) && !card.querySelector("button:disabled")) { card.remove(); cards.delete(id); }
    await Promise.all(ids.filter((id) => !cards.has(id)).map(add));
    count();
  }
}
async function computers() {
  const r = await fetch("/api/computers", { headers: H }).catch(() => null);
  if (!r || !r.ok) return;
  const all = (await r.json()).computers;
  pcs.replaceChildren(...all.map((c) => {
    const li = el("li"), b = el("button", "", "Remove");
    b.onclick = async () => { b.disabled = true; await fetch("/api/computers", { method: "POST", headers: H, body: JSON.stringify({ remove: c.id }) }); computers(); };
    li.append(el("span", "", c.label + " · since " + new Date(c.created_at).toLocaleDateString()), b);
    return li;
  }));
  if (!all.length) pcs.replaceChildren(el("li", "", "None yet. Run the pair command from the TS-01 plugin in the project you want covered."));
}
// Alerts on this device. The push is empty; /sw.js writes the words here.
const box = document.getElementById("alerts");
const button = (text, run) => { const b = el("button", "", text); b.onclick = async () => { b.disabled = true; try { await run(); } catch { show("That didn't work. Try again.", b); } b.disabled = false; }; return b; };
const show = (text, ...more) => box.replaceChildren(el("span", "", text), ...more);
const tell = async (what, address) => {
  const r = await fetch("/api/alerts", { method: "POST", headers: H, body: JSON.stringify({ do: what, address }) });
  if (r.status === 401) signIn();
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error);
  return data;
};
async function alerts() {
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) {
    return show("standalone" in navigator && !navigator.standalone
      ? "To get alerts on iPhone or iPad: tap Share, then Add to Home Screen. Open TS-01 from there and turn on alerts."
      : "This browser can't show alerts. Keep this page open instead.");
  }
  const r = await fetch("/api/alerts", { headers: H }).catch(() => null);
  if (!r || !r.ok) return; // signed out: the page already asks to sign in
  const { key } = await r.json();
  const worker = await navigator.serviceWorker.register("/sw.js");
  const blocked = () => show("Alerts are blocked for this site. Allow notifications in your browser or phone settings, then reload.");
  const on = (sub, text) => show(text, button("Send a test", async () => {
    const { result } = await tell("test", sub.endpoint);
    if (result === "gone") { await sub.unsubscribe(); return off(); }
    on(sub, result === "sent" ? "Test sent. It should arrive in a few seconds." : "The alert service didn't answer. Try again.");
  }), button("Turn off", async () => { await tell("off", sub.endpoint); await sub.unsubscribe(); off(); }));
  const off = () => show("Get an alert when an action waits.", button("Turn on alerts", async () => {
    // Asked first, straight from the press: Safari refuses it any later.
    if ((await Notification.requestPermission()) !== "granted") return blocked();
    await navigator.serviceWorker.ready;
    const sub = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await tell("on", sub.endpoint);
    on(sub, "Alerts are on for this device.");
  }));
  if (Notification.permission === "denied") return blocked();
  const sub = await worker.pushManager.getSubscription();
  if (!sub) return off();
  await tell("on", sub.endpoint); // the browser may have changed the address
  on(sub, "Alerts are on for this device.");
}
loop();
computers();
alerts().catch(() => {});
</script>`, `
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/img/icon-180.png"><meta name="theme-color" content="#efede6" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#0c0c0d" media="(prefers-color-scheme: dark)">`);
