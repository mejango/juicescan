import { describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ prepareUserPay: vi.fn() }));
vi.mock('../src/pay-prepare.js', async importOriginal => ({ ...await importOriginal(), prepareUserPay: h.prepareUserPay }));
import { createHookMetadata } from '../src/hook-metadata.js';
import { buildUserPayMetadata, PAY_QUOTE_FAILED_MESSAGE, PAY_SWAP_QUOTE_FAILED_MESSAGE, PaySwapQuoteFailedError } from '../src/pay-prepare.js';
import { addToHookMetadata } from '../src/discover.js';
import { prepareCardPay } from '../src/pay-preview.js';

const terminal = '0x1111111111111111111111111111111111111111';
const token = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

describe('pay card payment preparation', () => {
  it('sends prepareUserPay its tiers and slippage, and keeps its metadata and minimum', async () => {
    h.prepareUserPay.mockResolvedValueOnce({
      metadata: '0xabcd',
      preview: { beneficiaryTokenCount: 990n, reservedTokenCount: 0n },
      minReturnedTokens: 980n, minimumBasis: 'buyback',
    });
    const prepared = await prepareCardPay({
      chainId: 8453, terminal, projectId: 6n, token, amount: 25_000_000n, beneficiary: undefined,
      shop: { hook: '0x2222222222222222222222222222222222222222', idTarget: '0x3333333333333333333333333333333333333333' },
      tierIds: [4, 4], slippageBps: 100,
    });
    const args = h.prepareUserPay.mock.lastCall[1];
    expect(args).toMatchObject({ chainId: 8453, terminal, projectId: 6n, token, amount: 25_000_000n, slippageBps: 100n });
    expect(args.beneficiary).toBe('0x000000000000000000000000000000000000dEaD');
    expect(args.tiers).toEqual({ metadataIdTarget: '0x3333333333333333333333333333333333333333', tierIdsToMint: [4n, 4n], allowOverspending: true });
    expect(prepared).toEqual({ received: 990n, reserved: 0n, minReturnedTokens: 980n, minimumBasis: 'buyback', metadata: '0xabcd' });
  });

  it("leaves the SDK's 1% tolerance in place when the caller names none", async () => {
    h.prepareUserPay.mockResolvedValueOnce({ metadata: '0x', preview: { beneficiaryTokenCount: 1n, reservedTokenCount: 0n }, minReturnedTokens: 1n });
    await prepareCardPay({ chainId: 8453, terminal, projectId: 6n, token, amount: 1n });
    expect(h.prepareUserPay.mock.lastCall[1].slippageBps).toBe(100n);
  });

  it('reads a reverting preview as unavailable and sends no tiers for a plain payment', async () => {
    h.prepareUserPay.mockRejectedValueOnce(new Error('JBPrices_PriceFeedNotFound'));
    const prepared = await prepareCardPay({ chainId: 8453, terminal, projectId: 6n, token, amount: 1n, beneficiary: terminal, shop: null, tierIds: [], slippageBps: 100 });
    expect(h.prepareUserPay.mock.lastCall[1].tiers).toBeUndefined();
    expect(prepared.unavailable).toBe(true);
    expect(prepared.received).toBeNull();
    expect(prepared.metadata).toBeUndefined();
  });

  it('reads a failed swap quote as unavailable with a retry, never as a payable minimum', async () => {
    h.prepareUserPay.mockRejectedValueOnce(new Error(PAY_SWAP_QUOTE_FAILED_MESSAGE));
    const prepared = await prepareCardPay({ chainId: 8453, terminal, projectId: 6n, token, amount: 1n });
    expect(prepared).toEqual({ received: null, reserved: null, unavailable: true, reason: PAY_SWAP_QUOTE_FAILED_MESSAGE, explained: true, retry: true });
  });

  it('reads the SDK-shaped swap refusal as unavailable with a retry', async () => {
    h.prepareUserPay.mockRejectedValueOnce(new PaySwapQuoteFailedError(new Error('socket hang up')));
    const prepared = await prepareCardPay({ chainId: 8453, terminal, projectId: 6n, token, amount: 1n });
    expect(prepared).toEqual({ received: null, reserved: null, unavailable: true, reason: PAY_SWAP_QUOTE_FAILED_MESSAGE, explained: true, retry: true });
  });

  it('keeps a payable fallback minimum and says only the market price could not be loaded', async () => {
    h.prepareUserPay.mockResolvedValueOnce({ metadata: '0x01', preview: { beneficiaryTokenCount: 9n, reservedTokenCount: 1n }, minReturnedTokens: 8n, quoteFailed: true });
    const prepared = await prepareCardPay({ chainId: 8453, terminal, projectId: 6n, token, amount: 1n });
    expect(prepared).toEqual({ received: 9n, reserved: 1n, minReturnedTokens: 8n, metadata: '0x01', quoteFailed: true, reason: PAY_QUOTE_FAILED_MESSAGE });
    h.prepareUserPay.mockResolvedValueOnce({ metadata: '0x01', preview: { beneficiaryTokenCount: 9n, reservedTokenCount: 1n }, minReturnedTokens: 8n });
    expect(await prepareCardPay({ chainId: 8453, terminal, projectId: 6n, token, amount: 1n })).toEqual({ received: 9n, reserved: 1n, minReturnedTokens: 8n, metadata: '0x01' });
  });

  it('adds the router Permit2 allowance next to the buyback quote and 721 tiers', () => {
    const tiers = { metadataIdTarget: '0x3333333333333333333333333333333333333333', tierIdsToMint: [1n] };
    const base = buildUserPayMetadata({ chainId: 8453, tiers, minimumSwapAmountOut: 5n });
    const permit = '0x' + '11'.repeat(32) + '22'.repeat(40);
    const id = '0xdeadbeef';
    const ids = ['0x' + base.slice(66, 74), '0x' + base.slice(76, 84)];
    const both = addToHookMetadata(base, id, permit);
    expect(addToHookMetadata(createHookMetadata(ids, ['0x01', '0x02']), id, permit)).toBe(createHookMetadata(ids.concat(id), ['0x01', '0x02', permit]));
    expect(addToHookMetadata('0x', id, permit)).toBe(createHookMetadata([id], [permit]));
    // The reserved word is kept, alone or ahead of entries, as JBMetadataResolver.addToMetadata keeps it.
    const reserved = 'ab'.repeat(32);
    expect(addToHookMetadata('0x' + reserved, id, permit)).toBe('0x' + reserved + createHookMetadata([id], [permit]).slice(66));
    // A payload cut mid-word, an offset past the end and one into the table are refused, never padded into shape.
    const good = createHookMetadata([ids[0]], ['0x' + '00'.repeat(31) + '01']);
    for (const bad of [good.slice(0, -2), good.slice(0, 2 + 64 + 20), '0x' + '0'.repeat(64) + (ids[0].slice(2) + '09').padEnd(64, '0') + '0'.repeat(64), '0x' + '0'.repeat(64) + (ids[0].slice(2) + '01').padEnd(64, '0') + '0'.repeat(64)]) {
      expect(() => addToHookMetadata(bad, id, permit)).toThrow('not well-formed');
    }
    // The original entries survive byte for byte.
    expect(both.includes(base.slice(2 + 64 * 2))).toBe(true);
  });
});
