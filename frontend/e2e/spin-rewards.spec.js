import { test, expect } from '@playwright/test';

test('shows Free Kurthi rewards and fits a full winning code on mobile', async ({ page, baseURL }) => {
  const freeCode = 'SPIN-FREEKURTHI-41211BBFE97104E472D2B2689A93AF87';
  const discountCode = 'SPIN-10OFF-41211BBFE97104E472D2B2689A93AF87';
  await page.setViewportSize({ width: 320, height: 650 });
  await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.route('**/src/data/config.jsx*', route => route.fulfill({
    contentType: 'application/javascript',
    body: `
      const user = { uid: 'test-shopper', email: 'shopper@example.invalid', emailVerified: true, getIdToken: async () => 'test-token' };
      export const auth = {
        currentUser: user,
        onAuthStateChanged(listener) { queueMicrotask(() => listener(user)); return () => {}; }
      };
      export const API_BASE_URL = '';
      export const fallbackProducts = [];
      export const firebaseConfig = {};
    `
  }));
  await page.route('**/api/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/config/spin-wheel': return route.fulfill({ json: { enabled: true } });
      case '/api/profile/me': return route.fulfill({ json: { availableSpins: 1, fullName: 'Test Shopper' } });
      case '/api/profile/coupons': return route.fulfill({ json: [{ code: freeCode }, { code: discountCode }] });
      case '/api/spin-wheel':
        expect(route.request().headers().authorization).toBe('Bearer test-token');
        return route.fulfill({ json: { segmentIndex: 2, coupon: { code: discountCode } } });
      default: return route.fulfill({ json: [] });
    }
  });

  await page.goto('/spin-and-win');
  const wheel = page.locator('.spin-wheel-disc');
  await expect(wheel.getByText('Free Kurthi', { exact: true })).toHaveCount(3);
  await expect(page.getByText('The number and size of slices do not indicate the odds.', { exact: false })).toBeVisible();
  const rewards = page.getByRole('region', { name: 'My Free Kurthi Rewards' });
  await expect(rewards.getByText(freeCode)).toBeVisible();
  await expect(rewards.getByText(discountCode)).toHaveCount(0);
  await page.getByRole('button', { name: 'Spin the wheel' }).click();

  const dialog = page.getByRole('dialog', { name: 'You won 10% OFF!' });
  await expect(dialog).toBeVisible({ timeout: 8000 });
  const rotation = await wheel.evaluate(element => Number(element.style.transform.match(/rotate\(([-.\d]+)deg\)/)?.[1]));
  expect(Math.floor(((360 - (rotation % 360)) % 360) / 60)).toBe(3);
  await expect(dialog.locator('code')).toHaveText(discountCode);
  await expect(dialog.getByRole('button', { name: 'Copy code' })).toBeInViewport();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
