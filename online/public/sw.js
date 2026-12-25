// Shows an alert when an action waits. The push itself is empty: the words are
// written here, and the action's text stays on the inbox page.
const waiting = async () => {
  try {
    const r = await fetch("/api/inbox", { headers: { "x-ts01": "1" }, signal: AbortSignal.timeout(4000) });
    return r.ok ? (await r.json()).requests.length : null;
  } catch {
    return null;
  }
};

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) =>
  e.waitUntil(
    (async () => {
      const n = await waiting(); // null: signed out or offline, so assume something waits
      const body = n === 0 ? "Alerts work. Nothing is waiting right now." : n > 1 ? `${n} actions wait for your answer.` : "An action waits for your answer.";
      await self.registration.showNotification("TS-01", { body, tag: "ts01", renotify: true, icon: "/img/icon-192.png" });
    })(),
  ),
);

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    (async () => {
      const open = (await self.clients.matchAll({ type: "window" })).find((c) => new URL(c.url).pathname === "/inbox");
      return open ? open.focus() : self.clients.openWindow("/inbox");
    })(),
  );
});
