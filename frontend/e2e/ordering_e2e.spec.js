import { test, expect } from '@playwright/test';

const shopper = {
  uid: 'local-test-shopper',
  email: 'shopper@example.invalid',
  emailVerified: true,
  displayName: 'Test Shopper',
  getIdToken: async () => 'local-test-token',
};

test('store pickup sends an authenticated order and shows its confirmation', async ({ page, baseURL }) => {
  const product = { id: 'test-kurti', name: 'Test Kurti', price: 499, size: 'M', quantity: 1, sizes: ['M'], stock: 2, imageUrl: '/images/kurthi_peach.png' };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === new URL(baseURL).origin ? route.continue() : route.abort();
  });
  await page.route('**/@firebase_auth.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: `
      const user = { ...${JSON.stringify(shopper)}, getIdToken: async () => 'local-test-token' };
      export const getAuth = () => ({ currentUser: user });
      export const onAuthStateChanged = (_, listener) => { queueMicrotask(() => listener(user)); return () => {}; };
      export const setPersistence = async () => {};
      export const browserLocalPersistence = {};
      export const signOut = async () => {};
      export const RecaptchaVerifier = class {};
      export const GoogleAuthProvider = class {};
      export const signInWithPhoneNumber = async () => {};
      export const signInWithPopup = async () => {};
      export const signInWithRedirect = async () => {};
      export const getRedirectResult = async () => null;
      export const linkWithPhoneNumber = async () => {};
      export const linkWithPopup = async () => {};
    `,
  }));
  await page.addInitScript(item => localStorage.setItem('tet_cart_active', JSON.stringify([item])), product);
  let firstAttempt;
  let accepted = false;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/orders' && request.method() === 'POST') {
      expect(request.headers().authorization).toBe('Bearer local-test-token');
      expect(request.postDataJSON()).toMatchObject({
        checkoutType: 'pickup', paymentMethod: 'offline_qr', expectedTotalPaise: 49900,
        attemptId: expect.stringMatching(/^[\da-f-]{36}$/i),
        items: [{ productId: product.id, size: 'M', quantity: 1 }],
      });
      const attempt = request.postDataJSON().attemptId;
      if (!firstAttempt) {
        firstAttempt = attempt;
        return route.fulfill({ status: 503, json: { error: 'Please retry checkout' } });
      }
      if (accepted) {
        expect(attempt).not.toBe(firstAttempt);
        return route.fulfill({ json: { orderId: "ORD_SECOND", paymentMethod: "offline_qr", amount: 499 } });
      }
      expect(attempt).toBe(firstAttempt);
      accepted = true;
      return route.fulfill({ json: { orderId: 'ORD_LOCAL_TEST', paymentMethod: 'offline_qr', amount: 499 } });
    }
    if (path === '/api/config/checkout') {
      return route.fulfill({ json: { store_pickup_prepay_enabled: true, store_pickup_pay_in_store_enabled: true } });
    }
    if (path === '/api/products') return route.fulfill({ json: [product] });
    if (path.startsWith('/api/profile') && !path.endsWith('addresses')) {
      return route.fulfill({ json: { fullName: 'Test Shopper', phone: '9999999999' } });
    }
    if (path.startsWith('/api/config/')) return route.fulfill({ json: {} });
    return route.fulfill({ json: [] });
  });

  await page.goto('/checkout');
  const submit = async () => {
    await page.getByText('Pay In-Store', { exact: true }).click();
    const order = page.waitForResponse(res => new URL(res.url()).pathname === '/api/orders' && res.request().method() === 'POST');
    await page.getByRole('button', { name: 'Book Store Pickup Pass' }).click();
    return order;
  };
  expect((await submit()).status()).toBe(503);
  await page.reload();
  expect((await submit()).ok()).toBeTruthy();
  await expect(page).toHaveURL(/\/checkout-success\?orderId=ORD_LOCAL_TEST/);
  await expect(page.getByText('ORD_LOCAL_TEST', { exact: false }).first()).toBeVisible();
  await page.goto('/checkout');
  expect((await submit()).ok()).toBeTruthy();
  await expect(page).toHaveURL(/orderId=ORD_SECOND/);
});
