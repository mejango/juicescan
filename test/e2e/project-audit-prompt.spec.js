import { build } from 'esbuild';
import { expect, test } from '@playwright/test';

test('a signed-out supporter can copy a shareable project link and deployment-specific audit prompt', async ({ page }) => {
  const bundle = await build({
    stdin: { contents: "export { renderProjectDetail, renderAboutCard } from './src/discover.js'", resolveDir: process.cwd() },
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
    const { renderProjectDetail, renderAboutCard } = await import('./header.js');
    const project = { name: 'A sufficiently long project name on small screens', id: 7, chainId: 1,
      _urlChainId: 8453, _urlHandle: 'old-handle', idByChain: { 1: 7, 8453: 62 } };
    window.auditProject = project;
    const header = renderProjectDetail(project).querySelector('.project-detail-header');
    document.querySelector('main').append(header, renderAboutCard(project));
  });

  // Share is the header's only action, a link icon at its top right.
  const header = page.locator('.project-detail-header');
  await expect(header.getByRole('button')).toHaveCount(1);
  const share = header.getByRole('button', { name: 'Share', exact: true });
  await expect(share.locator('svg')).toBeVisible();
  const logo = await page.locator('.detail-logo').boundingBox();
  const shareTarget = await share.boundingBox();
  const headerBox = await header.boundingBox();
  expect(shareTarget.x).toBeGreaterThan(logo.x + logo.width);
  expect(Math.abs(headerBox.x + headerBox.width - shareTarget.x - shareTarget.width)).toBeLessThanOrEqual(1);
  expect(shareTarget.width).toBeGreaterThanOrEqual(44);
  expect(shareTarget.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.keyboard.press('Tab');
  await expect(share).toBeFocused();
  await expect(share).toHaveCSS('outline-style', 'solid');
  await page.evaluate(() => { window.rejectCopy = true; });
  await page.keyboard.press('Enter');
  const retry = page.getByRole('button', { name: 'Couldn’t copy' });
  await expect(retry).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBeUndefined();
  await page.evaluate(() => { window.rejectCopy = false; });
  await retry.click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBe('https://juicebox.center/inspect/8453/62');
  expect(new URL(page.url()).hash).toBe('#@old-handle/shop');
  await expect(share).toBeVisible();

  // The audit prompt sits at the About title's right, styled like a section's "See all"; About shows with nothing written.
  const about = page.locator('.detail-about-card');
  await expect(about.getByText('Nothing written yet', { exact: true })).toBeVisible();
  const button = about.getByRole('button', { name: 'Copy audit prompt' });
  await expect(button).toBeVisible();
  const placement = await button.evaluate(node => {
    const action = node.getBoundingClientRect(), row = node.parentElement.getBoundingClientRect();
    return { rightInset: row.right - action.right };
  });
  expect(Math.abs(placement.rightInset)).toBeLessThanOrEqual(1);
  await expect(button).toHaveCSS('font-size', '11px');
  await expect(button).toHaveCSS('color', await share.evaluate(node => getComputedStyle(node).color));

  await page.evaluate(() => { window.copiedText = null; });
  await button.click();
  await expect(about.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  const prompt = await page.evaluate(() => window.copiedText);
  expect(prompt.match(/https?:\/\/\S+/g)).toEqual([new URL('/ipfs/bafytest/index.html#base:62', page.url()).href]);
  expect(prompt).toContain('contract directory');
  expect(prompt).toContain('Revnet operator');

  await page.evaluate(() => { delete window.auditProject.idByChain[8453]; window.copiedText = null; });
  await expect(share).toBeVisible();
  await share.click();
  await expect(header.getByRole('button', { name: 'Couldn’t copy' })).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBeNull();
  await expect(button).toBeVisible();
  await button.click();
  await expect(about.getByRole('button', { name: 'Couldn’t copy' })).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBeNull();
});
