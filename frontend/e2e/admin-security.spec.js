import { test, expect } from '@playwright/test';

test('admin inventory treats catalog values as text and keeps row actions working', async ({ page, baseURL }) => {
  const product = {
    id: "fixture'product", name: 'Kurti <b>sample</b>', category: 'Straight Cut',
    imageUrl: 'javascript:fixture', price: 499, stock: 2, sizes: ['M'], sizesStock: { M: 2 },
  };
  await page.addInitScript(() => {
    const user = { email: 'staff@example.invalid', getIdToken: async () => 'local-admin-token' };
    window.firebase = {
      initializeApp() {},
      auth: () => ({ onAuthStateChanged: listener => queueMicrotask(() => listener(user)) }),
    };
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === new URL(baseURL).origin ? route.continue() : route.abort();
  });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/admin/me') {
      expect(route.request().headers().authorization).toBe('Bearer local-admin-token');
      return route.fulfill({ json: { role: 'admin', email: 'staff@example.invalid' } });
    }
    if (path === '/api/products') return route.fulfill({ json: [product] });
    return route.fulfill({ json: [] });
  });

  await page.goto('/admin/index.html');
  await page.getByText('Products & Inventory', { exact: true }).first().click();
  const row = page.locator('#productsTable tbody tr').filter({ hasText: product.name });
  await expect(row).toBeVisible();
  await expect(row.locator('b')).toHaveCount(0);
  await expect(row.locator('img')).toHaveAttribute('src', '');
  const drops = page.locator('#shopping-growth');
  await drops.locator('summary').click();
  await expect(drops.getByText('No pending or failed alert requests.')).toBeVisible();
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    const title = await drops.getByLabel('Title').boundingBox();
    const save = await drops.getByRole('button', { name: 'Save drop' }).boundingBox();
    expect(title.height).toBeGreaterThanOrEqual(44);
    expect(save.height).toBeGreaterThanOrEqual(44);
    expect(title.x + title.width).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByText('Platform Settings', { exact: true }).first().click();
  const settings = page.locator('#tab-settings');
  await settings.getByText('Customer sign-in', { exact: true }).click();
  await expect(settings.getByText('Phone (OTP) sign-in', { exact: false })).toBeVisible();
  const phoneToggle = settings.getByRole('checkbox', { name: /Phone \(OTP\) sign-in/ });
  await phoneToggle.press('Space');
  await expect(phoneToggle).toBeChecked();
  await expect(settings.getByRole('button', { name: 'Save sign-in settings' })).toHaveClass('btn-primary');
  await settings.getByText('Checkout and delivery', { exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Save checkout settings' })).toBeVisible();
  await page.getByText('Products & Inventory', { exact: true }).first().click();
  await row.getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('#productModal')).toBeVisible();
});
