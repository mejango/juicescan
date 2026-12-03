import { describe, expect, it, vi } from 'vitest';
import { usdcByChain } from '../src/chain.js';
import { accountingTokenDisplayLabel, fetchAccountingTokenUsdPrice } from '../src/discover.js';

const TOKEN = '0x1111111111111111111111111111111111111111';

describe('accounting-token display labels', () => {
  it('prefers a sanitized symbol, then the token name', () => {
    expect(accountingTokenDisplayLabel('  WIN\u0000  ', 'Winner Token', TOKEN)).toBe('WIN');
    expect(accountingTokenDisplayLabel('', 'Winner Token', TOKEN)).toBe('Winner Token');
  });

  it('retains a recognizable address fallback when metadata is unavailable', () => {
    const label = accountingTokenDisplayLabel('', '', TOKEN);
    expect(label).toContain('0x1111');
    expect(label.endsWith('1111')).toBe(true);
  });
});


const priceRead = vi.hoisted(() => vi.fn());
vi.mock('../src/component-base.js', async original => ({
  ...await original(),
  createPublicClientForChain: () => ({ readContract: priceRead }),
}));

it('scopes a missing-oracle USDC fallback to the verified asset even with a shared currency and ticker', async () => {
  priceRead.mockResolvedValue(0n);
  const quote = token => fetchAccountingTokenUsdPrice(1, 7n, { token, currency: 19n, symbol: 'USDC', decimals: 6 });
  expect(await Promise.all([quote(usdcByChain()[1]), quote(TOKEN)])).toEqual([10n ** 18n, null]);
  priceRead.mockResolvedValue(2n * 10n ** 18n);
  expect(await quote(TOKEN)).toBe(2n * 10n ** 18n);
});
