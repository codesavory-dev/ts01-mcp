export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const json = (code, body, headers = {}) =>
  new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

// nonce: the page has a script. form: it posts a form that ends on another site,
// which form-action would block in Chrome, so that directive is left out.
export function page(html, { status = 200, nonce = "", form = false, headers = new Headers() } = {}) {
  const csp = ["default-src 'none'", "style-src 'unsafe-inline'", "img-src 'self'", "font-src 'self'", "connect-src 'self'", "manifest-src 'self'", "worker-src 'self'", "base-uri 'none'", "frame-ancestors 'none'"];
  if (!form) csp.push("form-action 'none'");
  if (nonce) csp.push(`script-src 'nonce-${nonce}'`);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("referrer-policy", form ? "same-origin" : "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  headers.set("strict-transport-security", "max-age=31536000");
  headers.set("content-security-policy", csp.join("; "));
  if (nonce || form || status !== 200) headers.set("x-robots-tag", "noindex, nofollow");
  return new Response(html, { status, headers });
}

const MAX_BODY = 16384;

export async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Error("body is too large");
  return JSON.parse(text);
}
