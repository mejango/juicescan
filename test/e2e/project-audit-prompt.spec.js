import { build } from 'esbuild';
import { expect, test } from '@playwright/test';

test('a signed-out supporter can copy a shareable project link and deployment-specific audit prompt', async ({ page }) => {
  const bundle = await build({
    stdin: { contents: "export { renderProjectDetail } from './src/discover.js'", resolveDir: process.cwd() },
    bundle: true, format: 'esm', write: false, define: { __BENDYSTRAW_API_KEY__: '""', __PINATA_JWT__: '""' },
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1') return route.abort();
    if (url.pathname.endsWith('/header.js')) return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
    if (url.pathname.endsWith('/index.html')) return route.fulfill({ contentType: 'text/html',
      body: '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><main></main>' });
    return route.continue();
  });
  await page.goto('/ipfs/bafytest/index.html?project=eth:7&private=omit#@old-handle/shop');
  await page.evaluate(async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
      if (window.rejectCopy) throw new Error('Clipboard denied');
      window.copiedText = text;
    } } });
    const { renderProjectDetail } = await import('./header.js');
    const project = { name: 'A sufficiently long project name on small screens', id: 7, chainId: 1,
      _urlChainId: 8453, _urlHandle: 'old-handle', idByChain: { 1: 7, 8453: 62 } };
    window.auditProject = project;
    const header = renderProjectDetail(project).querySelector('.project-detail-header');
    document.querySelector('main').append(header);
  });

  const button = page.getByRole('button', { name: 'Copy audit prompt' });
  await expect(button).toBeVisible();
  const logo = await page.locator('.detail-logo').boundingBox();
  const target = await button.boundingBox();
  const outline = await button.locator('span').boundingBox();
  expect(Math.abs(logo.y - outline.y)).toBeLessThanOrEqual(1);
  expect(target.x).toBeGreaterThan(logo.x + logo.width);
  expect(target.width).toBeGreaterThanOrEqual(44);
  expect(target.height).toBeGreaterThanOrEqual(44);
  expect(outline.height).toBeLessThan(target.height);
  await expect(button.locator('span')).toHaveCSS('border-top-width', '1px');
  await expect(button).toHaveCSS('font-size', '12px');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS('outline-style', 'solid');
  await page.evaluate(() => { window.rejectCopy = true; });
  await page.keyboard.press('Enter');
  const retry = page.getByRole('button', { name: 'Couldn’t copy' });
  await expect(retry).toBeVisible();
  await page.evaluate(() => { window.rejectCopy = false; });
  await retry.click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  const prompt = await page.evaluate(() => window.copiedText);
  expect(prompt.match(/https?:\/\/\S+/g)).toEqual([new URL('/ipfs/bafytest/index.html#base:62', page.url()).href]);
  expect(prompt).toContain('contract directory');
  expect(prompt).toContain('Revnet operator');
  await expect(button).toBeVisible();

  const share = page.getByRole('button', { name: 'Copy project link' });
  const shareTarget = await share.boundingBox();
  expect(shareTarget.width).toBeGreaterThanOrEqual(44);
  expect(shareTarget.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Tab');
  await expect(share).toBeFocused();
  await page.evaluate(() => { window.rejectCopy = true; window.copiedText = null; });
  await page.keyboard.press('Enter');
  await expect(retry).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBeNull();
  await page.evaluate(() => { window.rejectCopy = false; });
  await retry.click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBe('https://juicebox.center/inspect/8453/62');
  expect(new URL(page.url()).hash).toBe('#@old-handle/shop');
  await expect(share).toBeVisible();

  await page.evaluate(() => { delete window.auditProject.idByChain[8453]; window.copiedText = null; });
  await share.click();
  await expect(retry).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBeNull();
  await expect(share).toBeVisible();
  await button.click();
  await expect(retry).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBeNull();
});
