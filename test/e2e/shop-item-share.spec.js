import { build } from 'esbuild';
import { expect, test } from '@playwright/test';

const collection = '0x37e35937ecF949d7a44a9Fe878107DE264618B8f';
const key = collection.toLowerCase() + '-5';
let harness;
test('a linked item uses its own collection, artwork and copyable public address', async ({ page }) => {
  harness ??= build({ stdin: { contents: "export { renderLinkedShopItem, makeNftCart } from './src/discover.js';", resolveDir: process.cwd() },
    bundle: true, format: 'esm', write: false, define: { __BENDYSTRAW_API_KEY__: '""', __PINATA_JWT__: '""' } });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'art.example') return route.fulfill({ path: 'src/juicescan-card.png', contentType: 'image/png' });
    if (url.hostname !== '127.0.0.1') return route.abort();
    if (url.pathname.endsWith('/shop.js')) return route.fulfill({ contentType: 'text/javascript', body: (await harness).outputFiles[0].text });
    if (url.pathname.endsWith('/index.html')) return route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><main></main>' });
    return route.continue();
  });
  await page.goto('/ipfs/example/index.html#base:4/shop/item-' + key);
  await page.evaluate(async ({ collection }) => {
    const { renderLinkedShopItem, makeNftCart } = await import('./shop.js');
    const project = { name: 'Banny Network', id: 4, chainId: 8453 };
    const tier = { id: 5, category: 1, price: 10n ** 16n, initial: 50, remaining: 50, discountPercent: 0,
      indexedMetadata: { metadata: { name: 'Work Station', image: 'https://art.example/item.png' } } };
    const shop = { hook: collection, purchasable: true, pricing: { currency: 1, decimals: 18, symbol: 'ETH' }, tiers: [tier, { ...tier, id: 6 }] };
    window.showShop = key => document.querySelector('main').replaceChildren(renderLinkedShopItem(project, shop, makeNftCart(), key));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
    window.showShop(location.hash.split('/shop/item-')[1]);
  }, { collection });
  const url = 'https://juicebox.center/inspect/8453/4?item=' + key;
  await expect(page.getByRole('link', { name: 'Work Station' })).toHaveAttribute('href', url);
  await expect(page.locator('.shop-tier')).toHaveCount(1);
  await expect(page.locator('.shop-tier-qty')).toHaveText('0');
  const shareItem = page.locator('.shop-linked-share').getByRole('button', { name: 'Share item' });
  await expect(shareItem.locator('svg')).toBeVisible();
  await shareItem.click();
  const dialog = page.getByRole('dialog', { name: 'Share item' });
  await expect(dialog.getByRole('img', { name: 'Work Station' })).toBeVisible();
  await expect(dialog.locator('.share-caption')).toContainText('Banny Network');
  await expect(dialog.locator('.share-caption')).toContainText('ETH on Base');
  expect(await dialog.locator('.share-actions :is(a,button):visible').allTextContents()).toEqual(['Copy link', 'Post on X', 'More options']);
  const actionBoxes = await dialog.locator('.share-actions :is(a,button):visible').evaluateAll(nodes => nodes.map(node => {
    const bounds = node.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(node);
    const label = range.getBoundingClientRect();
    return { width: bounds.width, height: bounds.height, labelX: label.x + label.width / 2 - bounds.x - bounds.width / 2,
      labelY: label.y + label.height / 2 - bounds.y - bounds.height / 2, right: bounds.right };
  }));
  for (const action of actionBoxes) {
    expect(action.width).toBeCloseTo(actionBoxes[0].width);
    expect(action.height).toBe(actionBoxes[0].height);
    expect(action.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(action.labelX)).toBeLessThan(1);
    expect(Math.abs(action.labelY)).toBeLessThan(2);
  }
  const actionGroup = await dialog.locator('.share-actions').first().boundingBox();
  expect(actionBoxes.at(-1).right).toBeCloseTo(actionGroup.x + actionGroup.width);
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }));
  const more = dialog.getByRole('button', { name: 'More options' });
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  expect(new URL(await dialog.getByRole('link', { name: 'Farcaster' }).getAttribute('href')).searchParams.get('embeds[]')).toBe(url);
  expect(new URL(await dialog.getByRole('link', { name: 'Email' }).getAttribute('href')).searchParams.get('body')).toContain(url);
  await more.click();
  await expect(dialog.getByRole('link', { name: 'Email' })).toBeHidden();
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: async data => { window.nativeShare = data; } }));
  await more.click();
  expect(await page.evaluate(() => window.nativeShare.url)).toBe(url);
  await expect(dialog.getByRole('link', { name: 'Email' })).toBeHidden();
  await dialog.getByRole('button', { name: 'Copy link' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Link copied.');
  expect(await page.evaluate(() => window.copied)).toBe(url);
  expect(new URL(await dialog.getByRole('link', { name: 'Post on X' }).getAttribute('href')).searchParams.get('url')).toBe(url);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.evaluate(() => window.showShop('0x' + '0'.repeat(40) + '-5'));
  await expect(page.getByText('This item is no longer in this shop.')).toBeVisible();
  await expect(page.locator('.shop-tier')).toHaveCount(0);
});
