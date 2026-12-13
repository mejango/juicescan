import { build } from 'esbuild';
import { expect, test } from '@playwright/test';

const TX = '0x800fdd1fc97642daecbe56280bb18ea551fb96a5596945b561db47eb19ba5527';
let harness;
test('a feed row shares its own link from the icon beside its chip', async ({ page }) => {
  harness ??= build({ stdin: { contents: "export { renderActivityRow } from './src/discover.js';", resolveDir: process.cwd() },
    bundle: true, format: 'esm', write: false, define: { __BENDYSTRAW_API_KEY__: '""', __PINATA_JWT__: '""' } });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1') return route.abort();
    if (url.pathname.endsWith('/feed.js')) return route.fulfill({ contentType: 'text/javascript', body: (await harness).outputFiles[0].text });
    if (url.pathname.endsWith('/index.html')) return route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><main></main>' });
    return route.continue();
  });
  await page.goto('/ipfs/example/index.html#base:4');
  await page.evaluate(async ({ TX }) => {
    const { renderActivityRow } = await import('./feed.js');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
    const project = { name: 'Banny Network', id: 4, chainId: 8453, tokenSymbol: 'BAN' };
    const row = { type: 'pay', direction: 'in', baseAmount: '0.01 ETH', chainId: 8453, txHash: TX, timestamp: Math.floor(Date.now() / 1000),
      account: '0x' + '16'.repeat(20), action: 'paid into BAN', memo: 'gm', pay: {} };
    const purchase = { ...row, txHash: '0x' + 'ab'.repeat(32), memo: '',
      actionParts: ['paid into BAN', { text: 'minted item #2', nft: { tierId: 2, amountPaid: '0' } }] };
    document.querySelector('main').append(renderActivityRow(row, project, { share: true }), renderActivityRow(purchase, project, { share: true }));
  }, { TX });

  const share = page.getByRole('button', { name: 'Share 0.01 ETH in' });
  const chip = await page.locator('.activity-tag').first().boundingBox();
  const icon = await share.boundingBox();
  expect(icon.x).toBeGreaterThan(chip.x + chip.width);
  expect(Math.abs(icon.y + icon.height / 2 - chip.y - chip.height / 2)).toBeLessThanOrEqual(2);
  await share.click();
  const dialog = page.getByRole('dialog', { name: 'Share activity' });
  await expect(dialog.locator('.share-caption')).toContainText('Banny Network');
  await expect(dialog.locator('.pay-receipt-title')).toHaveText('0.01 ETH in');
  await expect(dialog.locator('.pay-receipt-sub').first()).toHaveText('By 0x1616...1616 “gm”');
  // No bought item and no note picture: no art, never the project's logo.
  await expect(dialog.locator('.share-item-art')).toHaveCount(0);
  const url = 'https://juicebox.center/inspect/8453/4?activity=8453:' + TX;
  const post = new URL(await dialog.getByRole('link', { name: 'Post on X' }).getAttribute('href'));
  expect(post.searchParams.get('text')).toBe('0.01 ETH in on Banny Network');
  expect(post.searchParams.get('url')).toBe(url);
  await dialog.getByRole('button', { name: 'Copy link' }).click();
  expect(await page.evaluate(() => window.copied)).toBe(url);

  await dialog.getByRole('button', { name: 'Close' }).click();

  // A purchase: "Bought" is its own small muted line above the item's name; the post still reads as one line.
  await page.getByRole('button', { name: 'Share Bought Item 2' }).click();
  const bought = page.getByRole('dialog', { name: 'Share activity' });
  const lead = bought.locator('.share-lead');
  const name = bought.locator('.pay-receipt-title');
  await expect(lead).toHaveText('Bought');
  await expect(name).toHaveText('Item 2');
  await expect(bought.locator('.pay-receipt-sub').first()).toHaveText('By 0x1616...1616 for 0.01 ETH');
  const leadBox = await lead.boundingBox(), nameBox = await name.boundingBox();
  expect(leadBox.y + leadBox.height).toBeLessThanOrEqual(nameBox.y + 1);
  await expect(lead).toHaveCSS('font-size', '12px');
  await expect(lead).toHaveCSS('color', await bought.locator('.share-caption .pay-receipt-label').first().evaluate(node => getComputedStyle(node).color));
  const boughtPost = new URL(await bought.getByRole('link', { name: 'Post on X' }).getAttribute('href'));
  expect(boughtPost.searchParams.get('text')).toBe('Bought Item 2 on Banny Network');
});
