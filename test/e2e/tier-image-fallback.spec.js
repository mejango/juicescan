import * as esbuild from 'esbuild';
import { expect, test } from '@playwright/test';
let harness;
async function source() {
  if (!harness) harness = esbuild.build({ stdin: { contents: "import { renderTierMediaInto } from './src/discover.js'; window.renderMedia = renderTierMediaInto;", resolveDir: process.cwd() }, bundle: true, format: 'esm', write: false, define: { __BENDYSTRAW_API_KEY__: '\"\"', __PINATA_JWT__: '\"\"' } }).then(result => result.outputFiles[0].text);
  return harness;
}
test('malformed creator artwork falls back without rewriting it or breaking valid images', async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  let available = false;
  await page.route('**/recoverable-art.svg', route => route.fulfill(available
    ? { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>' }
    : { status: 503 }));
  await page.route('**/image-fallback-harness.js', async route => route.fulfill({ contentType: 'text/javascript', body: await source() }));
  await page.goto('/index.html#learn');
  await page.addScriptTag({ url: '/image-fallback-harness.js', type: 'module' });
  await page.evaluate(() => {
    const main = document.querySelector('main'); main.replaceChildren();
    // Same malformed XML shape as recorded Defifa tier2: an entity split between text nodes.
    const broken = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg"><text>&</text><text>lt;</text></svg>');
    const valid = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150"><rect width="150" height="150" fill="blue"/></svg>');
    for (const mode of ['preview', 'full', 'detail']) {
      const box = document.createElement('div'); box.dataset.mode = mode; main.append(box);
      window.renderMedia(box, { image: mode === 'preview' ? '/recoverable-art.svg' : broken }, 'Blue Team', mode);
    }
    const selected = document.createElement('span'); selected.className = 'paybox-nft-thumb'; main.append(selected);
    window.renderMedia(selected, { image: broken }, 'A long selected NFT name', 'thumb');
    const label = document.createElement('span'); label.className = 'paybox-nft-label'; label.textContent = 'A long selected NFT name'; main.append(label);
    const good = document.createElement('div'); good.dataset.mode = 'valid'; main.append(good);
    window.renderMedia(good, { image: valid }, 'Orange Team', 'thumb');
  });
  for (const mode of ['preview', 'full', 'detail']) {
    await expect(page.locator(`[data-mode="${mode}"] button`)).toHaveText('Retry image');
    await expect(page.locator(`[data-mode="${mode}"] img`)).toHaveCount(0);
  }
  available = true;
  await page.locator('[data-mode="preview"] button').click();
  await expect.poll(() => page.locator('[data-mode="preview"] img').evaluate(image => image.naturalWidth)).toBe(40);
  await expect(page.locator('.paybox-nft-thumb .shop-tier-ph')).toHaveText('A long selected NFT name');
  await expect(page.locator('.paybox-nft-label')).toHaveText('A long selected NFT name');
  expect(await page.locator('.paybox-nft-thumb .shop-tier-ph').evaluate(node => ({ whiteSpace: getComputedStyle(node).whiteSpace, height: node.getBoundingClientRect().height, scrollHeight: node.scrollHeight }))).toMatchObject({ whiteSpace: 'nowrap' });
  expect(await page.locator('.paybox-nft-thumb .shop-tier-ph').evaluate(node => node.scrollHeight)).toBeLessThanOrEqual(34);
  await expect.poll(() => page.locator('[data-mode="valid"] img').evaluate(image => image.naturalWidth)).toBe(150);
});
