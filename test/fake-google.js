// Stands in for Google's sign-in while testing on this computer.
// The code it hands out carries who signed in; no state is kept.
import { createServer } from "node:http";
import { createHash } from "node:crypto";

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
export const codeFor = (authUrl, sub) => {
  const q = new URL(authUrl).searchParams;
  return b64({ sub, nonce: q.get("nonce"), challenge: q.get("code_challenge"), aud: q.get("client_id") });
};

createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:8796");
  if (url.pathname === "/token") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const form = new URLSearchParams(body);
    const c = JSON.parse(Buffer.from(form.get("code"), "base64url"));
    const ok = createHash("sha256").update(form.get("code_verifier")).digest("base64url") === c.challenge && form.get("client_secret") === "test-secret";
    const claims = { iss: "https://accounts.google.com", aud: c.aud, sub: c.sub, nonce: c.nonce, exp: Date.now() / 1000 + 300 };
    res.writeHead(ok ? 200 : 400, { "content-type": "application/json" }).end(JSON.stringify(ok ? { id_token: `x.${b64(claims)}.x` } : { error: "invalid_grant" }));
  } else {
    const back = (sub) => `${url.searchParams.get("redirect_uri")}?${new URLSearchParams({ state: url.searchParams.get("state"), code: codeFor(url, sub) })}`;
    res.writeHead(200, { "content-type": "text/html" }).end(["Ana", "Ben"].map((n) => `<p><a href="${back(n).replaceAll("&", "&amp;")}">Fake Google: continue as ${n}</a></p>`).join(""));
  }
}).listen(8796, "127.0.0.1").on("error", () => {}).unref();
