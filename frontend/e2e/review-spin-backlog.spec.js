import { expect, test } from '@playwright/test';

function setupAuthAndApi(page, baseURL, { initialBacklog = [] } = {}) {
    let backlog = [...initialBacklog];
    let availableSpins = 0;
    const postedProductReviews = [];
    const postedOrderReviews = [];

    const product = {
        id: 'p-kurti-1',
        name: 'Jaipuri Cotton Kurti',
        description: 'Pure cotton straight kurti.',
        price: 899,
        stock: 5,
        sizes: ['M', 'L'],
        sizesStock: { M: 3, L: 2 },
        imageUrl: '/images/kurthi_peach.png',
        category: 'Straight Cut',
        galleryImages: [],
    };

    return (async () => {
        await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
        await page.route('**/@firebase_auth.js*', route => route.fulfill({
            contentType: 'application/javascript',
            body: `
                const user = { uid: 'review-user-1', emailVerified: true, email: 'patron@example.invalid', displayName: 'Meera', getIdToken: async () => 'fixture' };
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
            if (path === '/api/products/p-kurti-1/reviews') {
                if (req.method() === 'POST') {
                    const body = req.postDataJSON();
                    postedProductReviews.push(body);
                    return route.fulfill({
                        status: 201,
                        json: { id: 101, productId: 'p-kurti-1', userName: 'Meera', rating: body.rating, comment: body.comment, fit: body.fit, createdAt: new Date().toISOString() },
                    });
                }
                return route.fulfill({ json: [] });
            }
            if (path === '/api/profile/addresses') {
                return route.fulfill({ json: [{ id: 1, fullName: 'Meera', phone: '9876543210', addressLine: '12 Road', city: 'Hyderabad', state: 'Telangana', zipCode: '500032', isDefault: true }] });
            }
            if (path === '/api/profile/me') {
                return route.fulfill({ json: { userId: 'review-user-1', fullName: 'Meera', email: 'patron@example.invalid', availableSpins } });
            }
            if (path === '/api/profile/coupons' || path === '/api/profile/orders') {
                return route.fulfill({ json: [] });
            }
            if (path === '/api/profile/review-backlog') {
                return route.fulfill({ json: { pendingCount: backlog.length, items: backlog } });
            }
            if (path === '/api/config/spin-wheel') {
                return route.fulfill({ json: { enabled: true } });
            }
            if (path === '/api/orders' && url.searchParams.get('orderId') === 'ORD-SPIN-1') {
                return route.fulfill({ json: { id: 'ORD-SPIN-1', status: 'paid', paymentMethod: 'online', checkoutType: 'delivery', totalAmount: 899, items: [{ productId: 'p-kurti-1', productName: 'Jaipuri Cotton Kurti', imageUrl: '/images/kurthi_peach.png', size: 'M', quantity: 1 }] } });
            }
            if (path === '/api/orders/ORD-SPIN-1/review' && req.method() === 'POST') {
                const body = req.postDataJSON();
                postedOrderReviews.push(body);
                backlog = backlog.filter(b => b.orderId !== 'ORD-SPIN-1');
                availableSpins += 1;
                return route.fulfill({
                    status: 201,
                    json: {
                        review: { id: 202, productId: body.productId, userName: 'Meera', rating: body.rating, comment: body.comment, fit: body.fit, createdAt: new Date().toISOString() },
                        spinAwarded: true,
                        availableSpins,
                    },
                });
            }
            return route.fulfill({ json: path.startsWith('/api/config') ? {} : [] });
        });
        return { postedProductReviews, postedOrderReviews };
    })();
}

test('product review comment is optional without "(optional)" labels and fit pills work', async ({ page, baseURL }) => {
    const state = await setupAuthAndApi(page, baseURL);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/product/p-kurti-1');

    await expect(page.getByText('(optional)', { exact: false })).toHaveCount(0);
    await page.getByRole('button', { name: 'True to size' }).click();
    await page.getByRole('button', { name: 'Submit Review' }).click();

    await expect(page.getByText('Thank you for your feedback!')).toBeVisible();
    expect(state.postedProductReviews).toEqual([{ rating: 5, comment: '', fit: 'true' }]);
});

test('checkout success rating, missed next-visit prompt, single rate-orders screen, and red dot consolidation', async ({ page, baseURL }) => {
    const pendingOrder = {
        orderId: 'ORD-SPIN-1',
        createdAt: new Date().toISOString(),
        status: 'paid',
        items: [{ productId: 'p-kurti-1', productName: 'Jaipuri Cotton Kurti', imageUrl: '/images/kurthi_peach.png', size: 'M', quantity: 1 }],
    };
    const state = await setupAuthAndApi(page, baseURL, { initialBacklog: [pendingOrder] });
    await page.setViewportSize({ width: 1280, height: 800 });

    // 1. On CheckoutSuccess: inline card starts with requested heading and suppresses popup on same visit
    await page.goto('/checkout-success?orderId=ORD-SPIN-1');
    await expect(page.getByRole('heading', { name: 'Add a rating or review to earn a free spin' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Rate your order for a free spin' })).toHaveCount(0);

    // 2. Simulate next visit (clear sessionStorage so missed order triggers prompt)
    await page.evaluate(() => sessionStorage.clear());
    await page.goto('/');
    const missedDialog = page.getByRole('dialog', { name: 'Rate your order for a free spin' });
    await expect(missedDialog).toBeVisible();
    await expect(missedDialog.getByRole('heading', { name: 'Add a rating or review to earn a free spin' })).toBeVisible();

    // Navigating away without dismissing does not burn the prompt; clicking Later dismisses it
    await page.goto('/shop');
    await expect(missedDialog).toBeVisible();
    await missedDialog.getByRole('button', { name: 'Later' }).click();
    await expect(missedDialog).toHaveCount(0);

    // Prompt does not repeat after user dismissed it
    await page.goto('/shop');
    await expect(missedDialog).toHaveCount(0);

    // 3. Profile page has no Rate Orders item and no red dots; Navbar menu shows red dot on Rate Orders
    await expect(page.getByLabel('Action needed in profile')).toBeVisible();
    await page.locator('[title="Rate your order to earn a free spin"]').click();
    await expect(page.getByRole('link', { name: /Rate Orders · Free Spin/ })).toBeVisible();
    await expect(page.getByLabel('Unseen pending order ratings')).toBeVisible();

    await page.goto('/profile');
    const sidebar = page.locator('.profile-sidebar-panel');
    await expect(sidebar.locator('.profile-red-dot')).toHaveCount(0);
    await expect(sidebar.locator('li', { hasText: 'Rate Orders' })).toHaveCount(0);

    // 4. Spin & Win Star icon navigates to /rate-orders; seeing /rate-orders clears the red dot immediately
    await page.goto('/spin-and-win');
    const backlogBtn = page.getByRole('button', { name: 'Pending ratings for free spins (1)' });
    await expect(backlogBtn).toBeVisible();
    await backlogBtn.click();

    await expect(page).toHaveURL(/\/rate-orders$/);
    await expect(page.getByRole('heading', { name: 'Rate Orders' })).toBeVisible();
    await expect(page.getByLabel('Action needed in profile')).toHaveCount(0);

    // Reloading another page keeps the red dot cleared once seen
    await page.goto('/shop');
    await expect(page.getByLabel('Action needed in profile')).toHaveCount(0);
    await expect(missedDialog).toHaveCount(0);

    // Complete rating on /rate-orders and claim the free spin
    await page.goto('/rate-orders');
    await page.getByRole('button', { name: 'True to size' }).click();
    await page.getByRole('button', { name: 'Submit & Claim Free Spin' }).click();

    await expect(page.getByText(/Order #ORD-SPIN-1 rated/)).toBeVisible();
    expect(state.postedOrderReviews).toEqual([{ productId: 'p-kurti-1', rating: 5, comment: '', fit: 'true' }]);

    await page.getByRole('button', { name: 'Spin the Wheel Now' }).click();
    await expect(page).toHaveURL(/\/spin-and-win$/);
    await expect(page.getByText('Available Spins: 1')).toBeVisible();
});

test('mobile profile Account Hub drill-down and accessible Order History card formatting', async ({ page, baseURL }) => {
    await setupAuthAndApi(page, baseURL);
    await page.route('**/api/profile/orders', route => route.fulfill({
        json: [{
            id: 'ORD_be5bb0ddb950656fbff382ddc0940fd3',
            status: 'PENDING_PAYMENT',
            fulfilmentType: 'STORE_PICKUP',
            totalAmount: 499,
            createdAt: new Date().toISOString(),
            items: [{ productId: 'p-kurti-1', productName: 'Red Printed A-Line Sleeveless Kurti', size: 'XS', quantity: 1, priceAtQty: 499 }],
        }],
    }));

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/profile');

    // Option A: starts in Account Hub with descriptive labels, neutral first row, and sign-out confirmation
    const myProfileTab = page.getByRole('tab', { name: /My Profile/ });
    const addressesTab = page.getByRole('tab', { name: /Shipping Addresses/ });
    await expect(myProfileTab).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(addressesTab).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(page.getByRole('tab', { name: /Order History/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Order History' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Sign Out' }).click();
    const signOutDialog = page.getByRole('dialog', { name: 'Sign out of your account?' });
    await expect(signOutDialog).toBeVisible();
    await signOutDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(signOutDialog).toHaveCount(0);

    await page.getByRole('tab', { name: /Order History/ }).click();
    await expect(page.getByRole('button', { name: 'Back to Account' })).toBeVisible();
    await expect(page.getByText('Payment Pending')).toBeVisible();
    await expect(page.getByText('PENDING_PAYMENT')).toHaveCount(0);
    await expect(page.getByRole('link', { name: /View details for order ORD_be5bb0ddb950656fbff382ddc0940fd3/ })).toBeVisible();

    const cardBox = await page.locator('.order-history-card').boundingBox();
    const idBox = await page.locator('.order-history-id-code').boundingBox();
    expect(idBox.x + idBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);

    const sizeBox = await page.locator('.order-item-pill--size').boundingBox();
    expect(sizeBox.height).toBeLessThanOrEqual(32);

    await page.getByRole('button', { name: 'Back to Account' }).click();
    await expect(page.getByRole('tab', { name: /Notifications/ })).toBeVisible();
});
