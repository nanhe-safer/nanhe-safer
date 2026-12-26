importScripts("https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/9.23.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyAnBk8DbP6YZy2PmV08KLjYmNu3tiKCj_s",
  authDomain: "nanhe--safer.firebaseapp.com",
  databaseURL: "https://nanhe--safer-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "nanhe--safer",
  storageBucket: "nanhe--safer.firebasestorage.app",
  messagingSenderId: "164563445162",
  appId: "1:164563445162:web:caa990bc16b48d372f77d3"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const data = Object.assign({}, payload.notification || {}, payload.data || {});
  const title = data.title || "Nanhe Safar";
  const options = {
    body: data.body || "Aapke school bus update ke liye notification aaya hai.",
    icon: "./icon-192.png",
    badge: "./icon-192.png",
    tag: data.tag || ("nanhe-safar-" + Date.now()),
    renotify: true,
    requireInteraction: true,
    data: { url: data.url || "./" }
  };
  return self.registration.showNotification(title, options);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = event.notification.data && event.notification.data.url
    ? new URL(event.notification.data.url, self.location.origin).href
    : self.location.origin + self.registration.scope;

  event.waitUntil((async () => {
    const clientsList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clientsList) {
      if ("focus" in client) {
        await client.focus();
        if ("navigate" in client) await client.navigate(targetUrl);
        return;
      }
    }
    await self.clients.openWindow(targetUrl);
  })());
});
