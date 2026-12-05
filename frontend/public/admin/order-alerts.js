(() => {
    const menuButton = document.getElementById('adminOrderAlertsMenu');
    const dialog = document.getElementById('adminOrderAlertsDialog');
    const toggle = document.getElementById('adminOrderAlertsButton');
    const status = document.getElementById('adminOrderAlertsStatus');
    let disableDevice = async () => {};
    let updating;

    window.disableAdminOrderAlertsOnLogout = async () => {
        toggle.disabled = true;
        await updating;
        return disableDevice();
    };

    window.configureAdminOrderAlerts = async (user, apiBaseURL) => {
        const controller = new AbortController();
        window.stopAdminOrderAlerts?.();
        window.stopAdminOrderAlerts = () => controller.abort();
        disableDevice = async () => {};
        dialog.close();
        toggle.onclick = null;
        menuButton.hidden = !user;
        if (!user) return;

        const key = `admin-order-push:${user.uid}`;
        const endpoint = `${apiBaseURL}/api/admin/order-push`;
        let registration;
        let publicKey;
        async function request(method, body) {
            const response = await fetch(endpoint, {
                method, signal: controller.signal,
                headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' },
                body: body && JSON.stringify(body)
            });
            if (!response.ok) throw new Error('Could not update order notifications');
            return response;
        }

        menuButton.onclick = () => {
            document.body.classList.remove('sidebar-open');
            if (!dialog.open) dialog.showModal();
        };
        toggle.disabled = true;
        status.textContent = 'Checking notification support…';

        if (!window.isSecureContext || !('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) {
            status.textContent = 'On iPhone or iPad, add Admin to your Home Screen and open it from there. On other devices, use a browser that supports Web Push.';
            return;
        }

        disableDevice = async () => {
            registration ??= await navigator.serviceWorker.getRegistration('/admin/');
            const subscription = await registration?.pushManager.getSubscription();
            if (subscription) {
                try {
                    await request('DELETE', { endpoint: subscription.endpoint });
                } catch (error) {
                    if (!await subscription.unsubscribe()) throw error;
                }
                await subscription.unsubscribe().catch(() => {});
            }
            localStorage.setItem(key, 'off');
        };

        try {
            const config = await (await request('GET')).json();
            if (controller.signal.aborted) return;
            publicKey = config.publicKey;
            if (!publicKey) {
                status.textContent = 'Order notifications are waiting for server setup.';
                return;
            }
            registration = await navigator.serviceWorker.register('/admin/order-alerts-worker.js');
            registration = await navigator.serviceWorker.ready;
            if (controller.signal.aborted) return;
        } catch {
            if (!controller.signal.aborted) status.textContent = 'Could not prepare order notifications. Reopen Admin to try again.';
            return;
        }

        let enrolled = false;
        try {
            enrolled = Notification.permission === 'granted' &&
                localStorage.getItem(key) === 'on' && Boolean(await registration.pushManager.getSubscription());
        } catch {
            status.textContent = 'Could not read this device’s notification settings.';
            return;
        }
        if (controller.signal.aborted) return;

        function render() {
            toggle.textContent = enrolled ? 'Turn off alerts' : 'Enable alerts';
            toggle.disabled = Notification.permission === 'denied';
            status.textContent = enrolled ? 'This device can receive alerts when Admin is closed.' :
                Notification.permission === 'denied' ? 'Allow notifications in your device or browser settings, then reopen Admin.' :
                    'Get an alert on this device when a new order is confirmed.';
        }

        toggle.onclick = () => updating = (async () => {
            toggle.disabled = true;
            try {
                if (enrolled) {
                    await disableDevice();
                    enrolled = false;
                } else {
                    const permission = await Notification.requestPermission();
                    if (controller.signal.aborted) return;
                    if (permission === 'granted') {
                        const subscription = await registration.pushManager.subscribe({
                            userVisibleOnly: true, applicationServerKey: publicKey
                        });
                        await request('PUT', subscription);
                        localStorage.setItem(key, 'on');
                        enrolled = true;
                    }
                }
                if (!controller.signal.aborted) render();
            } catch {
                if (!controller.signal.aborted) {
                    render();
                    status.textContent = 'Could not update alerts. Please try again.';
                }
            }
        })();

        render();
        if (!localStorage.getItem(key) && Notification.permission !== 'denied') {
            localStorage.setItem(key, 'off');
            if (!dialog.open) dialog.showModal();
        }
    };
})();
