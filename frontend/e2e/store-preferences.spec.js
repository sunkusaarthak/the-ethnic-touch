import { expect, test } from '@playwright/test';

test('cookie choice and promotional email require separate consent on a later visit', async ({ page, baseURL }) => {
    let enabled = false;
    const writes = [];
    await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.route('**/@firebase_auth.js*', route => route.fulfill({
        contentType: 'application/javascript',
        body: `
            const user = { uid: 'consent-fixture', emailVerified: true, email: 'shopper@example.invalid', getIdToken: async () => 'fixture' };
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
    await page.route('**/api/**', route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === '/api/profile/promotional-email') {
            if (request.method() === 'PUT') {
                expect(request.headers().authorization).toBe('Bearer fixture');
                enabled = request.postDataJSON().enabled;
                writes.push(enabled);
            }
            return route.fulfill({ json: { enabled } });
        }
        return route.fulfill({ json: path.startsWith('/api/config') ? {} : [] });
    });

    const offer = page.getByRole('complementary', { name: 'Promotional emails' });
    const cookies = page.getByRole('complementary', { name: 'Cookie preferences' });
    await page.setViewportSize({ width: 360, height: 720 });
    await page.goto('/');
    for (const width of [360, 1280]) {
        await page.setViewportSize({ width, height: 720 });
        const panel = await cookies.boundingBox();
        const essential = await cookies.getByRole('button', { name: 'Essential only' }).boundingBox();
        const optional = await cookies.getByRole('button', { name: 'Allow optional cookies' }).boundingBox();
        expect(panel.x).toBeGreaterThanOrEqual(0);
        expect(panel.x + panel.width).toBeLessThanOrEqual(width);
        expect(panel.y + panel.height).toBeLessThanOrEqual(720);
        expect(essential.height).toBeGreaterThanOrEqual(44);
        expect(optional.height).toBeGreaterThanOrEqual(44);
        expect(essential.width).toBeCloseTo(optional.width, 0);
    }
    await page.getByRole('button', { name: 'Essential only' }).click();
    expect(await page.evaluate(() => localStorage.getItem('store-visit-count'))).toBeNull();
    await page.getByRole('button', { name: 'Cookie settings' }).click();
    await expect(cookies.getByRole('button', { name: 'Essential only' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Allow optional cookies' }).click();
    await expect(offer).toHaveCount(0);
    async function ageVisit(count) {
        await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('store-visit-count'))?.count)).toBe(count);
        await page.evaluate(() => {
            const visit = JSON.parse(localStorage.getItem('store-visit-count'));
            localStorage.setItem('store-visit-count', JSON.stringify({ ...visit, last: Date.now() - 31 * 60000 }));
        });
    }
    await ageVisit(1);
    await page.reload();
    await ageVisit(2);
    await expect(offer).toHaveCount(0);
    await page.reload();
    await expect(offer).toBeVisible();
    const checkbox = offer.getByRole('checkbox');
    await expect(checkbox).not.toBeChecked();
    expect(writes).toEqual([]);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('store-offer-choice:consent-fixture'))).toBe('seen');
    await ageVisit(3);
    await page.reload();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('store-visit-count'))?.count)).toBe(4);
    await expect(offer).toHaveCount(0);
    expect(writes).toEqual([]);

    await page.goto('/profile');
    await expect(page.getByRole('region', { name: 'Promotional emails' })).toHaveCount(0);
    await page.getByRole('tab', { name: /Notifications/ }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
    await expect(page.getByText('Restock and launch alerts', { exact: true })).toBeVisible();
    const preference = page.getByRole('region', { name: 'Promotional emails' });
    await expect(preference.getByRole('checkbox')).not.toBeChecked();
    await preference.getByRole('checkbox').hover();
    await expect(preference.getByRole('checkbox')).toHaveCSS('cursor', 'pointer');
    await preference.getByRole('checkbox').check();
    await preference.getByRole('button', { name: 'Save preference' }).click();
    await expect(preference.getByRole('status')).toHaveText('Promotional emails enabled.');
    await preference.getByRole('checkbox').uncheck();
    await preference.getByRole('button', { name: 'Save preference' }).click();
    await expect(preference.getByRole('status')).toHaveText('Promotional emails turned off.');
    expect(writes).toEqual([true, false]);
    const headingStyle = await page.getByRole('heading', { name: 'Notifications' }).evaluate(element => {
        const style = getComputedStyle(element);
        return [style.fontFamily, style.fontSize, style.fontWeight];
    });
    for (const width of [1280, 360]) {
        await page.setViewportSize({ width, height: 800 });
        for (const [tab, title, copy] of [
            ['Shipping Addresses', 'Saved Addresses Book', 'No shipping addresses added yet.'],
            ['Order History', 'Order History', 'You have not placed any orders yet.'],
        ]) {
            const backBtn = page.getByRole('button', { name: 'Back to Account' });
            if (await backBtn.isVisible()) {
                await backBtn.click();
            }
            await page.locator('.profile-nav-menu').getByText(tab, { exact: true }).click();
            const heading = page.getByRole('heading', { name: title });
            const message = page.getByText(copy);
            await expect(message).toBeVisible();
            const panel = await page.locator('.profile-content-panel').boundingBox();
            const header = await page.locator('.profile-panel-heading').boundingBox();
            const titleBox = await heading.boundingBox();
            const text = await message.boundingBox();
            const empty = await page.locator('.profile-empty-state').boundingBox();
            expect(text.x + text.width / 2).toBeCloseTo(panel.x + panel.width / 2, 0);
            expect(titleBox.x).toBeCloseTo(header.x, 0);
            await expect(heading).toHaveCSS('text-align', 'start');
            expect(text.y + text.height / 2).toBeCloseTo(empty.y + empty.height / 2, 0);
            const style = await heading.evaluate(element => {
                const headingStyle = getComputedStyle(element);
                return [headingStyle.fontFamily, headingStyle.fontSize, headingStyle.fontWeight];
            });
            if (width === 1280) expect(style).toEqual(headingStyle);
        }
    }

    await page.evaluate(() => {
        localStorage.removeItem('store-offer-choice:consent-fixture');
        localStorage.setItem('store-visit-count', JSON.stringify({ count: 2, last: Date.now() - 31 * 60000 }));
    });
    await page.goto('/complete-profile');
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('store-visit-count'))?.skipped)).toBe(true);
    await page.goto('/');
    await expect(offer).toHaveCount(0);
    await ageVisit(3);
    await page.reload();
    await expect(offer).toBeVisible();
    await offer.getByRole('button', { name: 'No thanks' }).click();
    await expect(offer).toHaveCount(0);
    expect(writes).toEqual([true, false]);
});
