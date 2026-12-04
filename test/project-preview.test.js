import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  formatPreviewBalance,
  injectProjectPreviewMeta,
  parseProjectReference,
  projectPreviewSlogan,
} from '../src/project-preview-server.mjs';

describe('project link previews', () => {
  it('parses supported project share references', () => {
    expect(parseProjectReference('base:6')).toMatchObject({
      chainId: 8453,
      projectId: 6,
      key: 'base:6',
      network: 'mainnet',
    });
    expect(parseProjectReference('basesep:6')).toMatchObject({
      chainId: 84532,
      network: 'testnet',
    });
    expect(parseProjectReference('base:0')).toBeNull();
    expect(parseProjectReference('base:6/owners')).toBeNull();
  });

  it('keeps different accounting tokens separate', () => {
    const ETH = '0x000000000000000000000000000000000000eeee';
    expect(
      formatPreviewBalance([
        { chainId: 8453, projectTokenBalances: { items: [
          { token: ETH, balance: '1500000000000000000', decimals: 18, tokenSymbol: 'ETH' },
          { token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', balance: '0', decimals: 6, tokenSymbol: 'USDC' },
        ] } },
        { chainId: 10, projectTokenBalances: { items: [{ token: '0x0b2c639c533813f4aa9d7837caf62653d097ff85', balance: '2500000', decimals: 6, tokenSymbol: null }] } },
      ]),
    ).toBe('1.5 ETH + 2.5 USDC');
    expect(formatPreviewBalance([
      { chainId: 1, projectTokenBalances: { items: [{ token: ETH, balance: '0', decimals: 18, tokenSymbol: 'ETH' }, { token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', balance: '1', decimals: 6, tokenSymbol: 'USDC' }] } },
    ])).toBe('0 USDC');
    expect(formatPreviewBalance([{ chainId: 1, projectTokenBalances: { items: [{ token: ETH, balance: '0', decimals: 18, tokenSymbol: 'ETH' }] } }])).toBe('0 ETH');
    expect(formatPreviewBalance([{ balance: '1', decimals: 18, tokenSymbol: 'ETH' }])).toBe('Unavailable');
  });

  it('never merges lookalike tokens and counts unnamed ones in USD', () => {
    const lookalikes = [{ chainId: 8453, projectTokenBalances: { items: [
      { token: '0x1111111111111111111111111111111111111111', balance: '1000000', decimals: 6, tokenSymbol: 'USD' },
      { token: '0x2222222222222222222222222222222222222222', balance: '9000000', decimals: 6, tokenSymbol: 'USD' },
    ] } }];
    expect(formatPreviewBalance(lookalikes)).toBe('1 USD + 9 USD');
    expect(formatPreviewBalance([{ chainId: 8453, projectTokenBalances: { items: [
      { token: '0x000000000000000000000000000000000000eeee', balance: '0', decimals: 18, tokenSymbol: 'ETH' },
      { token: '0x3333333333333333333333333333333333333333', balance: '7', decimals: null, tokenSymbol: null, balanceUsd: '5000000000000000000' },
    ] } }])).toBe('$5.00');
  });

  it('separates identical custom addresses on different chains', () => {
    const token = '0x1111111111111111111111111111111111111111';
    expect(formatPreviewBalance([1, 10].map((chainId, index) => ({ chainId, projectTokenBalances: { items: [{ token, tokenSymbol: 'XYZ', decimals: 0, balance: String(index + 1) }] } })))).toBe('1 XYZ + 2 XYZ');
  });

  it('keeps absent, failed and incomplete balance reads unavailable', () => {
    const token = '0x000000000000000000000000000000000000eeee';
    const known = { chainId: 1, projectTokenBalances: { items: [{ token, tokenSymbol: 'ETH', decimals: 18, balance: '1000000000000000000' }] } };
    expect(formatPreviewBalance([known, { chainId: 10 }])).toBe('Unavailable');
    expect(formatPreviewBalance([{ ...known, projectTokenBalances: { items: [{ token, tokenSymbol: 'ETH', decimals: 18, balance: null }] } }])).toBe('Unavailable');
    expect(formatPreviewBalance([{ ...known, projectTokenBalances: { items: [{ token, tokenSymbol: 'ETH', decimals: 18, balance: 'failed' }] } }])).toBe('Unavailable');
    expect(formatPreviewBalance([{ ...known, projectTokenBalances: { items: [{ token: '0x1111111111111111111111111111111111111111', balance: '1', decimals: null, balanceUsd: null }] } }])).toBe('Unavailable');
  });

  it('uses a plain-text description when a project has no tagline', () => {
    expect(projectPreviewSlogan(null, '<p>Join our <b>creative</b> mission.</p>')).toBe(
      'Join our creative mission.',
    );
  });

  const shell = readFileSync('src/index.html', 'utf8');
  const page = html => new DOMParser().parseFromString(html, 'text/html');

  it('uses the branded 1200 by 630 PNG and absolute home route in both card formats', async () => {
    const doc = page(shell);
    expect(doc.querySelector('[property="og:url"]').content).toBe('https://juicebox.center/inspect');
    for (const selector of ['[property="og:image"]', '[name="twitter:image"]']) {
      expect(doc.querySelector(selector).content).toBe('https://juicebox.center/inspect/card.png');
    }
    expect(await sharp('src/juicescan-card.png').metadata()).toMatchObject({ format: 'png', width: 1200, height: 630 });
  });

  it('gives legacy project pages the canonical Center image and one escaped, accurate set of tags', () => {
    const reference = parseProjectReference('base:6');
    const name = `A & B "$' <peaches>"`;
    const html = injectProjectPreviewMeta(shell, reference, { name, tagline: 'Fund the arts.', balance: '4 USDC', paymentsCount: 12 });
    const doc = page(html);
    const url = 'https://juicebox.center/inspect/8453/6';
    expect(doc.title).toBe(name + ' | Juicescan');
    expect(doc.querySelectorAll('[property="og:title"]')).toHaveLength(1);
    expect(doc.querySelector('[property="og:title"]').content).toBe(doc.title);
    expect(doc.querySelector('[property="og:url"]').content).toBe(url);
    expect(doc.querySelector('[property="og:description"]').content).toContain('Balance 4 USDC, 12 payments');
    expect(doc.querySelector('[name="twitter:image"]').content).toBe(url + '/card.png');
    expect(doc.querySelector('[property="og:image"]').content).toBe(url + '/card.png');
    expect(doc.querySelector('[name="twitter:image:alt"]').content).toContain(name);
    expect(doc.querySelectorAll('[data-default-preview]')).toHaveLength(0);
  });

  it('keeps the exact project identity when metadata is unavailable', () => {
    const doc = page(injectProjectPreviewMeta(shell, parseProjectReference('basesep:91'), null));
    expect(doc.title).toContain('Project #91');
    expect(doc.querySelector('[property="og:image"]').content).toBe('https://juicebox.center/inspect/84532/91/card.png');
    expect(doc.querySelector('[name="description"]').content).not.toMatch(/payments|balance/i);
  });
});
