// TEAMNOTE 서비스 워커: 앱을 닫아도 오는 푸시 알림 표시와 알림 누르면 해당 화면 열기
// (오프라인 캐시는 하지 않음: 항상 최신 화면을 불러옴)
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'TEAMNOTE', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const ios = /iPhone|iPad|iPod/.test(self.navigator.userAgent);
    // 앱을 지금 보고 있으면 앱 안 알림으로 충분 (아이폰은 규칙상 항상 표시해야 함)
    const active = wins.find((c) => c.focused && c.visibilityState === 'visible');
    if (active && !ios) { active.postMessage({ type: 'push', data: d }); return; }
    await self.registration.showNotification(d.title || 'TEAMNOTE', {
      body: d.body || '',
      tag: d.tag || undefined,
      renotify: !!d.tag,
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      data: { url: d.url || './' },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find((c) => c.url.startsWith(self.registration.scope));
    if (w) { await w.focus(); w.postMessage({ type: 'open', url }); return; }
    await self.clients.openWindow(url);
  })());
});
