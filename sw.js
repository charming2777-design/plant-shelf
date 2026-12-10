// 식물 선반 오프라인 캐시: 페이지는 새 버전을 먼저 받고, 그림·글꼴은 저장해 둔 것을 먼저 써요.
const V = 'plant-shelf-v10';
const CORE = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'img/hero.webp'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== V).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then(res => { const copy = res.clone(); caches.open(V).then(c => c.put('index.html', copy)); return res; })
        .catch(() => caches.match('index.html'))
    );
    return;
  }

  const fonts = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  if (url.origin !== location.origin && !fonts) return;
  e.respondWith(
    caches.match(req).then(hit => {
      const net = fetch(req).then(res => {
        if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(V).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});

// ── 물 주는 날 알림: 서버(push/worker.js)가 내용 없는 푸시를 보내면, 오늘 문구를 받아 와서 보여 줘요.
const PUSH_API = 'https://plant-shelf-push.my-plant-shelf.workers.dev';
const pushId = async ep => {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ep)));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 32);
};
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let m = { title: '내 식물 선반', body: '오늘 물 줄 식물을 확인해 보세요.', count: 0 };
    try {
      const s = await self.registration.pushManager.getSubscription();
      if (s) { const r = await fetch(PUSH_API + '/msg?id=' + await pushId(s.endpoint)); if (r.ok) m = await r.json(); }
    } catch (err) { /* 문구를 못 받아도 기본 알림은 보여요 */ }
    if (m.count && self.navigator.setAppBadge) self.navigator.setAppBadge(m.count).catch(() => {});
    await self.registration.showNotification(m.title, {
      body: m.body, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png',
      tag: 'water', renotify: true, data: { url: './?app=1' },
    });
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(x => new URL(x.url).pathname.startsWith(new URL(self.registration.scope).pathname));
    return c ? c.focus() : self.clients.openWindow('./?app=1');
  }));
});
