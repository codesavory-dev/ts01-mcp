// Approval queue for one TS-01 deck.
//
// An agent (Claude Code, any MCP client) files a request. The request is
// immutable: if the price, recipient or scope changes, the agent files a new
// one. Only the deck (a fingerprint press on the red edge) can approve or
// deny. Agents can read the decision and cancel their own request; they can
// never decide it.

import { randomUUID } from "node:crypto";

export const STATUS = Object.freeze({
  PENDING: "pending",
  APPROVED: "approved",
  DENIED: "denied",
  EXPIRED: "expired",
  CANCELLED: "cancelled",
});

const KINDS = ["email", "message", "purchase", "booking", "code", "other"];
const MAX_TTL_S = 24 * 60 * 60;

export class ApprovalQueue {
  constructor({ now = () => Date.now(), defaultTtlS = 15 * 60 } = {}) {
    this.now = now;
    this.defaultTtlS = defaultTtlS;
    this.items = new Map();
  }

  static get kinds() {
    return KINDS;
  }

  request({ title, detail = "", kind = "other", agent = "agent", amount = null, recipient = null, ttlS }) {
    if (!title || !String(title).trim()) throw new Error("title is required");
    if (!KINDS.includes(kind)) throw new Error(`kind must be one of ${KINDS.join(", ")}`);
    const ttl = Math.min(Math.max(Number(ttlS ?? this.defaultTtlS), 10), MAX_TTL_S);
    const t = this.now();
    const item = {
      id: randomUUID(),
      title: String(title).slice(0, 80),
      detail: String(detail).slice(0, 600),
      kind,
      agent: String(agent).slice(0, 40),
      amount,
      recipient,
      status: STATUS.PENDING,
      created_at: new Date(t).toISOString(),
      expires_at: new Date(t + ttl * 1000).toISOString(),
      decided_at: null,
      decided_by: null,
    };
    this.items.set(item.id, item);
    return { ...item };
  }

  #sweep() {
    const t = this.now();
    for (const it of this.items.values()) {
      if (it.status === STATUS.PENDING && Date.parse(it.expires_at) <= t) {
        it.status = STATUS.EXPIRED;
        it.decided_at = new Date(t).toISOString();
      }
    }
  }

  get(id) {
    this.#sweep();
    const it = this.items.get(id);
    return it ? { ...it } : null;
  }

  // Resolves as soon as the request is no longer pending, or after waitS seconds.
  async waitFor(id, waitS = 0) {
    const until = Date.now() + waitS * 1000;
    let it = this.get(id);
    while (it?.status === STATUS.PENDING && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 250));
      it = this.get(id);
    }
    return it;
  }

  pending() {
    this.#sweep();
    return [...this.items.values()]
      .filter((it) => it.status === STATUS.PENDING)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((it) => ({ ...it }));
  }

  cancel(id) {
    this.#sweep();
    const it = this.items.get(id);
    if (!it) return null;
    if (it.status === STATUS.PENDING) {
      it.status = STATUS.CANCELLED;
      it.decided_at = new Date(this.now()).toISOString();
      it.decided_by = "agent";
    }
    return { ...it };
  }

  // Called only from the device side (deck press), never from an MCP tool.
  decide(id, approve, by = "deck_fingerprint") {
    this.#sweep();
    const it = this.items.get(id);
    if (!it) return null;
    if (it.status !== STATUS.PENDING) return { ...it };
    it.status = approve ? STATUS.APPROVED : STATUS.DENIED;
    it.decided_at = new Date(this.now()).toISOString();
    it.decided_by = by;
    return { ...it };
  }
}
