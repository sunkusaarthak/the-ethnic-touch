import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const firebaseConfig = readFileSync(new URL('../src/data/config.jsx', import.meta.url), 'utf8');
const firebaseKey = /VITE_FIREBASE_API_KEY \|\| "([^"]+)"/.exec(firebaseConfig)[1];

const main = { id: 'main', name: 'Everyday Kurti', price: 900, sizes: ['M'], sizesStock: { M: 5 }, stock: 5, color: 'Pine' };
const address = {
    id: 1, fullName: 'Test Customer', phone: '9999999999', addressLine: '1 Test Road',
    city: 'Hyderabad', state: 'Telangana', zipCode: '500075', isDefault: true
};
const variants = ['main', 'rose', 'sand', 'ivory'].map((productId, i) => ({
    productId, name: ['Everyday Kurti', 'Rose Kurti', 'Sand Kurti', 'Ivory Kurti'][i],
    sku: 'TET-' + i, colour: ['pine', 'rose', 'sand', 'ivory'][i], size: 'M',
    pricePaise: 50000, available: 4, enabled: true
}));

async function checkoutFixture(page, { eligible = true, enabled = true, purchaseItem = false } = {}) {
    let draft = { id: '', version: 0, items: [] };
    let converted = false;
    const orders = [];
    const payments = [];
    await page.addInitScript(({ firebaseKey, main, purchaseItem }) => {
        const token = ['e30', btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000), sub: 'test-user' })), 'sig'].join('.');
        if (!localStorage.getItem('tet_cart_active')) {
            localStorage.setItem('tet_cart_active', JSON.stringify([{ ...main, size: 'M', quantity: 3 }]));
        }
        localStorage.setItem('firebase:authUser:' + firebaseKey + ':[DEFAULT]', JSON.stringify({
            uid: 'test-user', email: 'customer@example.com', emailVerified: true, isAnonymous: false,
            stsTokenManager: { refreshToken: 'test-refresh', accessToken: token, expirationTime: Date.now() + 3600000 },
            apiKey: firebaseKey, appName: '[DEFAULT]'
        }));
        if (purchaseItem) {
            window.Razorpay = class {
                constructor(options) {
                    window.tryAtHomeGateway = {
                        amount: options.amount, orderId: options.order_id, currency: options.currency
                    };
                    this.options = options;
                }
                open() {
                    this.options.handler({
                        razorpay_order_id: 'order_fixture', razorpay_payment_id: 'pay_fixture',
                        razorpay_signature: 'signed-fixture'
                    });
                }
            };
        }
    }, { firebaseKey, main, purchaseItem });
    await page.route('**/accounts:lookup?*', route => route.fulfill({ json: {
        users: [{ localId: 'test-user', email: 'customer@example.com', emailVerified: true, displayName: 'Test Customer' }]
    } }));
    await page.route('https://checkout.razorpay.com/**', route => route.fulfill({ body: '', contentType: 'text/javascript' }));
    await page.route('**/api/**', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const method = request.method();
        const headers = {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': 'authorization, content-type, x-user-id',
            'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS'
        };
        const respond = (json, status = 200) => route.fulfill({ json, status, headers });
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (path === '/api/products') return respond([main]);
        if (path === '/api/products/main') return respond(main);
        if (path === '/api/profile/addresses') return respond([address]);
        if (path === '/api/profile' || path === '/api/profile/me') return respond(address);
        if (path === '/api/cart') return respond([{ ...main, size: 'M', quantity: 3 }]);
        if (path === '/api/config/checkout') return respond({
            standard_delivery_enabled: true, hyderabad_instant_enabled: true, store_pickup_prepay_enabled: true
        });
        if (path === '/api/checkout/shipping-estimate') return respond({ serviceable: true, chargePaise: 0 });
        if (path === '/api/try-at-home/settings') return respond({ enabled, maxItems: 4 });
        if (path === '/api/try-at-home/catalog') return respond(variants);
        if (path === '/api/try-at-home/eligibility') return respond({ eligible });
        if (path === '/api/try-at-home/items' && purchaseItem) return respond([{
            ...variants[0], id: 321, orderId: 'main-fixture', path: '/product/main',
            status: converted ? 'CONVERTED_TO_PURCHASE' : 'DELIVERED_FOR_TRY_ON',
            expiresAt: new Date(Date.now() + 3600000).toISOString(), canBuy: !converted, creditPaise: 7900
        }]);
        if (path === '/api/try-at-home/purchase' && purchaseItem) {
            payments.push(request.postDataJSON());
            return respond({ receipt: 'receipt_fixture', razorpayOrderId: 'order_fixture', amountPaise: 42100, razorpayKey: 'rzp_test_fixture' });
        }
        if (path === '/api/try-at-home/verify' && purchaseItem) {
            payments.push(request.postDataJSON());
            converted = true;
            return respond({ status: 'paid' });
        }
        if (path === '/api/try-at-home/checkout') {
            if (method === 'PUT') {
                const body = request.postDataJSON();
                draft = { id: 'draft-1', version: draft.version + 1, terms: body.terms,
                    items: body.items.map(item => ({ ...item, pricePaise: 50000 })) };
            }
            return respond(draft);
        }
        if (path === '/api/orders' && method === 'POST') {
            orders.push(request.postDataJSON());
            return respond({ error: 'Stop after checking the submitted checkout payload.' }, 409);
        }
        return respond([]);
    });
    await page.goto(purchaseItem ? '/product/main?tryAtHome=321' : '/checkout');
    return { orders, payments };
}

test('Try at Home stays separate, limits one cart line to two, survives reload and submits a single ₹79 fee', async ({ page }) => {
    const { orders } = await checkoutFixture(page);
    const section = page.getByTestId('try-at-home-checkout');
    await section.getByRole('button', { name: 'Check my delivery address' }).click();
    await section.getByRole('button', { name: 'Rose Kurti, M · Add to Try at Home' }).click();
    await section.getByRole('button', { name: 'Sand Kurti, M · Add to Try at Home' }).click();
    await expect(section.getByText('2 of 2 selected · 0 remaining')).toBeVisible();
    await expect(section.getByRole('button', { name: 'Ivory Kurti, M · Add to Try at Home' })).toBeDisabled();
    await expect(page.getByText('Try at Home fee', { exact: true })).toBeVisible();

    await page.reload();
    await expect(section.getByText('Try at Home selections')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Secure Checkout & Prepay' })).toBeDisabled();
    await section.getByRole('button', { name: 'Check my delivery address' }).click();
    await section.getByRole('checkbox').click();
    await expect(section.getByRole('checkbox')).toBeChecked();
    await page.getByRole('button', { name: 'Secure Checkout & Prepay' }).click();
    await expect.poll(() => orders.length).toBe(1);
    expect(orders[0]).toMatchObject({ tryAtHomeDraftId: 'draft-1', expectedTotalPaise: 277900,
        items: [{ productId: 'main', size: 'M', quantity: 3 }] });
});

test('an address outside the radius can submit ordinary checkout without a Try at Home fee', async ({ page }) => {
    const { orders } = await checkoutFixture(page, { eligible: false });
    const section = page.getByTestId('try-at-home-checkout');
    await section.getByRole('button', { name: 'Check my delivery address' }).click();
    await expect(section.getByRole('alert')).toHaveText('Try at Home is available within 15 km of Kajaguda Lake.');
    await expect(page.getByText('Try at Home fee', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Secure Checkout & Prepay' }).click();
    await expect.poll(() => orders.length).toBe(1);
    expect(orders[0].expectedTotalPaise).toBe(270000);
    expect(orders[0].tryAtHomeDraftId).toBeUndefined();
});

test('buying the tried variant opens dedicated payment and displays the verified result', async ({ page }) => {
    const { payments } = await checkoutFixture(page, { purchaseItem: true });
    const purchase = page.getByRole('region', { name: 'Try at Home purchase' });
    await expect(purchase).toContainText('Everyday Kurti · pine · M');
    await purchase.getByRole('button', { name: /Buy This Item/ }).click();
    await expect(purchase.getByRole('status')).toHaveText('Payment confirmed. Your purchase is in your orders.');
    expect(await page.evaluate(() => window.tryAtHomeGateway)).toEqual({
        amount: 42100, orderId: 'order_fixture', currency: 'INR'
    });
    expect(payments).toEqual([
        { itemId: 321 },
        { receipt: 'receipt_fixture', razorpayOrderId: 'order_fixture', razorpayPaymentId: 'pay_fixture', razorpaySignature: 'signed-fixture' }
    ]);
    await expect(purchase.getByRole('button', { name: /Buy This Item/ })).toHaveCount(0);
});
