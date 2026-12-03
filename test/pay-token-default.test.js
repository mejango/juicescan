// Regression for the fund-loss desync (project 8 / Breadfruit): a USDC-accounting project showed USDC in the
// pay dropdown but built the tx with native ETH (paying 1 ETH instead of 1 USDC). After the on-chain accounting
// refine resolves the real token list, the default token must be the project's accounting token (list[0]) unless
// the USER explicitly picked one — the native-ETH sync default must never shadow it.
import { describe, it, expect } from 'vitest';
import { chooseRefinedPayToken } from '../src/discover.js';
import { getChainTokens } from '../src/chain.js';

const NATIVE = '0x000000000000000000000000000000000000eeee';
const usdc = { address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', symbol: 'USDC', decimals: 6, viaRouter: false };
const ethDirect = { address: NATIVE, symbol: 'ETH', decimals: 18, viaRouter: false };
const ethRouter = { address: NATIVE, symbol: 'ETH', decimals: 18, viaRouter: true };
const usdcRouter = { address: usdc.address, symbol: 'USDC', decimals: 6, viaRouter: true };

describe('chooseRefinedPayToken — pay-token desync guard', () => {
  it('THE BUG: untouched, project accepts USDC+ETH directly → defaults to USDC (list[0]), not the native sync-default', () => {
    // currentToken is the initial native sync-default; the refined list puts USDC first (the accounting token).
    const chosen = chooseRefinedPayToken([usdc, ethDirect], ethDirect, /*tokenTouched*/ false);
    expect(chosen).toBe(usdc);
    expect(chosen.decimals).toBe(6); // 6 decimals → amount parsed as 1e6, not 1e18
    expect(chosen.viaRouter).toBe(false);
  });

  it('untouched always returns list[0], whatever the current token is', () => {
    expect(chooseRefinedPayToken([usdc, ethDirect], usdc, false)).toBe(usdc);
    expect(chooseRefinedPayToken([ethDirect, usdc], ethDirect, false)).toBe(ethDirect);
    expect(chooseRefinedPayToken([ethDirect, usdc], usdc, false)).toBe(ethDirect);
  });

  it('touched: preserves the user-picked token across the refine', () => {
    expect(chooseRefinedPayToken([usdc, ethDirect], ethDirect, true)).toBe(ethDirect); // user picked ETH
    expect(chooseRefinedPayToken([usdc, ethDirect], usdc, true)).toBe(usdc);
  });

  it('requires another selection when the picked token is gone', () => {
    const stale = { address: '0xdeadbeef', symbol: 'X', decimals: 18, viaRouter: false };
    expect(chooseRefinedPayToken([usdc, ethDirect], stale, true)).toBeNull();
  });

  it('viaRouter disambiguates same-address tokens (direct vs swap-via-router)', () => {
    expect(chooseRefinedPayToken([usdcRouter, ethRouter], ethDirect, true)).toBeNull();
    // user picked native-via-router and it's present → preserved.
    expect(chooseRefinedPayToken([usdc, ethRouter], ethRouter, true)).toBe(ethRouter);
  });

  it('empty / null list → null', () => {
    expect(chooseRefinedPayToken([], ethDirect, false)).toBe(null);
    expect(chooseRefinedPayToken(null, ethDirect, true)).toBe(null);
  });
});

describe('canonical testnet USDC catalog', () => {
  it('includes 6-decimal USDC on every supported testnet used by create/pay/payout forms', () => {
    [11155111, 11155420, 84532, 421614].forEach((chainId) => {
      const token = getChainTokens(chainId).find((candidate) => candidate.symbol === 'USDC');
      expect(token, `missing USDC on ${chainId}`).toBeTruthy();
      expect(token.decimals).toBe(6);
    });
  });
});

import { payTokenCarriedAcrossChains, payTokenLabels } from '../src/discover.js';
import { equivalentTokenAddress, usdcByChain } from '../src/chain.js';
describe('payTokenCarriedAcrossChains: typed digits stay with their verified asset', () => {
  const ETH = 1, BASE = 8453;
  const usdcEth = { address: usdcByChain()[ETH], symbol: 'USDC', viaRouter: false };
  const usdcBase = { address: usdcByChain()[BASE], symbol: 'USDC', viaRouter: false };
  const usdcBaseRouter = { address: usdcByChain()[BASE], symbol: 'USDC', viaRouter: true };
  const fakeUsdc = { address: '0x' + 'b1'.repeat(20), symbol: 'USDC', viaRouter: false };
  const eth = { address: '0x000000000000000000000000000000000000EEEe', symbol: 'ETH', viaRouter: false };
  it('follows canonical USDC to the new chain although its address differs', () => {
    expect(usdcEth.address).not.toBe(usdcBase.address);
    expect(payTokenCarriedAcrossChains([eth, usdcBase], usdcEth, ETH, BASE)).toBe(usdcBase);
    expect(payTokenCarriedAcrossChains([usdcBase, eth], eth, ETH, BASE)).toBe(eth);
  });
  it('never follows a ticker: a token that only shares the symbol is not the same asset', () => {
    expect(payTokenCarriedAcrossChains([eth, fakeUsdc], usdcEth, ETH, BASE)).toBeNull();
    expect(payTokenCarriedAcrossChains([eth, usdcBase], fakeUsdc, ETH, BASE)).toBeNull();
    expect(equivalentTokenAddress(fakeUsdc.address, ETH, BASE)).toBeNull();
  });
  it('keeps the exact address on the same chain, whatever the token', () => {
    expect(equivalentTokenAddress(fakeUsdc.address, BASE, BASE)).toBe(fakeUsdc.address);
  });
  it('never carries test funds into a real payment', () => {
    expect(equivalentTokenAddress(eth.address, 84532, BASE)).toBeNull();
    expect(equivalentTokenAddress(usdcByChain()[84532], 84532, BASE)).toBeNull();
  });
  it('preserves the route as well as the asset', () => {
    expect(payTokenCarriedAcrossChains([usdcBaseRouter, usdcBase], usdcEth, ETH, BASE)).toBe(usdcBase);
    expect(payTokenCarriedAcrossChains([eth, usdcBaseRouter], usdcEth, ETH, BASE)).toBeNull();
  });
  it('returns null when the new chain does not take the asset, so the caller clears the amount', () => {
    expect(payTokenCarriedAcrossChains([eth], usdcEth, ETH, BASE)).toBeNull();
    expect(payTokenCarriedAcrossChains([eth], null, ETH, BASE)).toBeNull();
  });
});

describe('payTokenLabels: tokens that share a ticker are told apart', () => {
  const real = { address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', symbol: 'USDC', viaRouter: false };
  const lookalike = { address: '0x' + 'b1'.repeat(20), symbol: 'USDC', viaRouter: false };
  const eth = { address: '0x000000000000000000000000000000000000EEEe', symbol: 'ETH', viaRouter: false };
  it('leaves a unique ticker alone and adds the address to a shared one', () => {
    const labels = payTokenLabels([eth, real, lookalike]);
    expect(labels[0]).toBe('ETH');
    expect(labels[1]).not.toBe(labels[2]);
    expect(labels[1]).toMatch(/^USDC 0xa0b8/i);
    expect(labels[2]).toMatch(/^USDC 0xb1b1/i);
  });
  it('names the route when one token is offered both directly and through a swap', () => {
    const labels = payTokenLabels([real, Object.assign({}, real, { viaRouter: true })]);
    expect(labels[0]).toMatch(/direct$/);
    expect(labels[1]).toMatch(/via swap$/);
  });
});
