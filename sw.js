// Spazio Staff: lets the phone install the app. Always loads the latest version from the internet.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});

// phone notifications
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) {}
  e.waitUntil((async () => {
    // if the app is open on screen, ask it to play the Spazio chime
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    open.forEach((c) => { if (c.visibilityState === "visible") c.postMessage({ chime: true }); });
    await self.registration.showNotification(d.title || "Spazio Staff", {
      body: d.body || "", icon: "assets/icon-192.png", badge: "assets/favicon.png", data: { url: d.url || "./" },
    });
  })());
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if ("focus" in c) return c.focus();
    return self.clients.openWindow((e.notification.data && e.notification.data.url) || "./");
  }));
});
