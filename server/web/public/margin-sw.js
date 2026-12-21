const cacheName = 'margin-offline-v1';
const offlinePage = '/margin-offline.html';

self.addEventListener('install', event => {
	event.waitUntil(caches.open(cacheName).then(cache => cache.add(offlinePage)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
	event.waitUntil((async () => {
		const keys = await caches.keys();
		await Promise.all(keys.filter(key => key.startsWith('margin-offline-') && key !== cacheName).map(key => caches.delete(key)));
		await self.clients.claim();
	})());
});

self.addEventListener('fetch', event => {
	const { request } = event;
	const url = new URL(request.url);
	if (request.mode !== 'navigate' || url.origin !== self.location.origin || /^\/(rpc|media|api)(\/|$)/.test(url.pathname)) return;

	event.respondWith(fetch(request).catch(async () => (await caches.match(offlinePage, { cacheName })) || Response.error()));
});
