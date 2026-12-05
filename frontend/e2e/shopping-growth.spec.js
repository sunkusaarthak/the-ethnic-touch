import { expect, test } from '@playwright/test';

test('homepage occasion edits stay compact with one or two collections', async ({ page, baseURL }) => {
    const fixture = {
        name: 'Cotton Kurthi', price: 499, stock: 2, sizes: ['M'],
        imageUrl: '/images/kurthi_peach.png', fabric: 'Cotton',
    };
    let includeWeekend = false;
    await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.route('**/api/**', route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/products') {
            const office = [1, 2].map(id => ({ ...fixture, id: `office-${id}`, occasion: 'Workwear' }));
            const weekend = [1, 2].map(id => ({ ...fixture, id: `weekend-${id}`, occasion: 'Casual', pattern: 'Printed' }));
            return route.fulfill({ json: includeWeekend ? [...office, ...weekend] : office });
        }
        return route.fulfill({ json: path.startsWith('/api/config/') ? {} : [] });
    });
    const section = page.getByRole('region', { name: 'Shop by occasion' });
    const cards = section.getByRole('link');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(cards).toHaveCount(1);
    const single = await cards.first().boundingBox();
    expect(single.width).toBeLessThan(520);
    expect(single.height).toBeLessThan(175);
    await expect(cards.first()).toHaveAttribute('href', /occasions=Workwear/);

    includeWeekend = true;
    await page.reload();
    await expect(cards).toHaveCount(2);
    expect((await cards.first().boundingBox()).y).toBe((await cards.last().boundingBox()).y);
    await page.setViewportSize({ width: 360, height: 780 });
    const first = await cards.first().boundingBox();
    const second = await cards.last().boundingBox();
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
    expect(second.x + second.width).toBeLessThanOrEqual(360);
    expect(second.height).toBeLessThan(175);
});

test('mobile sees measured fit, checks a pincode, and opens a live drop', async ({ page, baseURL }) => {
    const product = {
        id: 'growth-fixture', name: 'Office Cotton Kurthi', price: 499, stock: 2, sizes: ['M', 'L'],
        sizesStock: { M: 0, L: 2 }, galleryImages: [], fabric: 'Cotton', imageUrl: '/images/kurthi_peach.png',
        fit: { measurements: { M: { bustCm: 96, hipCm: 104, lengthCm: 107 } }, notes: 'Straight cut' },
    };
    await page.setViewportSize({ width: 360, height: 780 });
    await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.route('**/api/**', async route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/products') return route.fulfill({ json: [product] });
        if (url.pathname === '/api/products/growth-fixture') return route.fulfill({ json: product });
        if (url.pathname === '/api/shopping-alerts') return route.fulfill({ json: { enabled: true } });
        if (url.pathname === '/api/checkout/shipping-estimate') {
            expect(url.searchParams.get('pincode')).toBe('500032');
            return route.fulfill({ json: { serviceable: true, chargePaise: 0 } });
        }
        if (url.pathname === '/api/drops/office-edit') {
            const now = Date.now();
            return route.fulfill({ json: {
                now: new Date(now).toISOString(),
                drop: { slug: 'office-edit', title: 'Office Edit', startsAt: new Date(now - 60000).toISOString(),
                    endsAt: new Date(now + 60000).toISOString(), productIds: [product.id] },
            } });
        }
        if (url.pathname.startsWith('/api/config/')) return route.fulfill({ json: {} });
        return route.fulfill({ json: [] });
    });

    await page.goto('/product/growth-fixture');
    await page.getByText('Size guide and fit', { exact: true }).click();
    await expect(page.getByRole('table', { name: 'Garment measurements in cm' })).toContainText('96');
    await page.getByText('Delivery, pickup and returns', { exact: true }).click();
    await page.getByLabel('Delivery pincode').fill('500032');
    await page.getByRole('button', { name: 'Check delivery' }).click();
    await expect(page.getByText(/Delivery is available to 500032/)).toBeVisible();
    await expect(page.getByText('Notify me when my size returns')).toBeVisible();
    await expect(page.getByRole('button', { name: 'M', exact: true })).toBeDisabled();

    await page.goto('/drop/office-edit');
    await expect(page.getByRole('heading', { name: 'Office Edit' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Office Cotton Kurthi/ })).toHaveAttribute('href', /\/product\/growth-fixture/);
});
