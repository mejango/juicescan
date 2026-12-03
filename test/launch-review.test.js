// The launch review reads each chain's compiled call back, so what a chain signs (a per-chain amount, a
// recipient, the caller choice, an item's effective price) is what the review says. Also the exact-amount and
// half-percent discount rules those lines depend on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __test, launchConfirmationRows, launchReviewGroups, newCreateDraftState, withSafeCreation } from '../src/create-flow.js';
import { amountErrorText, parseAmount } from '../src/encoding.js';
import { tierDiscountPercentFromPct, tierPriceText } from '../src/nft721-build.js';

const { buildLaunchArgs, buildRevnetArgs, itemDraft, pcAddrSet, recipientIssue, stageSummaryRaw } = __test;
const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
const CAROL = '0x4444444444444444444444444444444444444444';
const ZERO = '0x' + '0'.repeat(40);
const SALT = '0x' + '00'.repeat(32);
const SEPOLIA = 11155111, BASE_SEPOLIA = 84532;
const CALLER = 'Distribution caller (whoever sends the distribution)';

const planOf = (state) => (chainId) => (state.projectType === 'revnet' ? buildRevnetArgs : buildLaunchArgs)(state, chainId, ALICE, 'ipfs://x', SALT, 2000000000);
const CHAIN_IDS = { Sepolia: SEPOLIA, 'Base Sepolia': BASE_SEPOLIA, Ethereum: 1, Base: 8453 };
const rowsOf = (state) => launchReviewGroups(state, planOf(state));
// Every line the review holds for one chain, as "Section: line line | Section: …".
const textFor = (groups, chain) => groups.find((group) => group.chains.includes(CHAIN_IDS[chain]))
  .sections.map((section) => section[0] + ': ' + section[1].join(' ')).join(' | ');

function project() {
  const state = newCreateDraftState();
  state.projectType = 'custom'; state.network = 'testnet'; state.chainIds = [SEPOLIA, BASE_SEPOLIA]; state.accepts = ['eth'];
  Object.assign(state.details, { name: 'Review', owner: ALICE });
  Object.assign(state.stages[0], { durationSeconds: 604800, payoutMode: 'limited', payoutCurrency: 1, deadline: 'none' });
  // Row 0 is paid on Base Sepolia only, through a per-chain amount; row 1 is the caller on every chain.
  state.stages[0].payoutRecipients = [
    { type: 'wallet', address: BOB, projectId: 0, percent: 0, amountEth: '' },
    { type: 'caller', address: '', projectId: 0, percent: 0, amountEth: '1' },
  ];
  pcAddrSet(state, BASE_SEPOLIA, 'pamt:0:0', '3');
  return state;
}

describe('the launch review, from each chain’s compiled call', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(1900000000000)); });
  afterEach(() => { vi.useRealTimers(); });

  it('shows a per-chain payout amount where it applies, with each recipient and amount', () => {
    const state = project();
    expect(recipientIssue(state)).toBeNull();
    const rows = rowsOf(state);
    const sepolia = textFor(rows, 'Sepolia'), base = textFor(rows, 'Base Sepolia');
    expect(sepolia).toContain('Pays out 1 ETH each cycle: → ' + CALLER + ' 100%, 1 ETH');
    expect(sepolia).not.toContain(BOB);
    expect(base).toContain('Pays out 4 ETH each cycle:');
    expect(base).toContain('→ ' + BOB + ' 75%, 3 ETH');
    expect(base).toContain('→ ' + CALLER + ' 25%, 1 ETH');
    expect(base.split('Ruleset #1:')[1].split(' | ')[0]).not.toContain('No payouts');
    expect(sepolia).toContain('Owner ' + ALICE);
  });

  it('shows the payout inside the exact Safe batch even if a saved display copy disagrees', () => {
    const state = project();
    const plan = { ...planOf(state)(BASE_SEPOLIA), chainId: BASE_SEPOLIA, value: 7n };
    const safe = { owners: ['0x0000000000000000000000000000000000000002', '0x0000000000000000000000000000000000000003', '0x0000000000000000000000000000000000000004'],
      threshold: 2, saltNonce: '0x' + '00'.repeat(31) + '2a', proxyCreationCode: '0x6001600055', address: '0xF0CBF9d51dEe3F870E12f3b4dC36cB5f9a3e4132' };
    const batch = withSafeCreation(plan, safe);
    batch.launch.args = planOf(state)(SEPOLIA).args;
    const review = launchConfirmationRows([batch]).flat().join(' ');
    expect(review).toContain('Pays out 4 ETH each cycle');
    expect(review).toContain(BOB);
    expect(review).toContain(safe.address);
  });

  it('keeps the compact stage summary in step with a per-chain amount', () => {
    const state = project();
    const parts = stageSummaryRaw(state.stages[0], 0, state);
    expect(parts).not.toContain('payouts set, no recipients yet');
    expect(parts.some((part) => part.indexOf('0 ETH on Sepolia, 3 ETH on Base Sepolia') !== -1)).toBe(true);
    expect(parts).toContain('pays 1 ETH → distribution caller');
    pcAddrSet(state, BASE_SEPOLIA, 'p:0:1', CAROL);
    const changed = stageSummaryRaw(state.stages[0], 0, state).join(' ');
    expect(changed).toContain('distribution caller on Sepolia');
    expect(changed).toMatch(/0x4444.* on Base Sepolia/);
  });

  it('encodes the caller choice as no beneficiary, and never a blank address row', () => {
    const state = project();
    const splits = buildLaunchArgs(state, SEPOLIA, ALICE, 'ipfs://x', SALT, 2000000000).args[3][0].splitGroups[0].splits;
    expect(splits).toEqual([{ preferAddToBalance: false, percent: 1000000000, projectId: 0, beneficiary: ZERO, lockedUntil: 0, hook: ZERO }]);
    // The same row as a wallet with no address: refused by the gate and by the encoder, on the chain it is live on.
    state.stages[0].payoutRecipients[1] = { type: 'wallet', address: '', projectId: 0, percent: 0, amountEth: '1' };
    expect(recipientIssue(state)).toMatch(/no valid recipient address on Sepolia/);
    expect(() => buildLaunchArgs(state, SEPOLIA, ALICE, 'ipfs://x', SALT, 2000000000)).toThrow(/needs a valid address on Sepolia/);
    // A per-chain override that is the zero address is no recipient either.
    state.stages[0].payoutRecipients[1].address = CAROL;
    pcAddrSet(state, BASE_SEPOLIA, 'p:0:1', ZERO);
    expect(recipientIssue(state)).toMatch(/no valid recipient address on Base Sepolia/);
    expect(textFor(rowsOf(state), 'Base Sepolia')).toMatch(/needs a valid address on Base Sepolia/);
  });

  it('shows what buyers pay for a discounted item, and refuses a discount the store cannot hold', () => {
    const state = project();
    const item = Object.assign(itemDraft(), { name: 'Thing', price: '1', discountOn: true, discountPct: '50' });
    state.shopEnabled = true; state.nfts = [item];
    expect(textFor(rowsOf(state), 'Sepolia')).toContain('Thing: 0.5 ETH (50% off 1 ETH), unlimited');
    item.discountPct = '100';
    expect(textFor(rowsOf(state), 'Sepolia')).toContain('Thing: Free (100% off 1 ETH)');
    item.discountPct = '12.3';
    const refused = rowsOf(state);
    expect(refused).toHaveLength(1); // both chains refuse it the same way, so they share one block
    expect(textFor(refused, 'Sepolia')).toMatch(/^Not ready: .*steps of 0\.5%/);
  });

  it('reads a revnet per chain: operator, stages, cash out tax and auto issuance', () => {
    const state = newCreateDraftState();
    state.projectType = 'revnet'; state.network = 'mainnet'; state.chainIds = [1, 8453]; state.accepts = ['eth']; state.revBaseCurrency = 2;
    Object.assign(state.details, { name: 'Rev', ticker: 'REV' });
    state.revOperator = ALICE;
    Object.assign(state.stages[0], { weight: '1000', cashOutTaxRate: 12.34 });
    state.stages[0].reservedRecipients = [{ type: 'wallet', address: ALICE, projectId: 0, percent: 30, amountEth: '' }];
    state.stages[0].autoIssuances = [{ count: '600', address: ALICE, chainId: 1 }];
    pcAddrSet(state, 8453, 'op', BOB);
    pcAddrSet(state, 8453, 'r:0:0', CAROL);
    const rows = rowsOf(state);
    const ethereum = textFor(rows, 'Ethereum'), base = textFor(rows, 'Base');
    expect(ethereum).toContain('Operator ' + ALICE);
    expect(base).toContain('Operator ' + BOB);
    expect(ethereum).toContain('Issues 1000 REV per USD');
    expect(ethereum).toContain('Cash out tax 0.1234');
    expect(ethereum).toContain('30% of issued tokens split: → ' + ALICE + ' 100%');
    expect(base).toContain('30% of issued tokens split: → ' + CAROL + ' 100%');
    expect(base).toContain('Mints 600 REV on Ethereum → ' + ALICE);
  });
});

describe('amounts a token cannot hold', () => {
  it('refuses nonzero digits past the token’s precision instead of rounding them', () => {
    expect(() => parseAmount('1.0000001', 6)).toThrow(/more decimal places than this token holds \(6\)/);
    expect(() => parseAmount('0.0000000000000000001', 18)).toThrow(/more decimal places/);
    expect(parseAmount('1.000001', 6)).toBe(1000001n);
    expect(parseAmount('1.0000010000', 6)).toBe(1000001n); // zeros past the precision change nothing
    expect(parseAmount('0.000000000000000001', 18)).toBe(1n);
  });
  it('tells the payer why, and keeps the plain message for anything else', () => {
    let caught;
    try { parseAmount('2.5', 0); } catch (error) { caught = error; }
    expect(amountErrorText(caught, 'Invalid amount')).toMatch(/2\.5 has more decimal places/);
    expect(amountErrorText(new Error('nope'), 'Invalid amount')).toBe('Invalid amount');
  });
});

describe('item discounts in halves of a percent', () => {
  it('keeps an exact half step and refuses anything finer', () => {
    expect(tierDiscountPercentFromPct('12.5')).toBe(25);
    expect(tierDiscountPercentFromPct(0.5)).toBe(1);
    expect(tierDiscountPercentFromPct('100')).toBe(200);
    expect(() => tierDiscountPercentFromPct('12.3')).toThrow(/steps of 0\.5%/);
    expect(() => tierDiscountPercentFromPct('0.25')).toThrow(/steps of 0\.5%/);
  });
  it('names the price buyers pay, and Free at a full discount', () => {
    expect(tierPriceText(10n ** 18n, 0, 18, 'ETH')).toBe('1 ETH');
    expect(tierPriceText(10n ** 18n, 100, 18, 'ETH')).toBe('0.5 ETH (50% off 1 ETH)');
    expect(tierPriceText(10n ** 18n, 25, 18, 'ETH')).toBe('0.875 ETH (12.5% off 1 ETH)');
    expect(tierPriceText(1500000n, 200, 6, 'USD')).toBe('Free (100% off 1.5 USD)');
  });
});
