#!/usr/bin/env node
// Pretend to be the deck. Lists what is waiting, or approves / denies one.
//
//   TS01_DEVICE_TOKEN=... node src/sim.js                 list pending
//   TS01_DEVICE_TOKEN=... node src/sim.js approve <id>
//   TS01_DEVICE_TOKEN=... node src/sim.js deny <id>
//   TS01_URL defaults to http://127.0.0.1:8787

const base = process.env.TS01_URL || "http://127.0.0.1:8787";
const token = process.env.TS01_DEVICE_TOKEN;
if (!token) {
  console.error("Set TS01_DEVICE_TOKEN");
  process.exit(1);
}
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const [cmd, id] = process.argv.slice(2);

if (!cmd) {
  const r = await fetch(`${base}/device/pending`, { headers });
  if (!r.ok) {
    console.error(`${base}/device/pending -> ${r.status} ${await r.text()}`);
    process.exit(1);
  }
  const { items } = await r.json();
  if (!items.length) console.log("Nothing waiting.");
  for (const it of items) {
    console.log(`\n[${it.kind}] ${it.title}   (${it.agent})`);
    if (it.detail) console.log(`  ${it.detail}`);
    if (it.amount) console.log(`  amount: ${it.amount}`);
    if (it.recipient) console.log(`  to: ${it.recipient}`);
    console.log(`  id: ${it.id}   expires ${it.expires_at}`);
  }
} else if (cmd === "approve" || cmd === "deny") {
  const r = await fetch(`${base}/device/decision`, {
    method: "POST",
    headers,
    body: JSON.stringify({ id, approve: cmd === "approve" }),
  });
  console.log(r.status, await r.text());
} else {
  console.error("usage: sim.js [approve|deny <id>]");
  process.exit(1);
}
