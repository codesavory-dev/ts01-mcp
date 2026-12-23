// Screen simulator: a browser view of the TS-01 e-ink approval screen.
//
// Lets anyone try the MCP server with no hardware. It shows the oldest
// pending request at the deck's 800 x 480 resolution, with two buttons that
// stand in for the fingerprint press (approve) and the swipe away (deny).
//
// Localhost only. Decisions need a custom header and a same-origin request,
// so another web page open in the browser can't approve anything. A local
// program with a shell still could: the real deck's fingerprint is the
// security boundary, this is a demo of the flow.

import http from "node:http";

const HEADER = "x-ts01-sim";

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TS-01 simulator</title>
<style>
  :root { --paper:#e9e7e1; --ink:#161616; --dim:#6b6a66; --edge:#c8102e; }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#2b2b2b;
         font-family: ui-sans-serif, -apple-system, "Helvetica Neue", Arial, sans-serif; }
  body > div { width:min(884px, 100vw - 24px); }
  .deck { display:flex; align-items:stretch; background:#1b1b1b; padding:22px 0 22px 22px;
          border-radius:18px; box-shadow:0 20px 60px #0008; }
  .screen { flex:1; min-width:0; height:480px; overflow-wrap:anywhere; background:var(--paper); color:var(--ink); padding:34px 40px;
            display:flex; flex-direction:column; filter:grayscale(1) contrast(1.05); }
  .edge { flex:none; width:44px; margin-left:18px; background:var(--edge); border-radius:0 18px 18px 0;
          border:0; cursor:pointer; color:#fff; writing-mode:vertical-rl; font-weight:700;
          letter-spacing:.2em; font-size:12px; }
  .edge:disabled { background:#5a1a22; cursor:default; color:#fff6; }
  .top { display:flex; justify-content:space-between; font-size:15px; color:var(--dim);
         text-transform:uppercase; letter-spacing:.12em; }
  h1 { font-size:clamp(26px, 6vw, 44px); line-height:1.1; margin:26px 0 14px; font-weight:800; }
  .detail { font-size:21px; line-height:1.4; flex:1; overflow:auto; }
  .meta { font-size:20px; margin-top:10px; }
  .meta b { display:inline-block; width:120px; color:var(--dim); font-weight:600; }
  .bar { display:flex; justify-content:space-between; align-items:center; margin-top:18px;
         border-top:2px solid var(--ink); padding-top:14px; font-size:16px; }
  .deny { background:none; border:2px solid var(--ink); padding:8px 16px; font-size:16px; cursor:pointer; }
  .idle { margin:auto; text-align:center; font-size:30px; color:var(--dim); }
  .note { color:#bbb; font-size:13px; text-align:center; margin-top:14px; }
  @media (max-width:600px) { .deck { padding:12px 0 12px 12px; } .screen { padding:20px 18px; } .edge { margin-left:10px; } .meta b { width:90px; } }
</style></head>
<body><div>
  <div class="deck">
    <div class="screen" id="screen"><div class="idle">Nothing waiting</div></div>
    <button class="edge" id="approve" disabled title="Stands in for the fingerprint press">PRESS TO APPROVE</button>
  </div>
  <div class="note">TS-01 screen simulator. The red edge stands in for the fingerprint press.</div>
</div>
<script>
const H = { "${HEADER}": "1", "content-type": "application/json" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let current = null;
async function tick() {
  try {
    const r = await fetch("/api/pending", { headers: H });
    const { items } = await r.json();
    render(items);
  } catch { /* server gone, keep last frame like e-ink does */ }
}
function render(items) {
  const it = items[0];
  const scr = document.getElementById("screen");
  const btn = document.getElementById("approve");
  if (!it) { current = null; btn.disabled = true; scr.innerHTML = '<div class="idle">Nothing waiting</div>'; return; }
  if (current && current.id === it.id && current.n === items.length) return;
  current = { id: it.id, n: items.length };
  btn.disabled = false;
  const mins = Math.max(0, Math.round((Date.parse(it.expires_at) - Date.now()) / 60000));
  scr.innerHTML =
    '<div class="top"><span>' + esc(it.kind) + ' · ' + esc(it.agent) + '</span><span>' +
      (items.length > 1 ? '1 of ' + items.length : '') + '</span></div>' +
    '<h1>' + esc(it.title) + '</h1>' +
    '<div class="detail">' + esc(it.detail) + '</div>' +
    (it.amount ? '<div class="meta"><b>Amount</b>' + esc(it.amount) + '</div>' : '') +
    (it.recipient ? '<div class="meta"><b>To</b>' + esc(it.recipient) + '</div>' : '') +
    '<div class="bar"><span>Expires in ' + mins + ' min</span>' +
      '<button class="deny" id="deny">Swipe away (deny)</button></div>';
  document.getElementById("deny").onclick = () => decide(false);
}
async function decide(approve) {
  if (!current) return;
  const id = current.id; current = null;
  await fetch("/api/decision", { method: "POST", headers: H, body: JSON.stringify({ id, approve }) });
  tick();
}
document.getElementById("approve").onclick = () => decide(true);
tick(); setInterval(tick, 1000);
</script></body></html>`;

const send = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
};

function readJson(req, limit = 8 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

export function createScreenServer({ queue }) {
  const server = http.createServer(async (req, res) => {
    const { port } = server.address();
    const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    // Blocks DNS rebinding: only answer to our own loopback host name.
    if (!allowedHosts.includes(req.headers.host)) return send(res, 403, { error: "bad host" });
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (url.pathname === "/" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(PAGE);
      }
      if (url.pathname.startsWith("/api/")) {
        // Custom header forces a CORS preflight we never grant, so other sites can't call this.
        if (req.headers[HEADER] !== "1") return send(res, 403, { error: "missing header" });
        const origin = req.headers.origin;
        if (origin && !allowedHosts.map((h) => `http://${h}`).includes(origin)) {
          return send(res, 403, { error: "bad origin" });
        }
        if (url.pathname === "/api/pending" && req.method === "GET") {
          return send(res, 200, { items: queue.pending() });
        }
        if (url.pathname === "/api/decision" && req.method === "POST") {
          const b = await readJson(req);
          if (typeof b.id !== "string" || typeof b.approve !== "boolean") {
            return send(res, 400, { error: "need {id: string, approve: boolean}" });
          }
          const it = queue.decide(b.id, b.approve, "simulator");
          return it ? send(res, 200, { id: it.id, status: it.status }) : send(res, 404, { error: "unknown id" });
        }
      }
      return send(res, 404, { error: "not found" });
    } catch (e) {
      if (!res.headersSent) send(res, 400, { error: e.message });
    }
  });
  return server;
}

// Listen on the wanted port; if it's taken (another session runs one), take any free port.
export function listenScreen(server, port = 8788, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    let retried = false;
    const onErr = (e) => {
      if (e.code === "EADDRINUSE" && !retried) {
        retried = true;
        server.listen(0, host);
      } else reject(e);
    };
    server.on("error", onErr);
    server.once("listening", () => {
      server.off("error", onErr);
      resolve(`http://${host}:${server.address().port}/`);
    });
    server.listen(port, host);
  });
}
