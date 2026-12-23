import { describe, expect, it } from 'vitest';
import { ethAmount, relayrPaymentChains, requireRelayrFunds, shortfallLine, unaffordableRelayrPayments } from '../src/funds.js';

const ACCOUNT = '0x1111111111111111111111111111111111111111';
const ETH = 10n ** 18n;
// Balances by chain; a chain left out cannot be read.
const holding = balances => chainId => ({
  getBalance: async () => { if (!(chainId in balances)) throw new Error('RPC request failed'); return balances[chainId]; },
});

describe('funds', () => {
  it('writes amounts exactly, or rounded to three digits with a mark', () => {
    expect(ethAmount(10500000000000000n)).toBe('0.0105 ETH');
    expect(ethAmount(43912345678900000n)).toBe('~0.0439 ETH');
    expect(ethAmount(0n)).toBe('0 ETH');
  });

  it('pays on the destinations\' own family of chains', () => {
    expect(relayrPaymentChains([8453, 10])).toEqual([1, 8453, 42161, 10]);
    expect(relayrPaymentChains([84532])).toEqual([11155111, 84532, 421614, 11155420]);
    expect(relayrPaymentChains([1, 84532])).toEqual([]);
    expect(relayrPaymentChains([])).toEqual([]);
  });

  it('refuses a bundle no payment chain can cover, naming the largest balance', async () => {
    const some = holding({ 1: ETH / 100n, 8453: ETH / 50n, 42161: 0n, 10: 0n });
    await expect(requireRelayrFunds([1, 8453, 42161, 10], 42n * ETH / 1000n, ACCOUNT, some)).rejects.toThrow(
      'Not enough ETH. This needs more than 0.042 ETH on Ethereum, Base, Arbitrum, or Optimism, and this wallet\'s largest balance is 0.02 ETH on Base.');
    const none = holding({ 1: 0n, 8453: 0n, 42161: 0n, 10: 0n });
    await expect(requireRelayrFunds([8453], 0n, ACCOUNT, none)).rejects.toThrow(
      'No ETH to pay with. Add ETH on Ethereum, Base, Arbitrum, or Optimism, then try again.');
  });

  it('refuses nothing it cannot know', async () => {
    const enough = holding({ 1: 0n, 8453: ETH, 42161: 0n, 10: 0n });
    await expect(requireRelayrFunds([1, 8453], ETH / 2n, ACCOUNT, enough)).resolves.toBeUndefined();
    await expect(requireRelayrFunds([1, 8453], ETH, ACCOUNT, holding({ 1: 0n, 8453: 0n, 42161: 0n }))).resolves.toBeUndefined();
    await expect(requireRelayrFunds([1, 84532], ETH, ACCOUNT, holding({}))).resolves.toBeUndefined();
    await expect(requireRelayrFunds([1], ETH, null, holding({ 1: 0n }))).resolves.toBeUndefined();
    await expect(requireRelayrFunds([1], 0n, ACCOUNT, () => ({ getBalance: async () => '0x0' }))).resolves.toBeUndefined();
  });

  it('names a shortfall on one chain', async () => {
    const client = holding({ 8453: ETH / 50n });
    await expect(shortfallLine(8453, ACCOUNT, ETH / 2n, 'This sends', client)).resolves.toBe(
      'Not enough ETH on Base. This sends 0.5 ETH and this wallet holds 0.02 ETH.');
    await expect(shortfallLine(8453, ACCOUNT, ETH / 50n + 10n ** 12n, 'The payment is', client)).resolves.toBe(
      'Not enough ETH on Base. The payment is 0.020001 ETH and this wallet holds 0.02 ETH.');
    await expect(shortfallLine(8453, ACCOUNT, ETH / 50n, 'This sends', client)).resolves.toBeNull();
    await expect(shortfallLine(8453, ACCOUNT, 0n, 'This sends', client)).resolves.toBeNull();
    await expect(shortfallLine(8453, null, ETH, 'This sends', client)).resolves.toBeNull();
    await expect(shortfallLine(1, ACCOUNT, ETH, 'This sends', client)).resolves.toBeNull();
  });

  it('lists the quoted chains a wallet cannot pay on, and says so when that is all of them', async () => {
    const options = [{ chain: 8453, amount: String(ETH / 100n) }, { chain: 1, amount: String(ETH / 20n) }, { chain: 10, amount: '1' }];
    const some = await unaffordableRelayrPayments(options, ACCOUNT, holding({ 8453: ETH / 50n, 1: ETH / 50n }));
    expect([...some.short]).toEqual([1]); expect(some.line).toBeNull();
    const all = await unaffordableRelayrPayments(options, ACCOUNT, holding({ 8453: 5n, 1: 7n, 10: 0n }));
    expect([...all.short]).toEqual([8453, 1, 10]);
    expect(all.line).toBe('Not enough ETH to pay. The lowest cost is 0.000000000000000001 ETH on Optimism, and this wallet\'s largest balance is 0.000000000000000007 ETH on Ethereum. Add ETH, then try again.');
    expect(await unaffordableRelayrPayments(options, null, holding({}))).toEqual({ short: new Set(), line: null });
    expect(await unaffordableRelayrPayments([], ACCOUNT, holding({}))).toEqual({ short: new Set(), line: null });
  });
});
