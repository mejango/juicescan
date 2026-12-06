import * as esbuild from 'esbuild';
import { expect, test } from '@playwright/test';
const longName = 'A long selected NFT name ' + 'W'.repeat(60);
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
  await page.evaluate(longName => {
    const main = document.querySelector('main'); main.replaceChildren();
    // Same malformed XML shape as recorded Defifa tier2: an entity split between text nodes.
    const broken = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg"><text>&</text><text>lt;</text></svg>');
    const valid = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150"><rect width="150" height="150" fill="blue"/></svg>');
    for (const mode of ['preview', 'full', 'detail']) {
      const box = document.createElement('div'); box.dataset.mode = mode; main.append(box);
      window.renderMedia(box, { image: mode === 'preview' ? 'https://art.example/recoverable-art.svg' : broken }, 'Blue Team', mode);
    }
    // Both checkout row types in a narrow card: missing art in the selected row, real art in the suggested one.
    const card = document.createElement('div'); card.style.width = '220px'; main.append(card);
    const selectedRow = document.createElement('div'); selectedRow.className = 'paybox-nft-row'; card.append(selectedRow);
    const selected = document.createElement('span'); selected.className = 'paybox-nft-thumb'; selectedRow.append(selected);
    window.renderMedia(selected, { image: broken }, longName, 'thumb');
    // The name with its unit price below, as both row types render it.
    const withPrice = (name, price) => {
      const box = document.createElement('span'); box.className = 'paybox-nft-text';
      const unit = document.createElement('span'); unit.className = 'paybox-nft-unit'; unit.textContent = price;
      box.append(name, unit); return box;
    };
    const label = document.createElement('span'); label.className = 'paybox-nft-label'; label.textContent = longName; selectedRow.append(withPrice(label, '0.03 ETH'));
    const suggestedRow = document.createElement('div'); suggestedRow.className = 'paybox-suggestion-item'; card.append(suggestedRow);
    const good = document.createElement('span'); good.className = 'paybox-nft-thumb'; good.dataset.mode = 'valid';
    const suggestedLabel = document.createElement('span'); suggestedLabel.textContent = '2 × ' + longName;
    const add = document.createElement('button'); add.className = 'paybox-shop-all paybox-suggestion-add'; add.textContent = 'Add';
    suggestedRow.append(good, withPrice(suggestedLabel, '0.03 ETH each'), add);
    window.renderMedia(good, { image: valid }, 'Orange Team', 'thumb');
  }, longName);
  for (const mode of ['preview', 'full', 'detail']) {
    await expect(page.locator(`[data-mode="${mode}"] button`)).toHaveText('Retry image');
    await expect(page.locator(`[data-mode="${mode}"] img`)).toHaveCount(0);
  }
  available = true;
  await page.locator('[data-mode="preview"] button').click();
  await expect.poll(() => page.locator('[data-mode="preview"] img').evaluate(image => image.naturalWidth)).toBe(40);
  await expect(page.locator('.paybox-nft-thumb .shop-tier-ph')).toHaveText(longName);
  await expect(page.locator('.paybox-nft-label')).toHaveText(longName);
  const fallback = page.locator('.paybox-nft-thumb .shop-tier-ph');
  await expect(fallback).toHaveCSS('white-space', 'nowrap');
  expect(await fallback.evaluate(node => node.scrollHeight <= node.parentElement.clientHeight)).toBe(true);
  const image = page.locator('[data-mode="valid"] img');
  await expect.poll(() => image.evaluate(node => node.naturalWidth)).toBe(150);
  const size = page.viewportSize().width >= 640 ? 64 : 56;
  const frames = page.locator('.paybox-nft-thumb');
  await expect(frames).toHaveCount(2);
  for (const frame of await frames.all()) {
    expect(await frame.boundingBox()).toMatchObject({ width: size, height: size });
    await expect(frame).toHaveCSS('border-width', '1px');
    await expect(frame).toHaveCSS('border-style', 'solid');
  }
  expect(await image.boundingBox()).toMatchObject({ width: size - 2, height: size - 2 });
  // A name with no break opportunity wraps inside both row types; the Add control stays inside and centered on the thumbnail.
  for (const row of ['.paybox-nft-row', '.paybox-suggestion-item']) {
    expect(await page.locator(row).evaluate(node => {
      const right = node.getBoundingClientRect().right;
      return node.scrollWidth <= node.clientWidth && [...node.children].every(child => child.getBoundingClientRect().right <= right + 0.5);
    }), row).toBe(true);
    // The unit price sits under the wrapped name, in smaller text.
    expect(await page.locator(row).evaluate(node => {
      const name = node.querySelector('.paybox-nft-text').firstElementChild, unit = node.querySelector('.paybox-nft-unit');
      return unit.getBoundingClientRect().top >= name.getBoundingClientRect().bottom - 0.5
        && parseFloat(getComputedStyle(unit).fontSize) < parseFloat(getComputedStyle(name).fontSize);
    }), row + ' unit price').toBe(true);
  }
  expect(await page.locator('.paybox-suggestion-item').evaluate(node => {
    const middle = child => { const box = child.getBoundingClientRect(); return box.top + box.height / 2; };
    return Math.abs(middle(node.querySelector('.paybox-nft-thumb')) - middle(node.querySelector('button')));
  })).toBeLessThan(1);
});
