self.addEventListener('push', event => {
    const orderId = event.data?.json()?.orderId;
    event.waitUntil(self.registration.showNotification('The Ethnic Touch', {
        body: 'New confirmed order. Tap to open Admin.',
        icon: '/favicon-192x192.png',
        tag: orderId ? 'confirmed-order-' + orderId : undefined,
        data: { path: orderId ? '/admin/#order=' + encodeURIComponent(orderId) : '/admin/#orders' }
    }));
});

self.addEventListener('notificationclick', event => {
    event.notification.close();
    event.waitUntil(self.clients.openWindow(event.notification.data?.path || '/admin/#orders'));
});
