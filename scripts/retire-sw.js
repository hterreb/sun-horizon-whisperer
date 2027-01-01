// Old host sun-chaser.vercel.app (ROADMAP item 16). Vercel serves this file as /sw.js
// (vercel.json buildCommand) and redirects every other path to sun.chaser.page. A browser
// that still has the app's service worker gets this one as its update: it removes the caches
// and itself, then reloads the open tabs, which follow the redirect.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then((tabs) => tabs.forEach((tab) => tab.navigate(tab.url))),
  );
});
