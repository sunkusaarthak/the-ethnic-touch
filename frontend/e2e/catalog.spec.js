import { test, expect } from '@playwright/test';

test.describe('Catalog Exploration & Product Details Spec', () => {
  test('category rings stay inside the carousel on hover', async ({ page, baseURL }) => {
    await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.route('**/api/**', route => route.fulfill({ json: [] }));
    await page.goto('/');
    const carousel = page.locator('.story-reels-scroll');
    const cards = carousel.locator('.story-bubble-card');
    for (const width of [1280, 900, 360]) {
      await page.setViewportSize({ width, height: 720 });
      await carousel.evaluate(element => element.scrollTo({ left: 0, behavior: 'instant' }));
      const first = cards.first();
      const ring = first.locator('.story-bubble-ring');
      await first.hover();
      await expect.poll(() => ring.evaluate(element => {
        const { transform } = getComputedStyle(element);
        return new DOMMatrix(transform).a;
      })).toBeCloseTo(1.04, 3);
      const bounds = await carousel.boundingBox();
      const circle = await ring.boundingBox();
      expect(circle.y - bounds.y).toBeGreaterThan(3);
      expect(circle.x - bounds.x).toBeGreaterThan(3);
    }
    await carousel.evaluate(element => element.scrollTo({ left: element.scrollWidth, behavior: 'instant' }));
    await expect(cards.last()).toBeInViewport();
  });

  test.beforeEach(async ({ page, baseURL }) => {
    await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.route('**/api/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname !== '/api/products') return route.fulfill({ json: [] });
      const products = [
        { id: 'silk-test', name: 'Silk Kurti Fixture', price: 899, stock: 1, sizes: ['M'], imageUrl: '/images/kurthi_peach.png' },
        { id: 'cotton-test', name: 'Cotton Kurti Fixture', price: 599, stock: 1, sizes: ['M'], imageUrl: '/images/kurthi_peach.png' },
      ];
      const search = url.searchParams.get('q');
      const matches = search ? products.filter(product => product.name.toLowerCase().includes(search.toLowerCase())) : products;
      return route.fulfill({ json: url.search ? { products: matches, total: matches.length, totalPages: 1 } : matches });
    });
  });

  test('Scenario 4.1: Home to Shop Navigation', async ({ page }) => {
    await page.goto('/');
    await page.locator('a[href="/shop"]:visible').first().click();
    await expect(page).toHaveURL(/\/shop(?:\?|$)/);
  });

  test('Home retries a failed catalog request and shows the returned product and price', async ({ page }) => {
    let available = false;
    await page.route('**/api/products?sortBy=newest', route => available
      ? route.fulfill({ json: [{ id: 'rust-kurti', name: 'Rust Floral Kurti', price: 499, category: 'Straight Cut', imageUrl: '/images/rust.png' }] })
      : route.fulfill({ status: 503, json: { error: 'unavailable' } }));
    await page.goto('/');
    const showcase = page.locator('#curated-showcase-section');
    await expect(showcase.getByText('We couldn’t load the collection.')).toBeVisible();
    await expect(showcase.locator('.advanced-product-card')).toHaveCount(0);
    await expect(page.locator('#shop-the-look-section, #reels-showcase-section')).toHaveCount(0);
    available = true;
    await showcase.getByRole('button', { name: 'Try again' }).click();
    const lookbook = page.locator('#shop-the-look-section');
    await expect(lookbook.locator('.lookbook-item-row')).toHaveCount(1);
    await expect(lookbook.locator('.lookbook-item-price')).toHaveText('₹499');
    await expect(showcase.getByText('Rust Floral Kurti')).toBeVisible();
    await expect(showcase.getByText('₹499', { exact: true })).toBeVisible();
    await expect(showcase.locator('a[href^="/product/rust-kurti/"]').first()).toBeVisible();
  });

  test('Scenario 4.2: Global Search Input Filtering', async ({ page }) => {
    await page.goto('/shop');
    await expect(page.getByText('Cotton Kurti Fixture', { exact: true })).toBeVisible();
    const searchInput = page.getByPlaceholder('Search wardrobe...', { exact: true });
    await searchInput.fill('Silk');
    await searchInput.press('Enter');
    await expect(page.getByText('Silk Kurti Fixture', { exact: true })).toBeVisible();
    await expect(page.getByText('Cotton Kurti Fixture', { exact: true })).toHaveCount(0);
  });
});
