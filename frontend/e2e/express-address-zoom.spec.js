import { expect, test } from '@playwright/test';

function setupExpressApi(page, baseURL, { hasSavedAddress = false, initialOrders = [] } = {}) {
    let orders = [...initialOrders];
    const createPayloads = [];
    const patchPayloads = [];

    const product = {
        id: 'p-kurti-1',
        name: 'Jaipuri Floral Straight Kurti',
        description: 'Pure cotton straight kurti.',
        price: 899,
        originalPrice: 1299,
        stock: 5,
        sizes: ['M', 'L'],
        sizesStock: { M: 3, L: 2 },
        imageUrl: '/images/kurthi_peach.png',
        category: 'Straight Cut',
        galleryImages: ['/images/kurthi_peach.png', '/images/kurthi_peach.png'],
    };

    const savedAddresses = hasSavedAddress
        ? [{ id: 1, fullName: 'Meera Nair', phone: '9876543210', addressLine: '12 Road', city: 'Hyderabad', state: 'Telangana', zipCode: '500032', isDefault: true }]
        : [];

    return (async () => {
        await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
        await page.route('**/@firebase_auth.js*', route => route.fulfill({
            contentType: 'application/javascript',
            body: `
                const user = { uid: 'exp-user-1', emailVerified: true, email: 'patron@example.invalid', displayName: 'Meera Nair', getIdToken: async () => 'fixture' };
                export const getAuth = () => ({ currentUser: user, onAuthStateChanged: listener => { queueMicrotask(() => listener(user)); return () => {}; } });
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
        await page.route('**/api/**', route => {
            const req = route.request();
            const url = new URL(req.url());
            const path = url.pathname;

            if (path === '/api/products') return route.fulfill({ json: [product] });
            if (path === '/api/products/p-kurti-1') return route.fulfill({ json: product });
            if (path === '/api/products/p-kurti-1/reviews') return route.fulfill({ json: [] });
            if (path === '/api/cart') {
                return route.fulfill({ json: [{ id: 'p-kurti-1', name: product.name, price: 899, quantity: 1, size: 'M', imageUrl: product.imageUrl }] });
            }
            if (path === '/api/coupons/offers' || path === '/api/coupons/user') {
                return route.fulfill({
                    json: [
                        { id: 'cp_welcome10', code: 'WELCOME10', type: 'percentage', value: 10, minOrder: 500 },
                        { id: 'cp_festive50', code: 'FESTIVE50', type: 'fixed', value: 50, minOrder: 999 },
                        { id: 'cp_third99', code: 'HIDDEN999', type: 'fixed', value: 99, minOrder: 1499 },
                    ],
                });
            }
            if (path === '/api/profile/addresses') return route.fulfill({ json: savedAddresses });
            if (path === '/api/profile/me') {
                return route.fulfill({ json: { userId: 'exp-user-1', fullName: 'Meera Nair', phone: '9876543210', email: 'patron@example.invalid' } });
            }
            if (path === '/api/profile/orders') return route.fulfill({ json: orders });
            if (path === '/api/profile/coupons') {
                return route.fulfill({
                    json: [
                        { id: 'cp_welcome10', code: 'WELCOME10', type: 'percentage', value: 10, minOrder: 500, isActive: true },
                        { id: 'cp_festive50', code: 'FESTIVE50', type: 'fixed', value: 50, minOrder: 999, isActive: true },
                        { id: 'cp_third99', code: 'HIDDEN999', type: 'fixed', value: 99, minOrder: 1499, isActive: true },
                    ],
                });
            }
            if (path === '/api/wishlist') return route.fulfill({ json: [] });
            if (path === '/api/profile/review-backlog') return route.fulfill({ json: { pendingCount: 0, items: [] } });
            if (path === '/api/config/checkout') {
                return route.fulfill({ json: { standard_delivery_enabled: true, hyderabad_instant_enabled: true, store_pickup_prepay_enabled: true, store_pickup_pay_in_store_enabled: true, free_shipping_threshold: 1449 } });
            }
            if (path === '/api/checkout/shipping-estimate') {
                const pin = url.searchParams.get('pincode');
                if (pin === '500081') {
                    return route.fulfill({ json: { serviceable: true, charge: 59, chargePaise: 5900, city: 'Hyderabad', state: 'Telangana' } });
                }
                return route.fulfill({ json: { serviceable: true, charge: 79, chargePaise: 7900, city: 'Mumbai', state: 'Maharashtra' } });
            }
            if (path === '/api/checkout/shipping-timeline') {
                return route.fulfill({ json: { message: 'Order within 2 hrs for shipping today' } });
            }
            if (path === '/api/orders/verify') return route.fulfill({ json: { status: 'paid' } });
            if (path === '/api/orders' && req.method() === 'POST') {
                const body = req.postDataJSON();
                createPayloads.push(body);
                const created = {
                    id: 'ORD_EXP_1',
                    status: 'paid',
                    checkoutType: body.checkoutType,
                    shippingName: body.shippingName,
                    shippingPhone: body.shippingPhone,
                    shippingAddress: body.shippingAddress || '',
                    shippingCity: body.shippingCity || 'Hyderabad',
                    shippingState: body.shippingState || 'Telangana',
                    shippingZipCode: body.shippingZipCode,
                    totalAmount: 958,
                    createdAt: new Date().toISOString(),
                    items: [{ productId: 'p-kurti-1', productName: product.name, imageUrl: product.imageUrl, size: 'M', quantity: 1, priceAtQty: 899 }],
                };
                orders = [created];
                return route.fulfill({ json: { orderId: created.id, amount: 958, status: 'pending', paymentMethod: 'online', checkoutUrl: 'razorpay', razorpayKey: 'fixture', razorpayOrderId: 'order_fixture' } });
            }
            if (path === '/api/orders' && req.method() === 'GET') {
                const oid = url.searchParams.get('orderId');
                const found = orders.find(o => o.id === oid);
                return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: { error: 'Not found' } });
            }
            if (path.endsWith('/after-sales') && req.method() === 'GET') {
                return route.fulfill({ json: { policyVersion: 'after-sales-v1', cancellationEligibility: 'eligible', availableActions: [], returnContact: 'awaiting_fulfillment' } });
            }
            if (path === '/api/orders/ORD_EXP_1/address' && req.method() === 'PATCH') {
                const body = req.postDataJSON();
                patchPayloads.push(body);
                const combined = body.landmark ? `${body.shippingAddress}, Landmark: ${body.landmark}` : body.shippingAddress;
                orders = orders.map(o => o.id === 'ORD_EXP_1' ? { ...o, shippingAddress: combined, shippingCity: body.shippingCity, shippingState: body.shippingState } : o);
                return route.fulfill({ json: orders.find(o => o.id === 'ORD_EXP_1') });
            }
            return route.fulfill({ json: path.startsWith('/api/config') ? {} : [] });
        });
        return { createPayloads, patchPayloads };
    })();
}

test('express pincode-first checkout quotes delivery without street and collects address post-payment', async ({ page, baseURL }) => {
    const state = await setupExpressApi(page, baseURL);
    await page.addInitScript(() => {
        window.Razorpay = class {
            constructor(options) { this.options = options; }
            on() {}
            open() {
                this.options.handler({ razorpay_order_id: 'order_fixture', razorpay_payment_id: 'pay_fixture', razorpay_signature: 'fixture' });
            }
        };
    });
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.goto('/cart');
    await expect(page.getByRole('heading', { name: /Your Cart/ })).toBeVisible();
    await page.getByRole('link', { name: /Proceed to Checkout/i }).or(page.getByRole('button', { name: /Proceed to Checkout/i })).first().click();
    await expect(page.getByRole('heading', { name: 'Express Delivery Details *' })).toBeVisible();
    await expect(page.getByLabel('Full Name *')).toHaveValue('Meera Nair');
    await expect(page.getByLabel('Phone Number *')).toHaveValue('9876543210');

    await page.getByLabel('6-Digit Delivery Pincode *').fill('500081');
    await expect(page.getByText('Delivers to Hyderabad, Telangana · Shipping ₹59')).toBeVisible();

    await page.getByRole('button', { name: 'Secure Checkout & Prepay' }).click();
    await expect.poll(() => state.createPayloads.length).toBe(1);
    expect(state.createPayloads[0].shippingAddress).toBe('');
    expect(state.createPayloads[0].shippingZipCode).toBe('500081');

    await expect(page).toHaveURL(/\/checkout-success\?orderId=ORD_EXP_1$/);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Payment Confirmed — Add Your Delivery Address' })).toBeVisible();
    await expect(page.getByText('Verified Pincode: 500081')).toBeVisible();
    await page.getByLabel('Flat / House No., Building & Street *').fill('Flat 4B, Lotus Towers');
    await page.getByLabel('Landmark / Area').fill('Near Jubilee Checkpost');
    await page.getByRole('button', { name: 'Save & Confirm Delivery Address' }).click();

    await expect(page.getByText(/Delivery address saved! Your order is queued for dispatch/)).toBeVisible();
    expect(state.patchPayloads[0]).toMatchObject({
        shippingAddress: 'Flat 4B, Lotus Towers',
        landmark: 'Near Jubilee Checkpost',
        shippingCity: 'Hyderabad',
        shippingState: 'Telangana',
        saveToProfile: true,
    });
});

test('returning to a submitted checkout with an empty cart recovers that order', async ({ page, baseURL }) => {
    const state = await setupExpressApi(page, baseURL);
    await page.addInitScript(() => {
        window.Razorpay = class {
            on() {}
            open() {
                localStorage.removeItem('tet_cart_active');
                localStorage.removeItem('tet_guest_cart');
                window.location.reload();
            }
        };
    });
    await page.goto('/cart');
    await page.getByRole('button', { name: /Proceed to Checkout/i }).or(page.getByRole('link', { name: /Proceed to Checkout/i })).first().click();
    await page.getByLabel('6-Digit Delivery Pincode *').fill('500081');
    await expect(page.getByText('Delivers to Hyderabad, Telangana · Shipping ₹59')).toBeVisible();
    await page.route('**/api/cart', route => route.fulfill({ json: [] }));
    await page.getByRole('button', { name: 'Secure Checkout & Prepay' }).click();
    await expect(page).toHaveURL(/\/checkout-success\?orderId=ORD_EXP_1$/);
    await expect(page.getByRole('heading', { name: 'Payment Confirmed — Add Your Delivery Address' })).toBeVisible();
    expect(state.createPayloads).toHaveLength(1);
});

test('orders list and order details show thumbnails, product links, missing address prompt, and coupons', async ({ page, baseURL }) => {
    const pendingAddressOrder = {
        id: 'ORD_EXP_1',
        status: 'paid',
        checkoutType: 'delivery',
        shippingName: 'Meera Nair',
        shippingPhone: '9876543210',
        shippingAddress: '',
        shippingCity: 'Hyderabad',
        shippingState: 'Telangana',
        shippingZipCode: '500032',
        totalAmount: 849,
        discountAmt: 50,
        couponCode: 'FESTIVE50',
        earnedCoupon: 'GIFT100',
        createdAt: new Date().toISOString(),
        items: [{ productId: 'p-kurti-1', productName: 'Jaipuri Floral Straight Kurti', imageUrl: '/images/kurthi_peach.png', size: 'M', quantity: 1, priceAtQty: 899 }],
    };
    await setupExpressApi(page, baseURL, { initialOrders: [pendingAddressOrder] });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/profile?tab=orders');
    await expect(page.getByText('Address Needed to Ship')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Jaipuri Floral Straight Kurti', exact: true })).toHaveAttribute('href', /\/product\/p-kurti-1/);
    await expect(page.getByRole('button', { name: 'Complete Delivery Address' })).toBeVisible();

    await page.goto('/profile/orders/ORD_EXP_1');
    await expect(page.getByText('Action Required: Add your street address to ship')).toBeVisible();
    await expect(page.getByRole('link', { name: 'View / Buy Again' })).toHaveAttribute('href', /\/product\/p-kurti-1/);
    await expect(page.getByText('GIFT100')).toBeVisible();
    const nextOffers = page.getByRole('region', { name: 'Available for your next order' });
    await expect(nextOffers.getByText('WELC••••')).toBeVisible();
    await expect(nextOffers.getByText('FEST••••')).toBeVisible();
    await expect(nextOffers.getByText('HIDD••••')).toHaveCount(0);
    await expect(nextOffers.getByRole('link', { name: 'See all' })).toHaveAttribute('href', /\/profile\?tab=coupons/);

    await page.getByLabel('Flat / House No., Building & Street *').fill('Plot 18, Banjara Hills');
    await page.getByRole('button', { name: 'Save & Confirm Delivery Address' }).click();
    await expect(page.getByText('Action Required: Add your street address to ship')).toHaveCount(0);
    await expect(page.getByText('Plot 18, Banjara Hills')).toBeVisible();
});

test('shows shimmer placeholder skeletons while loading CheckoutSuccess and OrderDetails', async ({ page, baseURL }) => {
    const order = {
        id: 'ORD_SKEL_1',
        status: 'paid',
        checkoutType: 'delivery',
        shippingName: 'Meera Nair',
        shippingPhone: '9876543210',
        shippingAddress: '12 Road, Hyderabad',
        shippingCity: 'Hyderabad',
        shippingState: 'Telangana',
        shippingZipCode: '500032',
        totalAmount: 899,
        createdAt: new Date().toISOString(),
        items: [{ productId: 'p-kurti-1', productName: 'Jaipuri Floral Straight Kurti', imageUrl: '/images/kurthi_peach.png', size: 'M', quantity: 1, priceAtQty: 899 }],
    };
    await setupExpressApi(page, baseURL, { initialOrders: [order] });

    let releaseOrder;
    await page.route('**/api/orders*', async route => {
        const req = route.request();
        const url = new URL(req.url());
        if (req.method() === 'GET' && url.searchParams.get('orderId') === 'ORD_SKEL_1') {
            await new Promise(resolve => { releaseOrder = resolve; });
            return route.fulfill({ json: order });
        }
        return route.fallback();
    });

    await page.goto('/checkout-success?orderId=ORD_SKEL_1');
    const confirmSkeleton = page.getByRole('status', { name: 'Loading order details' });
    await expect(confirmSkeleton).toBeVisible();
    await expect(confirmSkeleton.locator('.skeleton-box').first()).toBeVisible();
    releaseOrder();
    await expect(page.getByText('#ORD_SKEL_1')).toBeVisible();

    releaseOrder = null;
    await page.goto('/profile/orders/ORD_SKEL_1');
    const detailSkeleton = page.getByRole('status', { name: 'Loading order details' });
    await expect(detailSkeleton).toBeVisible();
    await expect(detailSkeleton.locator('.skeleton-box').first()).toBeVisible();
    releaseOrder();
    await expect(page.getByRole('heading', { name: 'Items ordered' })).toBeVisible();
});

test('after-sales eligibility shows Friday IST deadline, booking review, unverified delivery contact, and unpaid cancellation modal', async ({ page, baseURL }) => {
    let order = {
        id: 'ORD_AFTER_1',
        status: 'delivered',
        checkoutType: 'delivery',
        shippingName: 'Meera Nair',
        shippingPhone: '9876543210',
        shippingAddress: '12 Road, Hyderabad',
        shippingCity: 'Hyderabad',
        shippingState: 'Telangana',
        shippingZipCode: '500032',
        totalAmount: 899,
        deliveredAt: '2026-12-27T19:30:00Z',
        createdAt: '2026-12-25T10:00:00Z',
        items: [{ productId: 'p-kurti-1', productName: 'Jaipuri Floral Straight Kurti', imageUrl: '/images/kurthi_peach.png', size: 'M', quantity: 1, priceAtQty: 899 }],
    };
    let eligibility = {
        policyVersion: 'after-sales-v1',
        cancellationEligibility: 'closed',
        availableActions: [],
        returnContact: 'window_open',
        contactBefore: '2027-01-02T00:00:00+05:30',
    };
    let cancelCalled = false;

    await setupExpressApi(page, baseURL, { initialOrders: [order] });
    await page.route(url => url.pathname === '/api/profile/orders' || url.pathname === '/api/orders' || url.pathname.startsWith(`/api/orders/${order.id}`), async route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === '/api/profile/orders' && req.method() === 'GET') {
            return route.fulfill({ json: [order] });
        }
        if (url.pathname === `/api/orders/${order.id}/after-sales`) {
            return route.fulfill({ json: eligibility });
        }
        if (url.pathname === `/api/orders/${order.id}/cancel` && req.method() === 'POST') {
            cancelCalled = true;
            order = { ...order, status: 'cancelled' };
            eligibility = { ...eligibility, cancellationEligibility: 'cancelled', returnContact: 'closed' };
            return route.fulfill({ json: { success: true } });
        }
        if (req.method() === 'GET' && url.searchParams.get('orderId') === order.id) {
            return route.fulfill({ json: order });
        }
        return route.fallback();
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/profile/orders/${order.id}`);
    await expect(page.getByRole('heading', { name: 'Cancellation & Returns' })).toBeVisible();
    await expect(page.getByText(/Open until Friday, 1 January 2027 \(IST\)/)).toBeVisible();
    await page.getByRole('link', { name: 'Request return or exchange' }).click();
    await expect(page).toHaveURL(new RegExp(`/contact\\?orderId=${order.id}&topic=return`));
    await expect(page.locator('input[name="orderId"]')).toHaveValue(order.id);
    await expect(page.locator('textarea[name="message"]')).toHaveValue(new RegExp(order.id));

    eligibility = { policyVersion: 'after-sales-v1', cancellationEligibility: 'booking_review', availableActions: [], returnContact: 'fulfillment_time_review' };
    await page.goto(`/profile/orders/${order.id}`);
    await expect(page.getByText('Checking shipment booking')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh status' })).toBeVisible();
    await expect(page.getByText('Delivery time being verified')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Contact store now' })).toHaveAttribute('href', `/contact?orderId=${order.id}&topic=return`);

    // Paid pre-dispatch order also shows Cancel order button & confirmation summary modal
    order = { ...order, status: 'paid', deliveredAt: undefined };
    eligibility = { policyVersion: 'after-sales-v1', cancellationEligibility: 'eligible', availableActions: [], returnContact: 'awaiting_fulfillment' };
    await page.goto('/profile?tab=orders');
    await expect(page.getByRole('link', { name: `Cancel or manage order ${order.id}` })).toHaveAttribute('href', `/profile/orders/${order.id}#after-sales`);
    await page.getByRole('link', { name: `Cancel or manage order ${order.id}` }).click();
    await page.getByRole('button', { name: 'Cancel order' }).click();
    const paidDialog = page.getByRole('dialog', { name: 'Confirm order cancellation' });
    await expect(paidDialog).toBeVisible();
    await expect(paidDialog.getByText(/₹899/).first()).toBeVisible();
    await expect(paidDialog.getByText('Razorpay (original payment method)')).toBeVisible();
    await expect(paidDialog.getByRole('link', { name: 'Request cancellation' })).toHaveAttribute('href', `/contact?orderId=${order.id}&topic=cancel`);
    await paidDialog.getByRole('button', { name: 'Keep order' }).click();
    await expect(paidDialog).toHaveCount(0);

    order = { ...order, status: 'pending', deliveredAt: undefined };
    eligibility = { policyVersion: 'after-sales-v1', cancellationEligibility: 'eligible', availableActions: [], returnContact: 'awaiting_fulfillment' };
    await page.goto(`/profile/orders/${order.id}`);
    await page.getByRole('button', { name: 'Cancel order' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm order cancellation' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('No payment to refund').first()).toBeVisible();
    await dialog.getByRole('button', { name: 'Confirm cancellation' }).click();
    await expect.poll(() => cancelCalled).toBe(true);
    await expect(page.getByText('Order cancelled')).toBeVisible();
});

test('product details caps masked coupons at 2 after quantity, Copy works, Back returns to product, hides when empty, and opens zoom', async ({ page, baseURL }) => {
    await setupExpressApi(page, baseURL);
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.goto('/product/p-kurti-1');
    await expect(page.locator('.product-discount-tag').first()).toHaveText('31% OFF');
    const offersSection = page.getByRole('region', { name: 'Available Offers & Coupons' });
    await expect(offersSection).toBeVisible();
    await expect(offersSection.getByText('WELC••••')).toBeVisible();
    await expect(offersSection.getByText('10% OFF')).toBeVisible();
    await expect(offersSection.getByText('FEST••••')).toBeVisible();
    await expect(offersSection.getByText('WELCOME10')).toHaveCount(0);
    await expect(offersSection.getByText('HIDD••••')).toHaveCount(0);
    await expect(offersSection.getByRole('button', { name: /Copy WELCOME10/ })).toBeVisible();

    // Appears below Quantity and above Add to Cart CTA
    const qtyBox = await page.getByRole('heading', { name: 'Quantity' }).boundingBox();
    const offersBox = await offersSection.boundingBox();
    const ctaBox = await page.locator('.desktop-only-cta button.btn-primary').boundingBox();
    expect(offersBox.y).toBeGreaterThan(qtyBox.y);
    expect(ctaBox.y).toBeGreaterThan(offersBox.y);

    await page.locator('#gallery-slide-0 [role="button"]').click();
    const viewer = page.getByRole('dialog', { name: 'Product image zoom viewer' });
    await expect(viewer).toBeVisible();
    await expect(viewer.getByText('100%')).toBeVisible();

    await viewer.getByRole('button', { name: 'Zoom in' }).click();
    await expect(viewer.getByText('150%')).toBeVisible();
    await viewer.getByRole('button', { name: 'Reset zoom' }).click();
    await expect(viewer.getByText('100%')).toBeVisible();
    await viewer.getByRole('button', { name: 'Close zoom viewer' }).click();
    await expect(viewer).toHaveCount(0);

    await offersSection.getByRole('link', { name: 'See all' }).click();
    await expect(page).toHaveURL(/\/profile\?tab=coupons&returnTo=%2Fproduct%2Fp-kurti-1/);
    await expect(page.getByRole('heading', { name: 'My Loyalty Coupons' })).toBeVisible();
    await expect(page.getByText('WELCOME10')).toBeVisible();
    await expect(page.getByText('HIDDEN999')).toBeVisible();

    // Clicking Back returns to the exact same product
    await page.getByRole('link', { name: 'Back' }).click();
    await expect(page).toHaveURL(/\/product\/p-kurti-1$/);

    // When 0 coupons exist, the offer section is hidden completely
    await page.route('**/api/coupons/offers', route => route.fulfill({ json: [] }));
    await page.goto('/product/p-kurti-1');
    await expect(page.getByRole('heading', { name: 'Jaipuri Floral Straight Kurti' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Available Offers & Coupons' })).toHaveCount(0);

    // Mobile product card shows % OFF corner badge and inline price + strikethrough + % OFF tag
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/shop');
    const card = page.locator('.product-card').first();
    await expect(card.locator('.product-discount-badge')).toHaveText('31% OFF');
    await expect(card.locator('.product-discount-tag')).toHaveText('31% OFF');
    const priceBox = await card.locator('.product-price').boundingBox();
    const origBox = await card.locator('.product-original-price').boundingBox();
    expect(Math.abs(priceBox.y - origBox.y)).toBeLessThan(12);
});

test('product sharing separates editable text from preview metadata', async ({ page, baseURL }) => {
    await setupExpressApi(page, baseURL);
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'share', { configurable: true, value: async data => { window.sharedProduct = data; } });
    });
    await page.goto('/product/p-kurti-1');
    const button = page.locator('button[title="Share Product"]:visible').first();
    await button.click();
    const data = await page.evaluate(() => window.sharedProduct);
    expect(data.text).toBe('Shop on The Ethnic Touch');
    expect(new URL(data.url).pathname).toBe('/api/share/product/p-kurti-1');
    expect(data.files).toBeUndefined();
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'share', { value: async () => { throw new DOMException('Cancelled', 'AbortError'); } });
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { window.unexpectedCopy = true; } } });
    });
    await button.click();
    expect(await page.evaluate(() => window.unexpectedCopy)).toBeUndefined();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'share', { value: undefined });
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async url => { window.copiedProduct = url; } } });
        window.alert = () => {};
    });
    await button.click();
    expect(await page.evaluate(() => window.copiedProduct)).toBe(data.url);
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { value: undefined });
        window.prompt = (_, url) => { window.manualProduct = url; return null; };
    });
    await button.click();
    expect(await page.evaluate(() => window.manualProduct)).toBe(data.url);
});
