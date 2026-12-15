import { walletInvocationFor } from './wallet-invocation-fixture.js';
import { beforeEach, expect, it, vi } from 'vitest';
const runtime = vi.hoisted(() => ({ prepare: vi.fn(), execute: vi.fn(), contractRead: vi.fn(), sign: vi.fn(), inventory: vi.fn(), account: '0x1111111111111111111111111111111111111111' }));
vi.mock('../src/pay-prepare.js', async original => ({ ...await original(), prepareUserPay: runtime.prepare }));
// The receipt reader is the real one unless a test supplies a reading (runtime.parse).
vi.mock('../src/project-pay-receipt.js', async original => { const real = await original(); return { ...real,
  confirmedProjectPayment: (...args) => (runtime.parse || real.confirmedProjectPayment)(...args) }; });
vi.mock('../src/nft-inventory-read.js', async original => ({ ...await original(), getProjectNftInventory: (...args) => runtime.inventory(...args) }));
vi.mock('../src/component-base.js', async original => ({ ...await original(),
  getAccount: () => runtime.account, getEffectiveAccount: () => runtime.account, getViewAs: () => null, isSafeConnected: () => false,
  executeTransaction: runtime.execute, invokeWallet: (...args) => walletInvocationFor(runtime)(...args),
  getWalletClient: () => runtime.wallet,
  createPublicClientForChain: chainId => ({ simulateContract: runtime.simulate, readContract: call => runtime.contractRead({ ...call, fixtureChainId: Number(chainId) }), getBalance: async () => 10n ** 21n, getCode: async () => runtime.code, getBlock: async () => ({ timestamp: 1_800_000_000n }) }) }));
import { getAddress } from '../src/abi-registry.js';
import { buildUserPayMetadata, PAY_QUOTE_FAILED_MESSAGE, PAY_SWAP_QUOTE_FAILED_MESSAGE } from '../src/pay-prepare.js';
import { hookMetadataId } from '../src/hook-metadata.js';
import { formatTokenCount } from '../src/pay-preview.js';
import { decodeAbiParameters, encodeErrorResult } from 'viem';
import { makeNftCart, suggestNftCart, readActiveShopHook, renderPayCard, renderShopSection } from '../src/discover.js';

const NATIVE = '0x000000000000000000000000000000000000EEEe';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const terminal = getAddress('JBMultiTerminal', 8453);
const registry = getAddress('JBRouterTerminalRegistry', 8453);
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
let contexts, terminals;
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
// The indexer answers without tier metadata at once. A thrown network error would sit through Bendystraw's
// 250+750 ms retry backoff, the whole default waitFor budget, before the shop renders from chain.
const noIndexer = async () => new Response('{}', { status: 404 });
const prepared = (metadata, minReturnedTokens) => ({ metadata, minReturnedTokens, minimumBasis: 'buyback', preview: { beneficiaryTokenCount: minReturnedTokens + 10n, reservedTokenCount: 0n } });

beforeEach(() => {
  document.body.innerHTML = ''; vi.unstubAllGlobals();
  runtime.wallet = { getChainId: async () => 8453, signTypedData: runtime.sign };
  contexts = [{ token: NATIVE, decimals: 18, currency: 61166 }]; terminals = [terminal];
  runtime.parse = null; runtime.simulate = undefined;
  runtime.code = '0x'; runtime.entryAllowance = 0n; // a plain wallet that has approved Permit2, and no pay entry
  runtime.prepare.mockReset(); runtime.execute.mockReset(); runtime.sign.mockReset(); runtime.inventory.mockReset().mockResolvedValue(null);
  runtime.contractRead.mockReset().mockImplementation(async call => {
    if (call.functionName === 'accountingContextsOf') return contexts;
    if (call.functionName === 'terminalsOf') return terminals;
    if (call.functionName === 'previewPayFor') return [{ id: 1n }, 1n, 0n, []]; // the router can route this token
    if (call.functionName === 'allowance') return call.address === PERMIT2 ? [0n, 0n, 0n] : call.args[1].toLowerCase() === PERMIT2.toLowerCase() ? 2n ** 255n : runtime.entryAllowance;
    if (call.functionName === 'balanceOf') return 10n ** 12n;
    throw new Error('Unexpected read ' + call.functionName);
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText: () => ({ width: 40 }) });
});

function mountPayCard(payCard) {
  document.body.append(payCard, payCard.shopPreview);
}
async function card(id) {
  mountPayCard(renderPayCard({ id, chainId: 8453, ruleset: { start: 0, weight: 10n ** 18n }, isRevnet: false }));
  await vi.waitFor(() => expect(document.querySelector('.paybox-amount-row').hidden).toBe(false));
  await vi.waitFor(() => expect(runtime.contractRead.mock.calls.some(([c]) => c.functionName === 'accountingContextsOf')).toBe(true));
  await new Promise(resolve => setTimeout(resolve, 0));
}
function type(value) { const input = document.querySelector('.paybox-amount-row input'); input.value = value; input.dispatchEvent(new Event('input')); }
const payButton = () => document.querySelector('.paybox > .paybox-amount-row .paybox-btn');
const confirmButton = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Confirm & Pay');
async function review() { payButton().click(); await vi.waitFor(() => expect(confirmButton()).toBeTruthy()); }

it('requires an explicit replacement token even if the project accepts only one after refinement', async () => {
  const pending = deferred();
  contexts = pending.promise;
  await card(790);
  type('5');
  pending.resolve([{ token: USDC, decimals: 6, currency: 2 }]);
  const currency = () => document.querySelector('.paybox-curr-wrap select');
  const amount = document.querySelector('.paybox-amount');
  await vi.waitFor(() => expect(currency()?.selectedOptions[0].textContent).toBe('Choose token'));
  expect(amount.value).toBe('');
  expect(amount.disabled).toBe(true);
  expect(payButton().disabled).toBe(true);
  currency().value = '0'; currency().dispatchEvent(new Event('change'));
  expect(amount.disabled).toBe(false);
  expect(amount.value).toBe('');
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('sends prepareUserPay metadata and minimum to the terminal for exactly the reviewed amount', async () => {
  const minimum = 135_723_699_999_999_999_999n;
  runtime.prepare.mockResolvedValue({ metadata: '0xaa', minReturnedTokens: minimum,
    preview: { beneficiaryTokenCount: 137_094_500_000_000_000_000n, reservedTokenCount: 84_025_700_000_000_000_000n } });
  await card(601); type('1');
  await vi.waitFor(() => expect(runtime.prepare).toHaveBeenCalledTimes(1));
  expect(runtime.prepare.mock.lastCall[1]).toMatchObject({ chainId: 8453, terminal, projectId: 601n, token: NATIVE, amount: 10n ** 18n, beneficiary: runtime.account, slippageBps: 100n, tiers: undefined });
  await vi.waitFor(() => expect(document.querySelector('.paybox-yg-val').textContent).not.toBe('…'));
  expect(document.querySelector('.paybox-yg-label').textContent).toBe('You get at least');
  expect(document.querySelector('.paybox-yg-val').textContent).toBe('135.7236 tokens');
  expect(document.querySelector('.paybox-feedback .paybox-splits')).toBeNull();
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect(tx.address).toBe(terminal);
  expect(tx.functionName).toBe('pay');
  expect(tx.args).toEqual([601n, NATIVE, 10n ** 18n, runtime.account, minimum, '', '0xaa']);
  expect(tx.value).toBe(10n ** 18n);
  expect(tx.tokenAddr).toBeNull();
  // One hold per payment to the project, and the previous build's per-route holds still refuse a second send.
  expect(tx.holdScope).toBe('project-601');
  expect(tx.holdLegacyTargets).toEqual([terminal, registry]);
});

it.each([
  ['issuance', 100n, 'You get'],
  ['buyback', 99n, 'You get at least'],
])('keeps the %s amount consistent through checkout, review and the wallet request', async (minimumBasis, minimum, label) => {
  const unit = 10n ** 18n;
  runtime.prepare.mockResolvedValue({ metadata: '0xab', minReturnedTokens: minimum * unit, minimumBasis,
    preview: { beneficiaryTokenCount: 100n * unit, reservedTokenCount: 0n } });
  await card(713); type('0.01');
  await quoted(minimum + ' tokens');
  expect(document.querySelector('.paybox-yg-label').textContent).toBe(label);
  await review();
  const dialog = document.querySelector('dialog[open]');
  expect(dialog.textContent).toContain(label + ': ' + minimum + ' tokens');
  if (minimumBasis === 'issuance') expect(dialog.textContent).not.toContain('allowed decrease');
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const call = runtime.execute.mock.lastCall[0];
  expect(call.args).toEqual([713n, NATIVE, 10n ** 16n, runtime.account, minimum * unit, '', '0xab']);
  if (minimumBasis === 'issuance') {
    call.onError('Execution reverted.', { error: underMin(99n * unit, 100n * unit) });
    expect(reviewAgainButton()).toBeTruthy();
    expect(document.querySelector('.pay-retry-slippage')).toBeNull();
    expect(dialog.textContent).toContain('Get a fresh quote');
  }
});

it('shows and signs the positive issuance proved by execution when the initial previews returned zero', async () => {
  const full = 100n * 10n ** 18n;
  terminals = [terminal, registry];
  runtime.prepare.mockResolvedValue({ metadata: '0xaa', minReturnedTokens: 0n, minimumBasis: 'issuance',
    preview: { beneficiaryTokenCount: 0n, reservedTokenCount: 0n } });
  runtime.simulate = async ({ address }) => ({ result: address === registry ? full : 0n });
  await card(714); type('0.01');
  await quoted('100 tokens');
  expect(document.querySelector('.paybox-yg-label').textContent).toBe('You get');
  await review();
  expect(document.querySelector('dialog[open]').textContent).toContain('You get: 100 tokens');
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  expect(runtime.execute.mock.lastCall[0]).toMatchObject({ address: registry, args: [714n, NATIVE, 10n ** 16n, runtime.account, full, '', '0xaa'] });
});

it('shows a zero floor when the quote previews tokens but the terminal guarantees zero', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 0n));
  await card(797); type('1');
  await quoted('0 tokens');
  expect(document.querySelector('.paybox-yg-label').textContent).toBe('You get at least');
});

it('quotes the router the project lists too, and pays whichever gives the payer more', async () => {
  terminals = [terminal, registry];
  runtime.prepare.mockImplementation(async (_client, args) => args.terminal === registry ? prepared('0xcc', 1200n) : prepared('0xaa', 900n));
  await card(603); type('1');
  await vi.waitFor(() => expect(runtime.prepare.mock.calls.map(([, args]) => args.terminal).sort()).toEqual([terminal, registry].sort()));
  await vi.waitFor(() => expect(document.querySelector('.paybox-yg-val').textContent).not.toBe('…'));
  expect(document.querySelector('.paybox-amount-hint').textContent).not.toContain('About');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect(tx.address).toBe(registry);
  expect(tx.args).toEqual([603n, NATIVE, 10n ** 18n, runtime.account, 1200n, '', '0xcc']);
  expect(tx.value).toBe(10n ** 18n);
});

it('stays on the direct terminal when the listed router quotes less or cannot quote', async () => {
  terminals = [terminal, registry];
  runtime.prepare.mockImplementation(async (_client, args) => { if (args.terminal === registry) throw new Error('no route'); return prepared('0xaa', 900n); });
  await card(604); type('1');
  await vi.waitFor(() => expect(runtime.prepare).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(document.querySelector('.paybox-yg-val').textContent).not.toBe('…'));
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  expect(runtime.execute.mock.lastCall[0].address).toBe(terminal);
});

async function directUsdc(id) {
  contexts = [{ token: USDC, decimals: 6, currency: 2 }];
  runtime.prepare.mockResolvedValue(prepared('0xbb', 5n));
  await card(id); type('25');
  await vi.waitFor(() => expect(runtime.prepare).toHaveBeenCalledTimes(1));
  expect(runtime.prepare.mock.lastCall[1]).toMatchObject({ token: USDC, amount: 25_000_000n, terminal });
  expect(document.querySelector('.paybox-amount-hint').textContent).toMatch(/^Balance:/);
  await vi.waitFor(() => expect(document.querySelector('.paybox-yg-val').textContent).not.toBe('…'));
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect(tx.args.slice(0, 6)).toEqual([602n, USDC, 25_000_000n, runtime.account, 5n, '']);
  expect(tx.value).toBe(0n);
  return tx;
}

it('has a plain wallet sign a Permit2 allowance of exactly the amount for a directly accepted ERC-20', async () => {
  runtime.sign.mockResolvedValue('0x' + '11'.repeat(65));
  const tx = await directUsdc(602);
  expect(runtime.sign).toHaveBeenCalledTimes(1);
  expect(runtime.sign.mock.lastCall[0].message).toMatchObject({ details: { token: USDC, amount: 25_000_000n }, spender: terminal });
  expect(tx.args[6]).not.toBe('0xbb');
  expect([tx.tokenAddr, tx.spenderAddr, tx.approvalAmount]).toEqual([null, null, null]);
});

it('has an account with code approve the terminal for exactly the amount, and never sign', async () => {
  runtime.code = '0x60';
  const tx = await directUsdc(602);
  expect(tx.args[6]).toBe('0xbb');
  expect([tx.tokenAddr, tx.spenderAddr, tx.approvalAmount]).toEqual([USDC, terminal, 25_000_000n]);
  expect(runtime.sign).not.toHaveBeenCalled();
});

it('asks for no signature or approval when the terminal is already approved for the amount', async () => {
  runtime.entryAllowance = 25_000_000n;
  const tx = await directUsdc(602);
  expect(tx.args[6]).toBe('0xbb');
  expect([tx.tokenAddr, tx.spenderAddr, tx.approvalAmount]).toEqual([null, null, null]);
  expect(runtime.sign).not.toHaveBeenCalled();
});

const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
async function quoted(text) { await vi.waitFor(() => expect([...document.querySelectorAll('.paybox-yg-val')].map(v => v.textContent).join('\n')).toContain(text)); }

it('opens no confirmation while the quote loads', async () => {
  runtime.prepare.mockReturnValueOnce(deferred().promise);
  await card(603); type('1');
  await vi.waitFor(() => expect(runtime.prepare).toHaveBeenCalledTimes(1));
  payButton().click(); await settle(50);
  expect(confirmButton()).toBeFalsy();
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('opens no confirmation after a refreshed quote fails', async () => {
  runtime.prepare.mockImplementation(async (_, args) => {
    if (args.amount === 10n ** 18n) return prepared('0x01', 10n ** 18n);
    throw new Error('JBPrices_PriceFeedNotFound');
  });
  await card(604); type('1'); await quoted('1');
  type('2'); await quoted('preview unavailable');
  payButton().click(); await settle(50);
  expect(confirmButton()).toBeFalsy();
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('blocks a payment whose swap quote failed and offers one inline Retry', async () => {
  let quotable = false;
  runtime.prepare.mockImplementation(async () => { if (!quotable) throw new Error(PAY_SWAP_QUOTE_FAILED_MESSAGE); return prepared('0x03', 7n * 10n ** 18n); });
  await card(611); type('1');
  const retry = () => [...document.querySelectorAll('.paybox-yg-row button')].find(b => b.textContent === 'Try again');
  await vi.waitFor(() => expect(retry()).toBeTruthy(), { timeout: 3000 });
  expect(document.querySelector('.paybox-yg-row').textContent).toContain(PAY_SWAP_QUOTE_FAILED_MESSAGE);
  expect(document.querySelector('[role="dialog"], dialog')).toBeFalsy();
  expect(confirmButton()).toBeFalsy();
  const calls = runtime.prepare.mock.calls.length;
  quotable = true;
  retry().click();
  await vi.waitFor(() => expect(runtime.prepare.mock.calls.length).toBeGreaterThan(calls));
  await quoted('7 tokens');
  expect(retry()).toBeFalsy();
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  expect(runtime.execute.mock.lastCall[0].args.slice(4)).toEqual([7n * 10n ** 18n, '', '0x03']);
});

it('says inline, with Retry, when only the fallback minimum could be set, and still pays in one confirmation', async () => {
  runtime.prepare.mockResolvedValueOnce({ ...prepared('0x04', 6n * 10n ** 18n), quoteFailed: true }).mockResolvedValue(prepared('0x05', 7n * 10n ** 18n));
  await card(612); type('1');
  await quoted('6 tokens');
  const line = () => [...document.querySelectorAll('.paybox-yg-row')].find(r => r.textContent.includes(PAY_QUOTE_FAILED_MESSAGE));
  const retry = () => line() && [...line().querySelectorAll('button')].find(b => b.textContent === 'Try again');
  expect(retry()).toBeTruthy();
  expect(document.querySelector('[role="dialog"], dialog')).toBeFalsy();
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  expect(runtime.execute.mock.lastCall[0].args.slice(4)).toEqual([6n * 10n ** 18n, '', '0x04']);
});

it('says so even when the fallback-minimum payment issues no tokens', async () => {
  runtime.prepare.mockResolvedValue({ metadata: '0x06', minReturnedTokens: 0n, preview: { beneficiaryTokenCount: 0n, reservedTokenCount: 0n }, quoteFailed: true });
  await card(614); type('1');
  const line = () => [...document.querySelectorAll('.paybox-yg-row')].find(r => r.textContent.includes(PAY_QUOTE_FAILED_MESSAGE));
  await vi.waitFor(() => expect(line()).toBeTruthy());
  expect([...line().querySelectorAll('button')].some(b => b.textContent === 'Try again')).toBe(true);
});

it('drops the fallback-minimum line once Retry quotes the pool', async () => {
  runtime.prepare.mockResolvedValueOnce({ ...prepared('0x04', 6n * 10n ** 18n), quoteFailed: true }).mockResolvedValue(prepared('0x05', 7n * 10n ** 18n));
  await card(613); type('1');
  await quoted('6 tokens');
  const retry = () => [...document.querySelectorAll('.paybox-yg-row button')].find(b => b.textContent === 'Try again');
  retry().click();
  await quoted('7 tokens');
  expect(document.body.textContent).not.toContain(PAY_QUOTE_FAILED_MESSAGE);
  expect(retry()).toBeFalsy();
});

it('drops a late quote for an older amount', async () => {
  const first = deferred();
  runtime.prepare.mockReturnValueOnce(first.promise).mockResolvedValueOnce(prepared('0x02', 12n * 10n ** 18n));
  await card(605); type('1');
  await vi.waitFor(() => expect(runtime.prepare).toHaveBeenCalledTimes(1));
  type('100');
  first.resolve(prepared('0x01', 1n)); // the 1 ETH quote lands after the amount changed
  await settle(0);
  payButton().click(); await settle(50);
  expect(confirmButton()).toBeFalsy();
  await quoted('12');
  expect(runtime.prepare.mock.lastCall[1].amount).toBe(100n * 10n ** 18n);
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  expect(runtime.execute.mock.lastCall[0].args.slice(2)).toEqual([100n * 10n ** 18n, runtime.account, 12n * 10n ** 18n, '', '0x02']);
});

it('does not send when the amount changes after review', async () => {
  runtime.prepare.mockResolvedValue(prepared('0x01', 10n ** 18n));
  await card(606); type('1'); await quoted('1');
  await review();
  type('7'); confirmButton().click(); await settle(0);
  expect(document.body.textContent).toContain('changed during the final check');
  expect(runtime.execute).not.toHaveBeenCalled();
});

async function routedUsdc(id, metadata) {
  terminals = [terminal, registry];
  runtime.prepare.mockResolvedValue({ ...prepared(metadata, 5n * 10n ** 18n), routerConvertsCurrency: true });
  await card(id);
  const usdcOption = () => [...document.querySelectorAll('select option')].find(o => o.textContent.includes('USDC'));
  await vi.waitFor(() => expect(usdcOption()).toBeTruthy());
  const select = usdcOption().parentElement;
  select.value = usdcOption().value;
  select.dispatchEvent(new Event('change'));
  type('100'); await quoted('5');
  expect(runtime.prepare.mock.lastCall[1]).toMatchObject({ terminal: registry, token: USDC.toLowerCase(), amount: 100_000_000n });
  expect(document.querySelector('.paybox-amount-hint').textContent).toContain('About $100.00');
}

it('adds the router Permit2 allowance to the prepared metadata of a routed payment', async () => {
  const base = buildUserPayMetadata({ chainId: 8453, minimumSwapAmountOut: 7n });
  runtime.sign.mockResolvedValue('0x' + '11'.repeat(65));
  await routedUsdc(607, base);
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect(tx.address).toBe(registry);
  expect(tx.args.slice(0, 6)).toEqual([607n, USDC.toLowerCase(), 100_000_000n, runtime.account, 5n * 10n ** 18n, '']);
  expect(tx.args[6]).not.toBe(base);
  expect(tx.args[6].includes(base.slice(2 + 128))).toBe(true); // the buyback quote rides along unchanged
  expect(runtime.sign.mock.lastCall[0].message.details.amount).toBe(100_000_000n);
  expect(tx.tokenAddr).toBeNull();
});

it('has an account with code approve the router for exactly the amount with a routed payment, and never sign', async () => {
  runtime.code = '0x60';
  const base = buildUserPayMetadata({ chainId: 8453, minimumSwapAmountOut: 7n });
  await routedUsdc(699, base);
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect(tx.address).toBe(registry);
  expect(tx.args[6]).toBe(base);
  expect([tx.tokenAddr.toLowerCase(), tx.spenderAddr, tx.approvalAmount]).toEqual([USDC.toLowerCase(), registry, 100_000_000n]);
  expect(runtime.sign).not.toHaveBeenCalled();
});

it('does not send a routed payment whose inputs changed while the signature was pending', async () => {
  const signature = deferred();
  runtime.sign.mockReturnValueOnce(signature.promise);
  await routedUsdc(608, buildUserPayMetadata({ chainId: 8453 }));
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.sign).toHaveBeenCalledTimes(1));
  runtime.prepare.mockRejectedValue(new Error('JBPrices_PriceFeedNotFound'));
  type('1');
  expect(document.querySelector('.paybox-amount-hint').textContent).not.toContain('About');
  await quoted('preview unavailable');
  expect(document.querySelector('.paybox-amount-hint').textContent).not.toContain('About');
  signature.resolve('0x' + '11'.repeat(65)); await settle(50);
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('guards execution waits with the reviewed inputs', async () => {
  runtime.prepare.mockResolvedValue(prepared('0x01', 10n ** 18n));
  await card(609); type('1'); await quoted('1');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const { assertWriteState } = runtime.execute.mock.lastCall[0];
  expect(() => assertWriteState()).not.toThrow();
  type('2');
  expect(() => assertWriteState()).toThrow('changed');
});

// Synthetic JB721 shop: tiers priced in the project's native accounting currency, so no price feed is needed.
const HOOK = '0x' + '72'.repeat(20), STORE = '0x' + '73'.repeat(20), ID_TARGET = '0x' + '74'.repeat(20);
const TIERS = [{ id: 1n, price: 10n ** 16n }, { id: 2n, price: 3n * 10n ** 16n }].map(t => ({ ...t, initialSupply: 100, remainingSupply: 100, category: 1, discountPercent: 0, encodedIpfsUri: '0x' + '00'.repeat(32), flags: {} }));
// The 721 hook's tier ids in JBMetadataResolver pay metadata, as the hook reads them.
function mintedTierIds(metadata) {
  const body = metadata.slice(2), want = hookMetadataId(ID_TARGET, 'pay').slice(2);
  const tableEnd = parseInt(body.slice(72, 74), 16) * 64;
  for (let i = 64; i + 10 <= tableEnd; i += 10) {
    if (body.slice(i, i + 8) !== want) continue;
    const [, ids] = decodeAbiParameters([{ type: 'bool' }, { type: 'uint16[]' }], '0x' + body.slice(parseInt(body.slice(i + 8, i + 10), 16) * 64));
    return ids.map(Number);
  }
  return null;
}

it('mints the rendered cart selection: its tier ids reach preparation and the submitted pay metadata', async () => {
  vi.stubGlobal('fetch', noIndexer); // indexer tier metadata is optional
  runtime.inventory.mockResolvedValue({ protocol: 'jb721', hook: HOOK, store: STORE, metadataIdTarget: ID_TARGET, blockNumber: 1n, nextStartingId: null,
    pricing: { currency: 61166, decimals: 18 }, ruleset: { metadata: { useDataHookForCashOut: false } },
    capabilities: { genericPay: true, genericCashOut: true, manageTiers: true }, tiers: [] });
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(async call => {
    switch (call.functionName) {
      case 'controllerOf': return '0x' + '75'.repeat(20);
      case 'currentRulesetOf': return [{ id: 1n }, { useDataHookForPay: true, dataHook: HOOK, useDataHookForCashOut: false, metadata: 0 }];
      case 'tokenUriResolverOf': return '0x' + '00'.repeat(20);
      case 'maxTierIdOf': return 2n;
      case 'tiersOf': return TIERS;
      case 'payCreditsOf': return 0n;
      default: return base(call);
    }
  });
  runtime.prepare.mockImplementation(async (_, args) => prepared(buildUserPayMetadata({ chainId: 8453, tiers: args.tiers, minimumSwapAmountOut: 0n }), 1n));
  await card(610);
  await vi.waitFor(() => expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(2));
  const [first, second] = document.querySelectorAll('.paybox-shop-item');
  first.querySelector('.paybox-shop-thumb').click();
  first.querySelectorAll('.paybox-shop-stepbtn')[1].click(); // two of tier 1
  second.querySelector('.paybox-shop-thumb').click();
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1].tiers?.tierIdsToMint).toEqual([1n, 1n, 2n]));
  expect(runtime.prepare.mock.lastCall[1]).toMatchObject({ terminal, token: NATIVE, amount: 5n * 10n ** 16n, tiers: { metadataIdTarget: ID_TARGET, allowOverspending: true } });
  await quoted('1');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect(tx.args.slice(0, 5)).toEqual([610n, NATIVE, 5n * 10n ** 16n, runtime.account, 1n]);
  expect(mintedTierIds(tx.args[6])).toEqual([1, 1, 2]);
});

const shortfallAbi = [{ type: 'error', name: 'JBMultiTerminal_UnderMin', inputs: [{ name: 'received', type: 'uint256' }, { name: 'minimum', type: 'uint256' }] }];
const underMin = (received, minimum) => ({ shortMessage: 'Execution reverted.', data: encodeErrorResult({ abi: shortfallAbi, errorName: 'JBMultiTerminal_UnderMin', args: [received, minimum] }) });
const reviewAgainButton = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Review again');

it('says why a payment fell short and re-quotes it with the tolerance the payer chose', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: underMin(880n * 10n ** 18n, 900n * 10n ** 18n) }));
  await card(611); type('1'); await quoted('900');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(reviewAgainButton()).toBeTruthy());
  expect(document.querySelector('.tx-confirm-status').textContent).toBe('This payment would return fewer tokens than your reviewed minimum.');
  // 1% plus the 2.3% shortfall, rounded up to a half percent.
  const custom = document.querySelector('.pay-retry-slippage input');
  expect(custom.value).toBe('3.5');
  // The SDK's 49.5% cap bounds the custom field, checked once rounded.
  custom.value = '49.999'; custom.dispatchEvent(new Event('change'));
  expect(custom.value).toBe('3.5');
  custom.value = '5'; custom.dispatchEvent(new Event('change'));
  runtime.prepare.mockResolvedValue(prepared('0xbb', 860n * 10n ** 18n));
  reviewAgainButton().click();
  await vi.waitFor(() => expect(confirmButton()).toBeTruthy());
  expect(runtime.prepare.mock.lastCall[1]).toMatchObject({ amount: 10n ** 18n, slippageBps: 500n });
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(2));
  expect(runtime.execute.mock.lastCall[0].args).toEqual([611n, NATIVE, 10n ** 18n, runtime.account, 860n * 10n ** 18n, '', '0xbb']);
  // The loosened tolerance belongs to that payment: another amount is quoted at the default again.
  type('2');
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall[1]).toMatchObject({ amount: 2n * 10n ** 18n, slippageBps: 100n }));
});

const pausedAbi = [{ type: 'error', name: 'JBTerminalStore_RulesetPaymentPaused', inputs: [{ type: 'uint256' }, { type: 'uint256' }] }];
it.each([
  ['a known revert with its reason', encodeErrorResult({ abi: pausedAbi, errorName: 'JBTerminalStore_RulesetPaymentPaused', args: [1n, 2n] }), 'This project is not accepting payments right now.'],
  ['a truncated revert as unknown', '0x8dc14446', 'Execution reverted.'],
])('shows %s, without offering a looser minimum', async (_, data, line) => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: { shortMessage: 'reverted', data } }));
  await card(612); type('1'); await quoted('900');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(document.querySelector('.tx-confirm-status').textContent).toBe(line));
  expect(reviewAgainButton()).toBeFalsy();
  expect(document.querySelector('.pay-retry-slippage')).toBeNull();
});

it('reads a wallet rejection as the payer declining, never as a shortfall, even with revert data', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  runtime.execute.mockImplementationOnce(tx => tx.onError('Transaction rejected.', { userRejected: true, error: Object.assign(underMin(880n * 10n ** 18n, 900n * 10n ** 18n), { code: 4001 }) }));
  await card(615); type('1'); await quoted('900');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  await settle(20);
  expect(document.querySelector('.pay-retry-slippage')).toBeFalsy();
  expect(document.body.textContent).not.toContain('fewer tokens than your minimum');
});

it('drops a loosened tolerance when the payment changed before Review again', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: underMin(880n * 10n ** 18n, 900n * 10n ** 18n) }));
  await card(613); type('1'); await quoted('900');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(reviewAgainButton()).toBeTruthy());
  type('3'); // the payment changes under the open dialog
  const calls = runtime.prepare.mock.calls.length;
  reviewAgainButton().click(); await settle(500);
  expect(confirmButton()).toBeFalsy();
  expect(runtime.prepare.mock.calls.slice(calls).every(([, args]) => args.slippageBps === 100n)).toBe(true);
  expect(runtime.execute).toHaveBeenCalledTimes(1);
});

it('opens the review in one click after a memo edit, with the memo sent', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  await card(620); type('1'); await quoted('900');
  const calls = runtime.prepare.mock.calls.length;
  const memo = document.querySelector('.paybox-memo');
  memo.value = 'hello'; memo.dispatchEvent(new Event('input'));
  await review(); // one press of Pay opens it: the memo leaves the quote as it was
  expect(runtime.prepare.mock.calls.length).toBe(calls);
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  expect(runtime.execute.mock.lastCall[0].args[5]).toBe('hello');
});

it('says why a re-quote failed after Review again, and stops there', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: underMin(880n * 10n ** 18n, 900n * 10n ** 18n) }));
  await card(621); type('1'); await quoted('900');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(reviewAgainButton()).toBeTruthy());
  const paused = Object.assign(new Error('Execution reverted.'), { data: encodeErrorResult({ abi: pausedAbi, errorName: 'JBTerminalStore_RulesetPaymentPaused', args: [1n, 2n] }) });
  runtime.prepare.mockRejectedValue(paused);
  const calls = runtime.prepare.mock.calls.length;
  reviewAgainButton().click(); await settle(600);
  expect(document.querySelector('.paybox-status').textContent).toBe('This project is not accepting payments right now.');
  expect(document.querySelector('.paybox-feedback').textContent).toContain('This project is not accepting payments right now.');
  expect(runtime.prepare.mock.calls.length).toBe(calls + 1);
  expect(confirmButton()).toBeFalsy();
});

it('quotes the next payment at the default tolerance once a loosened one went through', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: underMin(880n * 10n ** 18n, 900n * 10n ** 18n) }));
  await card(622); type('1'); await quoted('900');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(reviewAgainButton()).toBeTruthy());
  reviewAgainButton().click();
  await vi.waitFor(() => expect(confirmButton()).toBeTruthy());
  runtime.execute.mockImplementationOnce(tx => tx.onSuccess('Paid.', {}));
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall[1].slippageBps).toBe(100n));
});

it('ends a loosened tolerance when the memo changes while it is being prepared', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: underMin(880n * 10n ** 18n, 900n * 10n ** 18n) }));
  await card(619); type('1'); await quoted('900');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(reviewAgainButton()).toBeTruthy());
  const calls = runtime.prepare.mock.calls.length;
  reviewAgainButton().click();
  const memo = document.querySelector('.paybox-memo');
  memo.value = 'another note'; memo.dispatchEvent(new Event('input'));
  await settle(500);
  expect(runtime.prepare.mock.calls.length).toBeGreaterThan(calls);
  expect(runtime.prepare.mock.lastCall[1].slippageBps).toBe(100n);
  expect(runtime.execute).toHaveBeenCalledTimes(1);
});

it('ends a loosened tolerance when its review is cancelled, and after its payment is sent', async () => {
  const cancelButton = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Cancel');
  async function shortfallThenReviewAgain() {
    runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: underMin(880n * 10n ** 18n, 900n * 10n ** 18n) }));
    await review(); confirmButton().click();
    await vi.waitFor(() => expect(reviewAgainButton()).toBeTruthy());
    reviewAgainButton().click();
    await vi.waitFor(() => expect(confirmButton()).toBeTruthy());
    expect(runtime.prepare.mock.lastCall[1].slippageBps).toBe(350n);
  }
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  await card(614); type('1'); await quoted('900');
  await shortfallThenReviewAgain();
  cancelButton().click();
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall[1].slippageBps).toBe(100n));

  await quoted('900');
  await shortfallThenReviewAgain();
  runtime.execute.mockImplementationOnce(tx => tx.onSuccess('Confirmed', { phase: 'done', hash: '0x' + '1'.repeat(64), chainId: 8453 }));
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(3));
  type('2'); type('1');
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall[1]).toMatchObject({ amount: 10n ** 18n, slippageBps: 100n }));
});

it('ends a loosened tolerance when a failed retry is closed', async () => {
  const closeButton = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Close');
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  await card(615); type('1'); await quoted('900');
  runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: underMin(880n * 10n ** 18n, 900n * 10n ** 18n) }));
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(reviewAgainButton()).toBeTruthy());
  reviewAgainButton().click();
  await vi.waitFor(() => expect(confirmButton()).toBeTruthy());
  expect(runtime.prepare.mock.lastCall[1].slippageBps).toBe(350n);
  runtime.execute.mockImplementationOnce(tx => tx.onError('Transaction rejected by wallet', {}));
  confirmButton().click();
  await vi.waitFor(() => expect(closeButton()).toBeTruthy());
  closeButton().click();
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall[1].slippageBps).toBe(100n));
});

it('ends a loosened tolerance when the amount is cleared and typed again during its quote', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  await card(617); type('1'); await quoted('900');
  runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: underMin(880n * 10n ** 18n, 900n * 10n ** 18n) }));
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(reviewAgainButton()).toBeTruthy());
  reviewAgainButton().click();
  type(''); type('1');
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall[1]).toMatchObject({ amount: 10n ** 18n, slippageBps: 100n }));
});

it('says a payment that would return no tokens was not sent, and offers no looser minimum', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  runtime.execute.mockImplementationOnce(tx => tx.onError('Execution reverted.', { error: underMin(0n, 900n * 10n ** 18n) }));
  await card(616); type('1'); await quoted('900');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(document.querySelector('.tx-confirm-status').textContent).toBe('This payment would return no tokens.'));
  expect(reviewAgainButton()).toBeFalsy();
});

it('says a mined revert reverted, and Review again quotes and simulates it afresh', async () => {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  runtime.execute.mockImplementationOnce(tx => tx.onError('Transaction reverted onchain. No state changes were applied.', { error: Object.assign(new Error('reverted'), { onchainRevert: true }) }));
  await card(618); type('1'); await quoted('900');
  await review(); confirmButton().click();
  await vi.waitFor(() => expect(reviewAgainButton()).toBeTruthy());
  expect(document.querySelector('.tx-confirm-status').textContent).toBe('The payment reverted.');
  expect(document.querySelector('.pay-retry-slippage')).toBeNull();
  const calls = runtime.prepare.mock.calls.length;
  reviewAgainButton().click();
  await vi.waitFor(() => expect(confirmButton()).toBeTruthy());
  expect(runtime.prepare.mock.calls.length).toBe(calls + 1);
  expect(runtime.prepare.mock.lastCall[1].slippageBps).toBe(100n);
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(2));
});

const pausedError = () => Object.assign(new Error('Execution reverted.'), { data: encodeErrorResult({ abi: pausedAbi, errorName: 'JBTerminalStore_RulesetPaymentPaused', args: [1n, 2n] }) });
const PAUSED_LINE = 'This project is not accepting payments right now.';

it('says why a credit-covered checkout cannot be quoted, and Pay says it again after a fresh quote', async () => {
  vi.stubGlobal('fetch', noIndexer);
  runtime.inventory.mockResolvedValue({ protocol: 'jb721', hook: HOOK, store: STORE, metadataIdTarget: ID_TARGET, blockNumber: 1n, nextStartingId: null,
    pricing: { currency: 61166, decimals: 18 }, ruleset: { metadata: { useDataHookForCashOut: false } },
    capabilities: { genericPay: true, genericCashOut: true, manageTiers: true }, tiers: [] });
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(async call => {
    switch (call.functionName) {
      case 'controllerOf': return '0x' + '75'.repeat(20);
      case 'currentRulesetOf': return [{ id: 1n }, { useDataHookForPay: true, dataHook: HOOK, useDataHookForCashOut: false, metadata: 0 }];
      case 'tokenUriResolverOf': return '0x' + '00'.repeat(20);
      case 'maxTierIdOf': return 2n;
      case 'tiersOf': return TIERS;
      case 'payCreditsOf': return 10n ** 18n; // credits cover the cart: nothing to pay
      default: return base(call);
    }
  });
  runtime.prepare.mockRejectedValue(pausedError());
  await card(630);
  await vi.waitFor(() => expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(2));
  document.querySelector('.paybox-shop-item .paybox-shop-thumb').click();
  await vi.waitFor(() => expect(document.querySelector('.paybox-feedback').textContent).toContain(PAUSED_LINE));
  const calls = runtime.prepare.mock.calls.length;
  payButton().click();
  await vi.waitFor(() => expect(document.querySelector('.paybox-status').textContent).toBe(PAUSED_LINE));
  expect(runtime.prepare.mock.calls.length).toBe(calls + 1);
  expect(confirmButton()).toBeFalsy();
});

it('quotes again on Pay after a quote failed, and opens the review in that one click once it passes', async () => {
  runtime.prepare.mockRejectedValue(pausedError());
  await card(631); type('1');
  await vi.waitFor(() => expect(document.querySelector('.paybox-feedback').textContent).toContain(PAUSED_LINE));
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  payButton().click();
  await vi.waitFor(() => expect(confirmButton()).toBeTruthy());
  expect(document.querySelector('.paybox-feedback').textContent).not.toContain(PAUSED_LINE);
});

it('credits read failure blocks checkout amount', async () => {
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  runtime.inventory.mockResolvedValue({ protocol: 'jb721', hook: HOOK, store: STORE, metadataIdTarget: ID_TARGET, blockNumber: 1n, nextStartingId: null,
    pricing: { currency: 61166, decimals: 18 }, ruleset: { metadata: { useDataHookForCashOut: false } },
    capabilities: { genericPay: true, genericCashOut: true, manageTiers: true }, tiers: [] });
  const base = runtime.contractRead.getMockImplementation();
  let credits = Promise.reject(new Error('RPC unavailable')); credits.catch(() => {});
  runtime.contractRead.mockImplementation(async call => {
    switch (call.functionName) {
      case 'controllerOf': return '0x' + '75'.repeat(20);
      case 'currentRulesetOf': return [{ id: 1n }, { useDataHookForPay: true, dataHook: HOOK, useDataHookForCashOut: false, metadata: 0 }];
      case 'tokenUriResolverOf': return '0x' + '00'.repeat(20);
      case 'maxTierIdOf': return 2n;
      case 'tiersOf': return TIERS;
      case 'payCreditsOf': return credits;
      default: return base(call);
    }
  });
  runtime.prepare.mockImplementation(async (_, args) => prepared(buildUserPayMetadata({ chainId: 8453, tiers: args.tiers, minimumSwapAmountOut: 0n }), 1n));
  await card(632);
  await vi.waitFor(() => expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(2));
  document.querySelector('.paybox-shop-item .paybox-shop-thumb').click();
  await vi.waitFor(() => expect(document.querySelector('.paybox-feedback').textContent).toContain('Could not read your NFT credits. Try again'));
  const amount = document.querySelector('.paybox-amount-row input');
  expect(amount.value).toBe(''); // no amount computed as if the payer had 0 credits
  expect(document.querySelector('.paybox-feedback').textContent).not.toContain('Amount due');
  expect(payButton().disabled).toBe(true);
  payButton().disabled = false; payButton().click(); // a forced click still stops at the same line
  await vi.waitFor(() => expect(document.querySelector('.paybox-status').textContent).toBe('Could not read your NFT credits. Retry.'));
  expect(confirmButton()).toBeFalsy();
  const retry = deferred(); credits = retry.promise;
  [...document.querySelectorAll('.paybox-feedback button')].find(b => b.textContent === 'Try again').click();
  await vi.waitFor(() => expect(document.querySelector('.paybox-feedback').textContent).toContain('Your shop credit is still loading'));
  expect(amount.value).toBe(''); // still unknown while the retry reads
  expect(payButton().disabled).toBe(true);
  retry.resolve(0n);
  await vi.waitFor(() => expect(amount.value).toBe('0.01'));
  expect(document.querySelector('.paybox-nft-summary').textContent).toContain('Items');
  expect(document.querySelector('.paybox-nft-summary').textContent).not.toContain('Amount due');
  expect(document.querySelector('.paybox-feedback').textContent).not.toContain('Could not read your NFT credits');
  expect(payButton().disabled).toBe(false);
});

// A project's shop is a separate 721 hook on each chain. Checkout on a chain uses that chain's own hook.
const HOOK_OP = '0x' + '82'.repeat(20), STORE_OP = '0x' + '83'.repeat(20), ID_TARGET_OP = '0x' + '84'.repeat(20);
function twoChainShop({ opInventory }) {
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  const inventoryOf = chainId => ({ protocol: 'jb721', hook: chainId === 10 ? HOOK_OP : HOOK, store: chainId === 10 ? STORE_OP : STORE,
    metadataIdTarget: chainId === 10 ? ID_TARGET_OP : ID_TARGET, blockNumber: 1n, nextStartingId: null,
    pricing: { currency: 61166, decimals: 18 }, ruleset: { metadata: { useDataHookForCashOut: false } },
    capabilities: { genericPay: true, genericCashOut: true, manageTiers: true }, tiers: [] });
  runtime.inventory.mockImplementation(async (_client, args) => (Number(args.chainId) === 10 ? opInventory(inventoryOf(10)) : inventoryOf(8453)));
  const base = runtime.contractRead.getMockImplementation();
  const creditReads = [];
  runtime.contractRead.mockImplementation(async call => {
    switch (call.functionName) {
      case 'controllerOf': return '0x' + '75'.repeat(20);
      case 'currentRulesetOf': return [{ id: 1n }, { useDataHookForPay: true, dataHook: call.fixtureChainId === 10 ? HOOK_OP : HOOK, useDataHookForCashOut: false, metadata: 0 }];
      case 'tokenUriResolverOf': return '0x' + '00'.repeat(20);
      case 'maxTierIdOf': return 2n;
      case 'tiersOf': return call.fixtureChainId === 10 ? TIERS.map(t => ({ ...t, price: t.price * 2n })) : TIERS;
      case 'payCreditsOf': creditReads.push([call.fixtureChainId, call.address]); return 0n;
      default: return base(call);
    }
  });
  runtime.prepare.mockImplementation(async (_, args) => prepared(buildUserPayMetadata({ chainId: 8453, tiers: args.tiers, minimumSwapAmountOut: 0n }), 1n));
  return creditReads;
}
async function twoChainCard(id) {
  mountPayCard(renderPayCard({ id, chainId: 8453, ruleset: { start: 0, weight: 10n ** 18n }, isRevnet: false,
    idByChain: { 8453: id, 10: id + 1 }, chains: [{ id: 8453, name: 'Base' }, { id: 10, name: 'Optimism' }] }));
  await vi.waitFor(() => expect(document.querySelector('.paybox-amount-row').hidden).toBe(false));
  await vi.waitFor(() => expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(2));
  document.querySelector('.paybox-shop-item .paybox-shop-thumb').click();
  const chain = document.querySelector('.paybox-payon select.paybox-select:not(.paybox-mode)');
  chain.value = '10'; chain.dispatchEvent(new Event('change'));
}

const feedbackText = () => document.querySelector('.paybox-feedback').textContent;
const clearCartButton = () => [...document.querySelectorAll('.paybox-feedback button')].find(b => b.textContent === 'Clear cart and pay project');

// Tier ids repeat on every chain. A cart chosen in Base's shop is Base's items: Optimism's item #1 is another item
// at another price, so the cart is kept and blocked there, and Optimism's own items are chosen from its own strip.
it('never maps a cart onto another chain’s items by tier id, and sells that chain’s own items at their own price', async () => {
  const creditReads = twoChainShop({ opInventory: inventory => inventory });
  await twoChainCard(650);
  const onOptimism = ([, args]) => args.chainId === 10 && args.projectId === 651n && args.tiers;
  await vi.waitFor(() => expect(feedbackText()).toContain('Your cart is from Base. Use the chain picker to return'), { timeout: 5000 });
  await settle(600); // past the quote debounce
  expect(runtime.prepare.mock.calls.some(([, args]) => args.chainId === 10)).toBe(false);
  expect(payButton().disabled).toBe(true);
  expect(document.querySelectorAll('.paybox-nft-row')).toHaveLength(1); // the cart is still listed as chosen
  expect(document.querySelector('.paybox-nft-unit')).toBeNull(); // Optimism's item #1 never prices Base's row
  expect(document.querySelector('.paybox-amount-row input').value).toBe('');
  expect([...document.querySelectorAll('.paybox-feedback button')].some(button => button.textContent.startsWith('Switch to'))).toBe(false);
  // Optimism's shop is browsed with Optimism's prices, and nothing in it is preselected by id.
  await vi.waitFor(() => expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(2));
  expect(document.querySelectorAll('.paybox-shop-item.selected')).toHaveLength(0);
  expect(document.querySelector('.paybox-shop-item .paybox-shop-price').textContent).toContain('0.02');
  document.querySelector('.paybox-shop-item .paybox-shop-thumb').click(); // no adding while another chain's cart is held
  expect(document.querySelectorAll('.paybox-shop-item.selected')).toHaveLength(0);
  clearCartButton().click();
  expect(document.querySelectorAll('.paybox-nft-row')).toHaveLength(0);
  document.querySelector('.paybox-shop-item .paybox-shop-thumb').click();
  await vi.waitFor(() => expect(runtime.prepare.mock.calls.some(onOptimism)).toBe(true), { timeout: 5000 });
  const opCalls = runtime.prepare.mock.calls.filter(onOptimism);
  expect(opCalls.every(([, args]) => args.tiers.metadataIdTarget === ID_TARGET_OP)).toBe(true);
  expect(opCalls.at(-1)[1].amount).toBe(2n * 10n ** 16n); // Optimism's own tier price
  expect([...document.querySelectorAll('.paybox-nft-row .paybox-nft-unit')].map(node => node.textContent)).toEqual(['0.02 ETH']);
  expect(creditReads.filter(([chainId]) => chainId === 10).every(([, hook]) => hook === HOOK_OP)).toBe(true);
  expect(creditReads.some(([chainId]) => chainId === 10)).toBe(true);
});

it('blocks checkout on a chain whose shop cannot be read, and Retry reads it again', async () => {
  let fail = true;
  twoChainShop({ opInventory: inventory => { if (fail) throw new Error('RPC unavailable'); return inventory; } });
  await twoChainCard(652);
  const onOptimism = ([, args]) => args.chainId === 10 && args.projectId === 653n && args.tiers;
  await vi.waitFor(() => expect(document.querySelector('.paybox-feedback').textContent).toContain('Could not read the shop on Optimism.'), { timeout: 5000 });
  expect(payButton().disabled).toBe(true);
  expect(runtime.prepare.mock.calls.some(onOptimism)).toBe(false);
  payButton().disabled = false; payButton().click();
  await vi.waitFor(() => expect(document.querySelector('.paybox-status').textContent).toBe('Could not read the shop on Optimism. Retry.'));
  expect(confirmButton()).toBeFalsy();
  fail = false;
  [...document.querySelectorAll('.paybox-feedback button')].find(b => b.textContent === 'Try again').click();
  // The shop is read now: the cart is Base's, so it stays blocked here rather than becoming Optimism's item #1.
  await vi.waitFor(() => expect(feedbackText()).toContain('Your cart is from Base. Use the chain picker to return'), { timeout: 5000 });
  expect(runtime.prepare.mock.calls.some(onOptimism)).toBe(false);
  expect(payButton().disabled).toBe(true);
  expect(clearCartButton()).toBeTruthy();
});

it('reads the selected chain’s shop even when the home chain’s items cannot be read', async () => {
  twoChainShop({ opInventory: inventory => inventory });
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(async call => {
    if (call.functionName === 'tiersOf' && call.fixtureChainId === 8453) throw new Error('RPC unavailable');
    return base(call);
  });
  mountPayCard(renderPayCard({ id: 654, chainId: 8453, ruleset: { start: 0, weight: 10n ** 18n }, isRevnet: false,
    idByChain: { 8453: 654, 10: 655 }, chains: [{ id: 10, name: 'Optimism' }, { id: 8453, name: 'Base' }] }));
  await vi.waitFor(() => expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(2), { timeout: 5000 });
  document.querySelector('.paybox-shop-item .paybox-shop-thumb').click(); // Optimism's own item, from Optimism's strip
  await vi.waitFor(() => expect(runtime.prepare.mock.calls.some(([, args]) => args.chainId === 10 && args.projectId === 655n
    && args.tiers?.metadataIdTarget === ID_TARGET_OP)).toBe(true), { timeout: 5000 });
});

it('keeps a cart of unknown origin out of every checkout', async () => {
  twoChainShop({ opInventory: inventory => inventory });
  const cart = makeNftCart(); cart.set(1, 1); // an id with no collection behind it
  mountPayCard(renderPayCard({ id: 656, chainId: 8453, ruleset: { start: 0, weight: 10n ** 18n }, isRevnet: false,
    idByChain: { 8453: 656, 10: 657 }, chains: [{ id: 8453, name: 'Base' }, { id: 10, name: 'Optimism' }] }, cart));
  await vi.waitFor(() => expect(feedbackText()).toContain('Your cart is from a different collection.'), { timeout: 5000 });
  await settle(600);
  expect(runtime.prepare.mock.calls.some(([, args]) => args.tiers)).toBe(false);
  expect(payButton().disabled).toBe(true);
  expect(cart.entries()).toEqual({ 1: 1 });
});

it('keeps an ordinary payment’s open review when the shop finishes loading', async () => {
  const items = deferred();
  runtime.inventory.mockImplementation(async (_client, args) => {
    const inventory = { protocol: 'jb721', hook: HOOK, store: STORE, metadataIdTarget: ID_TARGET, blockNumber: 1n, nextStartingId: null,
      pricing: { currency: 61166, decimals: 18 }, ruleset: { metadata: { useDataHookForCashOut: false } },
      capabilities: { genericPay: true, genericCashOut: true, manageTiers: true }, tiers: [] };
    return args.tierLimit === 1 ? inventory : items.promise.then(() => inventory);
  });
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(async call => {
    switch (call.functionName) {
      case 'controllerOf': return '0x' + '75'.repeat(20);
      case 'currentRulesetOf': return [{ id: 1n }, { useDataHookForPay: true, dataHook: HOOK, useDataHookForCashOut: false, metadata: 0 }];
      case 'tokenUriResolverOf': return '0x' + '00'.repeat(20);
      case 'maxTierIdOf': return 2n;
      case 'tiersOf': return TIERS;
      case 'payCreditsOf': return 0n;
      default: return base(call);
    }
  });
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  await card(656); type('1'); await quoted('9');
  await review();
  items.resolve();
  await vi.waitFor(() => expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(2), { timeout: 5000 });
  await new Promise(resolve => setTimeout(resolve, 600)); // past the quote debounce
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  expect(() => runtime.execute.mock.lastCall[0].assertWriteState()).not.toThrow();
});

it('starts Pay with the verified cart price when an item is added while entering a separate top-up', async () => {
  const shop = liveShop();
  await shopCard(812, makeNftCart());
  const mode = document.querySelector('.paybox-mode');
  mode.value = 'addbalance'; mode.dispatchEvent(new Event('change'));
  type('4');
  const credits = deferred(); shop.credits = credits.promise;
  const preview = document.querySelector('.paybox-shop');
  expect(preview.style.display).not.toBe('none');
  preview.querySelector('.paybox-shop-thumb').click();
  expect(mode.value).toBe('pay');
  const amount = document.querySelector('.paybox-amount');
  expect(amount.value).toBe('');
  credits.resolve(2n * 10n ** 15n);
  await vi.waitFor(() => expect(amount.value).toBe('0.008'));
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
    projectId: 812n, amount: 8n * 10n ** 15n, tiers: { tierIdsToMint: [1n] },
  }));
  mode.value = 'addbalance'; mode.dispatchEvent(new Event('change'));
  type('2');
  preview.querySelector('.paybox-shop-stepbtn').click();
  expect(mode.value).toBe('addbalance');
  expect(amount.value).toBe('2');
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('keeps Add to balance usable when another chain’s shop cannot be read', async () => {
  twoChainShop({ opInventory: () => { throw new Error('RPC unavailable'); } });
  await twoChainCard(658);
  const mode = document.querySelector('.paybox-mode');
  mode.value = 'addbalance'; mode.dispatchEvent(new Event('change'));
  type('1');
  await vi.waitFor(() => expect(document.querySelector('.paybox-feedback').textContent).toContain('Adds to the project balance'), { timeout: 5000 });
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(document.querySelector('.paybox-amount-row input').value).toBe('1');
  expect(payButton().disabled).toBe(false);
  expect(document.querySelector('.paybox-curr-wrap').textContent).not.toBe('Unavailable');
});

it('keeps an open review on another chain when the home chain’s items finish loading', async () => {
  const homeItems = deferred();
  twoChainShop({ opInventory: inventory => inventory });
  const inventoryOf = runtime.inventory.getMockImplementation();
  runtime.inventory.mockImplementation(async (client, args) => (Number(args.chainId) === 8453 && args.tierLimit !== 1
    ? homeItems.promise.then(() => inventoryOf(client, args)) : inventoryOf(client, args)));
  const cart = makeNftCart(); cart.set(1, 1, { chainId: 10, hook: HOOK_OP });
  mountPayCard(renderPayCard({ id: 660, chainId: 8453, ruleset: { start: 0, weight: 10n ** 18n }, isRevnet: false,
    idByChain: { 8453: 660, 10: 661 }, chains: [{ id: 10, name: 'Optimism' }, { id: 8453, name: 'Base' }] }, cart));
  await vi.waitFor(() => expect(runtime.prepare.mock.calls.some(([, args]) => args.projectId === 661n && args.tiers?.metadataIdTarget === ID_TARGET_OP)).toBe(true), { timeout: 5000 });
  await vi.waitFor(() => expect(payButton().disabled).toBe(false));
  await review();
  homeItems.resolve();
  await vi.waitFor(() => expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(2), { timeout: 5000 });
  await new Promise(resolve => setTimeout(resolve, 600));
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  expect(() => runtime.execute.mock.lastCall[0].assertWriteState()).not.toThrow();
});

// A collection stays configured (and listed) whatever the current ruleset does. It is sold only while the chain's
// current ruleset pays through it. `live` is what the chain says now: a test changes it while the page is open.
const OMNI = getAddress('JBOmnichainDeployer', 8453), REVO = getAddress('REVOwner', 8453);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
function liveShop() {
  vi.stubGlobal('fetch', noIndexer);
  const live = { useDataHookForPay: true, dataHook: HOOK, hook: HOOK, idTarget: ID_TARGET, omniHook: HOOK, revHook: HOOK, credits: 0n,
    pricing: { currency: 61166, decimals: 18 }, tiers: TIERS, ruleset: { metadata: { useDataHookForCashOut: false } }, rulesetReads: 0 };
  runtime.inventory.mockImplementation(async () => ({ protocol: 'jb721', hook: live.hook, store: STORE, metadataIdTarget: live.idTarget, blockNumber: 1n, nextStartingId: null,
    pricing: live.pricing, ruleset: live.ruleset, capabilities: { genericPay: true, genericCashOut: true, manageTiers: true }, tiers: [] }));
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(async call => {
    switch (call.functionName) {
      case 'controllerOf': return '0x' + '75'.repeat(20);
      case 'currentRulesetOf': live.rulesetReads++; return [{ id: 7n }, { useDataHookForPay: live.useDataHookForPay, dataHook: live.dataHook, useDataHookForCashOut: false, metadata: 0 }];
      case 'tiered721HookOf': return same(call.address, REVO) ? live.revHook : [call.args[1] === 7n ? live.omniHook : '0x' + '00'.repeat(20), false];
      case 'tokenUriResolverOf': return '0x' + '00'.repeat(20);
      case 'maxTierIdOf': return BigInt(live.tiers.length);
      case 'tiersOf': return live.tiers;
      case 'payCreditsOf': return live.credits;
      case 'PRICES': return getAddress('JBPrices', 8453);
      case 'flagsOf': return { preventOverspending: !!live.preventOverspending };
      case 'pricePerUnitOf': return 10n ** BigInt(call.args[3]);
      default: return base(call);
    }
  });
  runtime.prepare.mockImplementation(async (_, args) => ({
    ...(args.tiers ? prepared(buildUserPayMetadata({ chainId: 8453, tiers: args.tiers, minimumSwapAmountOut: 0n }), 1n) : prepared('0xaa', 900n * 10n ** 18n)),
    payHooks: args.includePayHooks && live.useDataHookForPay ? [live.hook] : [],
  }));
  return live;
}
async function shopCard(id, cart, tierCount = 2) {
  mountPayCard(renderPayCard({ id, chainId: 8453, ruleset: { start: 0, weight: 10n ** 18n }, isRevnet: false }, cart));
  await vi.waitFor(() => expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(tierCount), { timeout: 5000 });
  await vi.waitFor(() => expect(runtime.contractRead.mock.calls.some(([c]) => c.functionName === 'accountingContextsOf')).toBe(true));
  await settle(0);
}
const dialogStatus = () => [...document.querySelectorAll('.tx-confirm-status')].at(-1)?.textContent || '';
// The review with its terminal, balance and sale checks passed: Confirm is unlocked.
async function reviewed() { await review(); await vi.waitFor(() => expect(confirmButton().disabled).toBe(false), { timeout: 5000 }); }
async function addFirstItem() {
  document.querySelector('.paybox-shop-item .paybox-shop-thumb').click();
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1].tiers?.tierIdsToMint).toEqual([1n]), { timeout: 5000 });
  await settle(50); // the quote lands
}
// Read the credit once, whether the checkout presents it on its own or as an alternative to available items.
function newCredits() {
  const standalone = [...document.querySelectorAll('.paybox-shop-credits')].map(line => line.textContent.match(/^(.+) of shop credits$/)?.[1]);
  const combined = suggestionHeading()?.match(/^(.+) in shop credits you could put toward these:$/);
  const amounts = combined ? [...standalone, combined[1]] : standalone;
  expect(amounts.length).toBeLessThan(2);
  return amounts[0];
}

it('adds suggested items only on click and reviews the original payment with the net shop credits of the actual cart', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.tiers = TIERS.map(t => ({ ...t, remainingSupply: 1 }));
  shop.credits = 2n * 10n ** 15n;
  await shopCard(851, cart);
  const collection = { chainId: 8453, hook: HOOK };
  const art = 'https://example.com/orange.png';
  cart.setImage(2, art, collection);
  cart.setName(2, 'Orange', collection);
  cart.setImage(1, 'https://example.com/wrong-collection.png', { ...collection, chainId: 10 });
  type('0.052');
  await vi.waitFor(() => expect(suggestedRows()).toHaveLength(2));
  const preview = suggestionBox();
  const [orange, other] = preview.querySelectorAll('.paybox-suggestion-item');
  expect(orange.lastChild.textContent).toBe('Add');
  expect(orange.lastChild.getAttribute('aria-label')).toBe('Add 1 × Orange');
  expect(orange.textContent).toContain('1 × Orange');
  expect([orange, other].map(row => row.querySelector('.paybox-nft-unit').textContent)).toEqual(['0.03 ETH', '0.01 ETH']);
  expect(orange.querySelector('img').src).toBe(art);
  expect(other.textContent).toContain('1 × Item 1');
  expect(other.querySelector('img')).toBeNull();
  expect(other.querySelector('.shop-tier-ph').textContent).toBe('#1');
  orange.querySelector('img').dispatchEvent(new Event('error'));
  expect(orange.querySelector('.shop-tier-ph').textContent).toBe('#2');
  expect(orange.textContent).toContain('1 × Orange');
  cart.setImage(1, 'https://example.com/blue.png', collection);
  cart.setName(1, 'Blue', collection);
  await vi.waitFor(() => {
    const blue = suggestedRows()[1];
    expect(blue.textContent).toContain('1 × Blue');
    expect(blue.querySelector('img').src).toBe('https://example.com/blue.png');
  });
  // Nothing is selected yet: the whole payment earns credits, and the 0.002 ETH already held is not new.
  await vi.waitFor(() => expect(newCredits()).toBe('0.052 ETH'));
  expect(suggestionHeading()).toBe('0.052 ETH in shop credits you could put toward these:');
  expect(document.querySelector('.paybox-shop-credits')).toBeNull();
  expect(cart.entries()).toEqual({});
  expect(runtime.execute).not.toHaveBeenCalled();
  (await suggestedAdd('1 × Orange')).click();
  expect(cart.entries()).toEqual({ 2: 1 });
  await vi.waitFor(() => {
    const group = document.querySelector('[aria-label="Selected NFTs"]');
    expect(group?.firstElementChild.textContent).toBe('and');
    expect(group.textContent).toContain('Orange');
    expect(group.previousElementSibling.querySelector('.paybox-yg-val')).toBeTruthy();
    expect(group.nextElementSibling).toBe(suggestionBox());
    expect(suggestionHeading()).toBe('0.022 ETH in shop credits you could put toward these:');
  });
  (await suggestedAdd('1 × Blue')).click();
  expect(cart.entries()).toEqual({ 1: 1, 2: 1 });
  expect(suggestedRows()).toEqual([]);
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
    amount: 52n * 10n ** 15n, tiers: { tierIdsToMint: [1n, 2n] },
  }));
  // 0.052 paid less the full 0.04 of items: existing credits are not subtracted from the cost first.
  await vi.waitFor(() => expect(newCredits()).toBe('0.012 ETH'), { timeout: 5000 });
  expect(document.querySelector('.paybox-feedback').textContent).not.toMatch(/additional project payment/i);
  expect(document.querySelector('.paybox-amount').value).toBe('0.052');
  await reviewed();
  expect(runtime.execute).not.toHaveBeenCalled();
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect(tx.args[2]).toBe(52n * 10n ** 15n);
  const readsBeforeReceipt = runtime.contractRead.mock.calls.filter(([call]) => call.functionName === 'tiersOf').length;
  shop.tiers = shop.tiers.map(t => ({ ...t, remainingSupply: 0 }));
  tx.onSuccess('Payment confirmed', { chainId: 8453 });
  expect(cart.entries()).toEqual({});
  type('0.052');
  await vi.waitFor(() => expect(runtime.contractRead.mock.calls.filter(([call]) => call.functionName === 'tiersOf').length).toBeGreaterThan(readsBeforeReceipt));
  await quoted('900');
  expect(suggestedRows()).toEqual([]);
});

const suggestedRows = () => [...document.querySelectorAll('.paybox-suggestion-item')];
const suggestedLabels = () => suggestedRows().map(row => row.querySelector('.paybox-nft-label').textContent);
const unitPrices = rows => [...document.querySelectorAll(rows + ' .paybox-nft-unit')].map(node => node.textContent);
const suggestionBox = () => suggestedRows()[0]?.closest('.paybox-nft-summary');
const suggestionHeading = () => suggestionBox()?.querySelector('.paybox-yg-label').textContent;
// The enabled Add of the offered row with this label, once the offer for the cart as it stands has settled.
async function suggestedAdd(label) {
  let button;
  await vi.waitFor(() => {
    button = suggestedRows().find(row => row.querySelector('.paybox-nft-label').textContent === label)?.querySelector('button');
    expect(button?.disabled).toBe(false);
  }, { timeout: 5000 });
  return button;
}
const checkoutSummary = () => [...document.querySelectorAll('.paybox-nft-summary')].at(-1).textContent;
const amountValue = () => document.querySelector('.paybox-amount').value;
const payStatus = () => document.querySelector('.paybox-status').textContent;
const stripItem = index => document.querySelectorAll('.paybox-shop-item')[index];
const COLLECTION = { chainId: 8453, hook: HOOK };
// Three tiers with one unit each: 0.03, 0.02 and 0.01 ETH, offered in that order.
function threeTiers(shop) {
  shop.tiers = [...TIERS, { ...TIERS[0], id: 3n, price: 2n * 10n ** 16n }].map(t => ({ ...t, remainingSupply: 1 }));
}

it.each(['credit', 'items'])('combines the checkout alternatives when %s is verified first', async first => {
  const shop = liveShop(), reserves = deferred(), quote = deferred();
  shop.tiers = [{ ...TIERS[0], initialSupply: 4, remainingSupply: 2, reserveFrequency: 1, reserveBeneficiary: HOOK }];
  const read = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(call => call.functionName === 'numberOfReservesMintedFor' ? reserves.promise : read(call));
  runtime.prepare.mockReturnValue(quote.promise);
  await shopCard(first === 'credit' ? 99701 : 99702, makeNftCart(), 1);
  type('0.01');
  const preparedPayment = { ...prepared('0xaa', 0n), preview: { beneficiaryTokenCount: 0n, reservedTokenCount: 0n }, payHooks: [HOOK] };
  if (first === 'credit') {
    quote.resolve(preparedPayment);
    await vi.waitFor(() => expect(document.querySelector('.paybox-shop-credits')?.textContent).toBe('0.01 ETH of shop credits'));
    expect(suggestedRows()).toEqual([]);
    reserves.resolve(1n);
  } else {
    reserves.resolve(1n);
    await vi.waitFor(() => expect(suggestionHeading()).toBe('Paying could also get you'));
    expect(newCredits()).toBeUndefined();
    quote.resolve(preparedPayment);
  }
  await vi.waitFor(() => expect(suggestionHeading()).toBe('0.01 ETH in shop credits you could put toward these:'));
  expect(suggestedLabels()).toEqual(['1 × Item 1']);
  expect([...document.querySelectorAll('.paybox-feedback .paybox-yg-label')].map(node => node.textContent)).toEqual([suggestionHeading()]);
  expect(document.querySelector('.paybox-shop-credits')).toBeNull();
});

it('shows every suggested tier with its own Add and adds nothing until one is clicked', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.tiers = Array.from({ length: 5 }, (_, i) => ({ ...TIERS[0], id: BigInt(i + 1), remainingSupply: 1 }));
  await shopCard(858, cart, 5);
  type('0.06');
  await vi.waitFor(() => expect(suggestedLabels()).toEqual([1, 2, 3, 4, 5].map(id => '1 × Item ' + id)));
  expect(suggestionBox().querySelector('details')).toBeNull();
  // One Add per row and no action for the whole offer.
  expect(suggestedRows().map(row => row.querySelector('button').textContent)).toEqual(Array(5).fill('Add'));
  expect(suggestionBox().querySelectorAll('button')).toHaveLength(5);
  expect(cart.entries()).toEqual({});
});

it('adds one suggested tier, keeps the others on offer at the entered amount, then adds the rest one by one', async () => {
  const shop = liveShop(), cart = makeNftCart();
  threeTiers(shop);
  await shopCard(859, cart, 3);
  type('0.07');
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 2', '1 × Item 3', '1 × Item 1']));
  const first = suggestedRows()[0].querySelector('button');
  first.click();
  first.click(); // a repeated click on the replaced row adds nothing
  expect(cart.entries()).toEqual({ 2: 1 });
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 3', '1 × Item 1']), { timeout: 5000 });
  // Only the item in the cart is charged: the two still on offer earn nothing until they are added.
  await vi.waitFor(() => expect(newCredits()).toBe('0.04 ETH'), { timeout: 5000 });
  expect(suggestionHeading()).toBe('0.04 ETH in shop credits you could put toward these:');
  expect(document.querySelector('.paybox-amount').value).toBe('0.07');
  const stale = await suggestedAdd('1 × Item 3');
  stale.click();
  stale.click();
  expect(cart.entries()).toEqual({ 2: 1, 3: 1 });
  (await suggestedAdd('1 × Item 1')).click();
  expect(cart.entries()).toEqual({ 1: 1, 2: 1, 3: 1 });
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
    amount: 7n * 10n ** 16n, tiers: { tierIdsToMint: [1n, 2n, 3n] },
  }));
  await settle(600);
  expect(suggestedRows()).toEqual([]);
  expect(document.querySelector('.paybox-amount').value).toBe('0.07');
  expect(document.querySelector('.paybox-shop-credits').textContent).toBe('0.01 ETH of shop credits');
  expect(document.querySelector('.paybox-feedback').textContent).not.toMatch(/additional project payment/i);
  expect(runtime.execute).not.toHaveBeenCalled();
});

it.each(['a manual cart edit', 'a retyped amount'])('keeps the typed amount and offers what it still affords after %s', async change => {
  const shop = liveShop(), cart = makeNftCart(), manual = change === 'a manual cart edit';
  threeTiers(shop);
  await shopCard(manual ? 860 : 861, cart, 3);
  type('0.07');
  await vi.waitFor(() => expect(suggestedRows()).toHaveLength(3));
  suggestedRows()[0].querySelector('button').click();
  await vi.waitFor(() => expect(suggestedRows()).toHaveLength(2), { timeout: 5000 });
  if (manual) cart.set(3, 1, COLLECTION);
  else { type('0.05'); expect(suggestedRows()).toEqual([]); } // the offer worked out for the old amount goes at once
  await vi.waitFor(() => expect(suggestedLabels()).toEqual([manual ? '1 × Item 1' : '1 × Item 3']), { timeout: 5000 });
  expect(cart.entries()).toEqual(manual ? { 2: 1, 3: 1 } : { 2: 1 });
  expect(amountValue()).toBe(manual ? '0.07' : '0.05');
  await vi.waitFor(() => expect(suggestionHeading()).toBe('0.02 ETH in shop credits you could put toward these:'), { timeout: 5000 });
  expect(document.querySelector('.paybox-shop-credits')).toBeNull();
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('offers more for the typed amount after an item is added, one is removed and the amount is edited, and pays that amount', async () => {
  liveShop();
  const cart = makeNftCart();
  await shopCard(870, cart); // item 1 is 0.01 ETH, item 2 is 0.03 ETH
  stripItem(0).querySelector('.paybox-shop-thumb').click();
  stripItem(1).querySelector('.paybox-shop-thumb').click();
  await vi.waitFor(() => expect(amountValue()).toBe('0.04'), { timeout: 5000 }); // never typed: the cart sets its own amount
  stripItem(1).querySelector('.paybox-shop-stepbtn').click();
  await vi.waitFor(() => expect(amountValue()).toBe('0.01'));
  expect(cart.entries()).toEqual({ 1: 1 });
  await settle(600);
  expect(suggestedRows()).toEqual([]); // no offer for an amount the payer never entered
  type('0.075');
  // 0.065 is left after the held item: two of the dearest item, and nothing more of the held one.
  await suggestedAdd('2 × Item 2');
  expect(suggestedLabels()).toEqual(['2 × Item 2']);
  await vi.waitFor(() => expect(suggestionHeading()).toBe('0.065 ETH in shop credits you could put toward these:'), { timeout: 5000 });
  expect(cart.entries()).toEqual({ 1: 1 });
  (await suggestedAdd('2 × Item 2')).click();
  expect(cart.entries()).toEqual({ 1: 1, 2: 2 });
  expect(amountValue()).toBe('0.075');
  type('0.085');
  // The cart keeps what it holds. The new amount affords one more of an item it already has.
  const more = await suggestedAdd('1 × Item 1');
  expect(suggestedLabels()).toEqual(['1 × Item 1']);
  more.click();
  expect(cart.entries()).toEqual({ 1: 2, 2: 2 });
  expect(amountValue()).toBe('0.085');
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
    amount: 85n * 10n ** 15n, tiers: { tierIdsToMint: [1n, 1n, 2n, 2n] },
  }), { timeout: 5000 });
  await settle(50);
  expect(suggestedRows()).toEqual([]);
  await vi.waitFor(() => expect(newCredits()).toBe('0.005 ETH'), { timeout: 5000 });
  expect(runtime.execute).not.toHaveBeenCalled(); // no cart edit, Add or amount edit reached the wallet
  await reviewed(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect(tx.args[2]).toBe(85n * 10n ** 15n);
  expect(mintedTierIds(tx.args[6])).toEqual([1, 1, 2, 2]);
});

it('keeps a typed amount that does not cover a manual selection, and says so instead of raising it', async () => {
  liveShop();
  const cart = makeNftCart();
  await shopCard(877, cart);
  type('0.02');
  cart.set(2, 1, COLLECTION);
  await vi.waitFor(() => expect(checkoutSummary()).toContain('Still needed0.01 ETH'), { timeout: 5000 });
  await vi.waitFor(async () => {
    payButton().click();
    await settle(20);
    expect(payStatus()).toBe('The selected items now cost more than your entered amount. Adjust the amount or your cart.');
  }, { timeout: 5000 });
  expect(amountValue()).toBe('0.02');
  expect(suggestedRows()).toEqual([]);
  expect(confirmButton()).toBeFalsy();
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('keeps the amount, currency and rows in place through a cart-only edit, and reviews nothing until its credits are read again', async () => {
  const shop = liveShop(), cart = makeNftCart();
  await shopCard(871, cart);
  await addFirstItem();
  expect(amountValue()).toBe('0.01');
  const currency = () => document.querySelector('.paybox-curr-wrap').textContent;
  const shown = currency();
  const credits = deferred(); shop.credits = credits.promise;
  stripItem(0).querySelectorAll('.paybox-shop-stepbtn')[1].click(); // a second one of the same item
  // At the click, before any read lands: the cart's amount follows at the verified terms and nothing blanks out.
  expect(cart.entries()).toEqual({ 1: 2 });
  expect(amountValue()).toBe('0.02');
  expect(currency()).toBe(shown);
  expect(feedbackText()).not.toContain('still loading');
  expect(feedbackText()).not.toContain('Checking');
  expect(document.querySelector('.paybox-nft-row .paybox-nft-label').textContent).toContain('×2');
  expect(checkoutSummary()).toContain('Items0.02 ETH');
  expect(payButton().disabled).toBe(false);
  // The quote for one item is not shown as the quote for two.
  expect([...document.querySelectorAll('.paybox-yg-val')].map(node => node.textContent)).toEqual(['…']);
  payButton().click();
  await vi.waitFor(() => expect(payStatus()).toMatch(/Your shop credit is still loading|Payment currencies are still being checked/));
  expect(confirmButton()).toBeFalsy();
  credits.resolve(4n * 10n ** 15n); // the credit changed since it was shown
  await vi.waitFor(() => expect(amountValue()).toBe('0.016'));
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
    amount: 16n * 10n ** 15n, tiers: { tierIdsToMint: [1n, 1n] },
  }), { timeout: 5000 });
  expect(runtime.prepare.mock.calls.some(([, args]) => args.amount === 2n * 10n ** 16n)).toBe(false);
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('reads the price again behind the shown one on a cart edit, and never reviews at the old price', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.pricing = { currency: 2, decimals: 6 };
  shop.tiers = TIERS.map((t, i) => ({ ...t, price: BigInt(i + 1) * 1_000_000n }));
  let price = Promise.resolve(2n * 10n ** 15n); // 0.002 ETH per USD
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(call => call.functionName === 'pricePerUnitOf' ? price : base(call));
  await shopCard(872, cart);
  await addFirstItem();
  expect(amountValue()).toBe('0.002');
  const currency = () => document.querySelector('.paybox-curr-wrap').textContent;
  const shown = currency();
  const feed = deferred(); price = feed.promise;
  stripItem(0).querySelectorAll('.paybox-shop-stepbtn')[1].click();
  expect(amountValue()).toBe('0.004');
  expect(currency()).toBe(shown);
  expect(feedbackText()).not.toContain('Checking');
  payButton().click();
  await vi.waitFor(() => expect(payStatus()).toBe('Payment currencies are still being checked…'));
  expect(confirmButton()).toBeFalsy();
  feed.resolve(3n * 10n ** 15n);
  await vi.waitFor(() => expect(amountValue()).toBe('0.006'));
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
    amount: 6n * 10n ** 15n, tiers: { tierIdsToMint: [1n, 1n] },
  }), { timeout: 5000 });
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('rechecks an expired offer against the items the cart already holds, and replays nothing when their terms changed', async () => {
  const shop = liveShop(), cart = makeNftCart();
  threeTiers(shop);
  await shopCard(875, cart, 3);
  cart.set(1, 1, COLLECTION);
  await vi.waitFor(() => expect(amountValue()).toBe('0.01'), { timeout: 5000 });
  type('0.06');
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 2', '1 × Item 3']), { timeout: 5000 });
  const oldAdd = suggestedRows()[0].querySelector('button');
  // Only the held item's discount changes: the offered rows and their prices stay the same.
  shop.tiers = shop.tiers.map(tier => tier.id === 1n ? { ...tier, discountPercent: 100 } : tier);
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 31000);
  try {
    oldAdd.click();
    await vi.waitFor(() => {
      expect(suggestedLabels()).toEqual(['1 × Item 2', '1 × Item 3']);
      expect(suggestedRows()[0].querySelector('button')).not.toBe(oldAdd);
      expect(suggestedRows()[0].querySelector('button').disabled).toBe(false);
    }, { timeout: 5000 });
    expect(cart.entries()).toEqual({ 1: 1 });
    expect(amountValue()).toBe('0.06');
    suggestedRows()[0].querySelector('button').click();
    expect(cart.entries()).toEqual({ 1: 1, 2: 1 });
    expect(runtime.execute).not.toHaveBeenCalled();
  } finally { clock.mockRestore(); }
});

it('offers a kept cart only additions an exact-payment shop would accept', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.preventOverspending = true;
  shop.tiers = TIERS.map(t => ({ ...t, remainingSupply: 1 }));
  await shopCard(876, cart);
  cart.set(2, 1, COLLECTION);
  await vi.waitFor(() => expect(amountValue()).toBe('0.03'), { timeout: 5000 });
  type('0.045');
  await vi.waitFor(() => expect(feedbackText()).toContain('This shop only takes exact payments.'), { timeout: 5000 });
  await settle(600);
  expect(suggestedRows()).toEqual([]); // 0.005 would be left over whatever is added
  type('0.04');
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 1']), { timeout: 5000 });
  expect(suggestionHeading()).toBe('Paying could also get you');
  expect(amountValue()).toBe('0.04');
  expect(cart.entries()).toEqual({ 2: 1 });
});

// A shop priced in currency ID 0 is not priced in ETH (currency 1). An ETH-denominated payment reaches it only
// through a JBPrices feed from 1 to 0, never one to one.
it.each([['no feed', false], ['a feed', true]])('prices a currency 0 shop for a currency 1 payment only through a verified feed: %s', async (_, hasFeed) => {
  contexts = [{ token: NATIVE, decimals: 18, currency: 1 }];
  const shop = liveShop(), cart = makeNftCart();
  shop.pricing = { currency: 0, decimals: 18 };
  const base = runtime.contractRead.getMockImplementation(), feeds = [];
  runtime.contractRead.mockImplementation(call => {
    if (call.functionName !== 'pricePerUnitOf') return base(call);
    feeds.push(call.args.slice(1, 3));
    return hasFeed ? Promise.resolve(2n * 10n ** 18n) : Promise.reject(new Error('JBPrices_PriceFeedNotFound'));
  });
  await shopCard(hasFeed ? 874 : 873, cart);
  stripItem(0).querySelector('.paybox-shop-thumb').click(); // 0.01 of currency 0
  if (hasFeed) {
    await vi.waitFor(() => expect(amountValue()).toBe('0.02'), { timeout: 5000 }); // at 2 ETH per unit
    await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
      amount: 2n * 10n ** 16n, tiers: { tierIdsToMint: [1n] },
    }), { timeout: 5000 });
  } else {
    await vi.waitFor(() => expect(document.querySelector('.paybox-curr-wrap').textContent).toBe('Unavailable'), { timeout: 5000 });
    await settle(600); // past the quote debounce
    expect(amountValue()).toBe('');
    expect(payButton().disabled).toBe(true);
    expect(runtime.prepare.mock.calls.some(([, args]) => args.tiers)).toBe(false);
  }
  expect(feeds.some(([from, to]) => from === 1n && to === 0n)).toBe(true);
  expect(cart.entries()).toEqual({ 1: 1 });
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('adds only what a held cart leaves room for: its stock, funds, credits and share of the batch bound count once', async () => {
  const tier = (id, price, remaining, extra = {}) => ({ id, price, remaining, initial: remaining, flags: {}, ...extra });
  const shop = { purchasable: true, configFlags: { preventOverspending: false }, tiers: [
    tier(1, 10n, 3), tier(2, 30n, 2), tier(3, 20n, 5, { flags: { cantBuyWithCredits: true } }),
  ] };
  const plan = async (value, credits, held) => { const p = await suggestNftCart(shop, value, credits, undefined, held); return p && [p.entries, p.due]; };
  expect(await plan(75n, 0n, { 1: 1 })).toEqual([[{ id: 2, qty: 2 }], 70n]); // other tiers, dearest first
  expect(await plan(25n, 0n, { 1: 1 })).toEqual([[{ id: 1, qty: 1 }], 20n]); // more of a tier it already holds
  expect(await plan(100n, 0n, { 2: 2 })).toEqual([[{ id: 3, qty: 2 }], 100n]); // a held tier's stock is spent
  // The held items take the eligible credit: it does not also pay toward a 30 item.
  expect(await plan(20n, 20n, { 1: 2 })).toEqual([[{ id: 3, qty: 1 }], 20n]);
  // A credit-restricted held item takes fresh funds only, and leaves the credit for an eligible addition.
  expect(await plan(30n, 20n, { 3: 1 })).toEqual([[{ id: 2, qty: 1 }], 30n]);
  expect(await plan(20n, 0n, { 2: 1 })).toBeNull(); // the amount does not cover what is held
  expect(await plan(100n, 0n, { 2: 3 })).toBeNull(); // more held than is in stock
  expect(await plan(100n, 0n, { 9: 1 })).toBeNull(); // not an item of this shop
  shop.configFlags.preventOverspending = true;
  expect(await plan(40n, 0n, { 1: 1 })).toEqual([[{ id: 2, qty: 1 }], 40n]);
  expect(await plan(45n, 0n, { 1: 1 })).toBeNull(); // 5 would be left over
  shop.configFlags.preventOverspending = false;
  shop.tiers = [tier(1, 2n, 500)];
  expect(await plan(10000n, 0n, { 1: 90 })).toEqual([[{ id: 1, qty: 9 }], 198n]); // 99 across held and added
  expect(await plan(10000n, 0n, { 1: 99 })).toBeNull();
});

it('keeps the rest of an exact-payment offer addable, refuses a partial checkout, and pays the full offer', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.preventOverspending = true;
  shop.tiers = TIERS.map(t => ({ ...t, remainingSupply: 1 }));
  await shopCard(862, cart);
  type('0.04');
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 2', '1 × Item 1']));
  suggestedRows()[0].querySelector('button').click();
  expect(cart.entries()).toEqual({ 2: 1 });
  await vi.waitFor(() => {
    expect(suggestedLabels()).toEqual(['1 × Item 1']);
    expect(document.querySelector('.paybox-feedback').textContent).toContain('This shop only takes exact payments.');
  }, { timeout: 5000 });
  expect(document.querySelector('.paybox-amount').value).toBe('0.04');
  await vi.waitFor(async () => {
    payButton().click();
    await settle(20);
    expect(document.querySelector('.paybox-status').textContent).toContain('This shop only takes exact payments.');
  }, { timeout: 5000 });
  expect(confirmButton()).toBeUndefined();
  (await suggestedAdd('1 × Item 1')).click();
  expect(cart.entries()).toEqual({ 1: 1, 2: 1 });
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
    amount: 4n * 10n ** 16n, tiers: { tierIdsToMint: [1n, 2n] },
  }));
  await settle(50);
  expect(document.querySelector('.paybox-feedback').textContent).not.toContain('exact payments');
  expect(runtime.execute).not.toHaveBeenCalled();
  await reviewed();
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  expect(runtime.execute.mock.lastCall[0].args[2]).toBe(4n * 10n ** 16n);
});

it.each([false, true])('rechecks an expired suggestion on click, changed stock %s', async changed => {
  const shop = liveShop(), cart = makeNftCart();
  await shopCard(changed ? 854 : 855, cart);
  type('0.075');
  const old = await suggestedAdd('2 × Item 2');
  expect(suggestedLabels()).toEqual(['2 × Item 2', '1 × Item 1']);
  if (changed) shop.tiers = [TIERS[0], { ...TIERS[1], remainingSupply: 0 }];
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 31000);
  try {
    old.click();
    if (changed) {
      const fresh = await suggestedAdd('7 × Item 1');
      expect(cart.entries()).toEqual({});
      fresh.click();
      expect(cart.entries()).toEqual({ 1: 7 });
    } else {
      // The clicked row alone is replayed once its terms are confirmed; the other row stays on offer.
      await vi.waitFor(() => expect(cart.entries()).toEqual({ 2: 2 }));
      (await suggestedAdd('1 × Item 1')).click();
      expect(cart.entries()).toEqual({ 1: 1, 2: 2 });
      expect(document.querySelector('.paybox-amount').value).toBe('0.075');
      document.querySelectorAll('.paybox-shop-item')[1].querySelector('.paybox-shop-stepbtn').click();
      expect(document.querySelector('.paybox-amount').value).toBe('0.075');
      await vi.waitFor(() => expect(newCredits()).toBe('0.035 ETH'), { timeout: 5000 });
    }
    expect(runtime.execute).not.toHaveBeenCalled();
    const stockReads = runtime.contractRead.mock.calls.map(([c]) => c).filter(c => c.functionName === 'tiersOf');
    expect(stockReads.length).toBeGreaterThanOrEqual(2);
    expect(stockReads.every(c => c.blockNumber === 1n)).toBe(true);
  } finally { clock.mockRestore(); }
});

it('requires a new individual Add when discounts change the row price but preserve the bundle total', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.tiers = TIERS.map((tier, i) => ({
    ...tier, remainingSupply: 1, price: BigInt(i === 0 ? 40 : 20) * 10n ** 15n, discountPercent: i === 0 ? 50 : 100,
  }));
  await shopCard(864, cart);
  type('0.05');
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 1', '1 × Item 2']));
  const oldAdd = suggestedRows()[0].querySelector('button');
  shop.tiers = shop.tiers.map((tier, i) => ({ ...tier, discountPercent: i === 0 ? 25 : 150 }));
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 31000);
  try {
    oldAdd.click();
    await vi.waitFor(() => {
      expect(suggestedLabels()).toEqual(['1 × Item 1', '1 × Item 2']);
      expect(suggestedRows()[0].querySelector('button')).not.toBe(oldAdd);
    });
    expect(cart.entries()).toEqual({});
    suggestedRows()[0].querySelector('button').click();
    expect(cart.entries()).toEqual({ 1: 1 });
    expect(document.querySelector('.paybox-amount').value).toBe('0.05');
  } finally { clock.mockRestore(); }
});

it('uses the verified currency conversion for item choice and the net shop credits', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.pricing = { currency: 2, decimals: 6 };
  shop.tiers = TIERS.map((t, i) => ({ ...t, price: BigInt(i + 1) * 1_000_000n, remainingSupply: 1 }));
  const base = runtime.contractRead.getMockImplementation();
  const oracle = '0x' + 'bd'.repeat(20);
  runtime.contractRead.mockImplementation(call => {
    if (call.functionName === 'PRICES') return Promise.resolve(oracle);
    if (call.functionName === 'pricePerUnitOf') return Promise.resolve(call.address === oracle ? 2n * 10n ** 15n : 0n);
    return base(call);
  });
  await shopCard(856, cart);
  type('0.009');
  // 0.009 ETH at 0.002 ETH per USD is 4.5 USD, shown in the shop's own units.
  await vi.waitFor(() => { expect(suggestedLabels()).toEqual(['1 × Item 2', '1 × Item 1']); expect(newCredits()).toBe('4.5 USD'); });
  (await suggestedAdd('1 × Item 2')).click();
  (await suggestedAdd('1 × Item 1')).click();
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
    amount: 9n * 10n ** 15n, tiers: { tierIdsToMint: [1n, 2n] },
  }));
  await vi.waitFor(() => expect(newCredits()).toBe('1.5 USD'), { timeout: 5000 });
});

it('refreshes an expired selected basket before quoting new shop credits for an edited amount', async () => {
  const shop = liveShop(), cart = makeNftCart();
  await shopCard(99608, cart);
  await addFirstItem();
  type('0.02');
  await vi.waitFor(() => expect(newCredits()).toBe('0.01 ETH'));
  shop.tiers = TIERS.map(tier => tier.id === 1n ? { ...tier, price: 2n * 10n ** 16n } : tier);
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 31000);
  try {
    type('0.03');
    expect(newCredits()).toBeUndefined();
    await vi.waitFor(() => expect(newCredits()).toBe('0.01 ETH'), { timeout: 5000 });
    expect(amountValue()).toBe('0.03');
  } finally { clock.mockRestore(); }
});

it('offers no cross-currency items when the hook has no oracle, even if the project has a price', async () => {
  const shop = liveShop();
  shop.pricing = { currency: 2, decimals: 6 };
  shop.tiers = TIERS.map(tier => ({ ...tier, price: 1_000_000n }));
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(call => {
    if (call.functionName === 'PRICES') return Promise.resolve('0x' + '00'.repeat(20));
    if (call.functionName === 'pricePerUnitOf') return Promise.resolve(10n ** 15n);
    return base(call);
  });
  await shopCard(99606, makeNftCart());
  type('0.004');
  await quoted('900');
  expect(suggestedLabels()).toEqual([]);
  expect(newCredits()).toBeUndefined();
});

it('shows a credit-only receipt for a payment that issues no tokens, and drops it while a new quote is pending or for a top-up', async () => {
  const shop = liveShop();
  shop.tiers = TIERS.map(tier => ({ ...tier, remainingSupply: 0 }));
  const next = deferred();
  runtime.prepare.mockReset()
    .mockResolvedValueOnce({ metadata: '0xaa', payHooks: [HOOK], minReturnedTokens: 0n, preview: { beneficiaryTokenCount: 0n, reservedTokenCount: 0n } })
    .mockReturnValueOnce(next.promise).mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  await shopCard(880, makeNftCart());
  type('0.2');
  await vi.waitFor(() => expect(newCredits()).toBe('0.2 ETH'));
  const feedback = document.querySelector('.paybox-feedback');
  expect(feedback.querySelector('.paybox-yg-val')).toBeNull(); // no "0 tokens"
  expect([...feedback.querySelectorAll('.paybox-yg-label')].map(l => l.textContent)).toContain('You get');
  // A retyped amount: nothing is claimed for the old quote, nor while the new one is pending.
  type('0.3');
  expect(newCredits()).toBeUndefined();
  await vi.waitFor(() => expect(runtime.prepare).toHaveBeenCalledTimes(2));
  await settle(50);
  expect(newCredits()).toBeUndefined();
  next.resolve({ ...prepared('0xaa', 900n * 10n ** 18n), payHooks: [HOOK] });
  await vi.waitFor(() => expect(newCredits()).toBe('0.3 ETH'));
  expect([...feedback.querySelectorAll('.paybox-yg-label')].map(l => l.textContent)).not.toContain('You get');
  // Add to balance never runs the pay hook.
  const mode = document.querySelector('.paybox-mode'); mode.value = 'addbalance'; mode.dispatchEvent(new Event('change'));
  await settle(600);
  expect(newCredits()).toBeUndefined();
});

it('keeps the selected item without a conjunction when the payment issues no tokens', async () => {
  liveShop();
  runtime.prepare.mockResolvedValue({ metadata: '0xaa', payHooks: [HOOK], minReturnedTokens: 0n,
    preview: { beneficiaryTokenCount: 0n, reservedTokenCount: 0n } });
  await shopCard(881, makeNftCart());
  await addFirstItem();
  const group = document.querySelector('[aria-label="Selected NFTs"]');
  expect(group.querySelector('.paybox-nft-row')).toBeTruthy();
  expect(group.querySelector('.paybox-yg-label')).toBeNull();
});

it('claims no new credits for a cart paid at exactly its price', async () => {
  const shop = liveShop(); shop.credits = 5n * 10n ** 15n;
  await shopCard(881, makeNftCart());
  await addFirstItem();
  await settle(100);
  expect(document.querySelector('.paybox-nft-row')).toBeTruthy();
  expect(newCredits()).toBeUndefined();
});

it.each([
  ['the listed router is the selected route', 882, '1,200', () => {
    terminals = [terminal, registry];
    runtime.prepare.mockImplementation(async (_, args) => ({ ...prepared('0xaa', (args.terminal === registry ? 1200n : 900n) * 10n ** 18n), payHooks: [HOOK] }));
  }],
  ['the payment has no verified price in the shop currency', 883, '900', shop => {
    shop.pricing = { currency: 2, decimals: 6 };
    const base = runtime.contractRead.getMockImplementation();
    runtime.contractRead.mockImplementation(call => call.functionName === 'pricePerUnitOf' ? Promise.reject(new Error('No feed')) : base(call));
  }],
  ['the collection only takes exact payments', 884, '900', shop => { shop.preventOverspending = true; }],
  ['only the fallback minimum could be quoted', 885, '900', () => {
    runtime.prepare.mockResolvedValue({ ...prepared('0xaa', 900n * 10n ** 18n), payHooks: [HOOK], quoteFailed: true });
  }],
  ['the final quote skips the collection', 887, '900', () => {
    runtime.prepare.mockResolvedValue({ ...prepared('0xaa', 900n * 10n ** 18n), payHooks: [] });
  }],
  ['the hook cannot use the quoted cross-currency price', 888, '900', shop => {
    shop.pricing = { currency: 2, decimals: 6 };
    const base = runtime.contractRead.getMockImplementation();
    runtime.contractRead.mockImplementation(call => call.functionName === 'PRICES' ? Promise.resolve('0x' + '00'.repeat(20)) : base(call));
  }],
  ['an unknown ERC-20 can deliver less than its entered amount', 889, '900', () => {
    contexts = [{ token: '0x' + 'ab'.repeat(20), decimals: 18, currency: 61166 }];
  }],
  ['the ruleset does not pay through the collection', 886, '900', shop => { shop.useDataHookForPay = false; }],
])('quotes the payment but claims no shop credits when %s', async (_, id, tokens, arrange) => {
  const shop = liveShop();
  arrange(shop);
  await shopCard(id, makeNftCart());
  type('0.2');
  await quoted(tokens);
  await settle(100);
  expect(newCredits()).toBeUndefined();
});

it('shows each checkout row’s discounted unit price in the shop currency, including a known zero', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.pricing = { currency: 2, decimals: 6 };
  // Paid in ETH at 0.002 ETH per USD. Item 1 is 1 USD after 50% off with two left, item 2 is 3 USD, item 3 is free.
  shop.tiers = [{ ...TIERS[0], price: 2_000_000n, discountPercent: 100, remainingSupply: 2 },
    { ...TIERS[1], price: 3_000_000n, remainingSupply: 1 }, { ...TIERS[0], id: 3n, price: 0n }];
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(call => call.functionName === 'pricePerUnitOf' ? Promise.resolve(2n * 10n ** 15n) : base(call));
  await shopCard(865, cart, 3);
  type('0.01');
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 2', '2 × Item 1']));
  expect(unitPrices('.paybox-suggestion-item')).toEqual(['3 USD', '1 USD each']);
  expect(suggestedRows().map(row => row.lastChild.getAttribute('aria-label'))).toEqual(['Add 1 × Item 2', 'Add 2 × Item 1']);
  (await suggestedAdd('1 × Item 2')).click();
  (await suggestedAdd('2 × Item 1')).click();
  cart.set(3, 1, { chainId: 8453, hook: HOOK });
  await vi.waitFor(() => expect(unitPrices('.paybox-nft-row')).toEqual(['1 USD each', '3 USD', '0 USD']));
  expect([...document.querySelectorAll('.paybox-nft-label')].slice(0, 2).map(node => node.textContent)).toEqual(['Item 1 ×2', 'Item 2']);
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('preserves the identity of pricing currency zero and leaves a missing tier price unlabeled', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.pricing = { currency: 0, decimals: 18 };
  shop.tiers = TIERS.map(tier => tier.id === 1n ? { ...tier, price: undefined } : tier);
  await shopCard(866, cart);
  const collection = { chainId: 8453, hook: HOOK };
  cart.set(1, 1, collection);
  cart.set(2, 1, collection);
  await vi.waitFor(() => {
    const rows = [...document.querySelectorAll('.paybox-nft-row')];
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('.paybox-nft-unit')).toBeNull();
    expect(rows[1].querySelector('.paybox-nft-unit')?.textContent).toBe('0.03 currency 0');
  });
});

it('requires a verified direct payment price for the suggestion', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.pricing = { currency: 2, decimals: 6 };
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(call => call.functionName === 'pricePerUnitOf' ? Promise.reject(new Error('No feed')) : base(call));
  await shopCard(853, cart);
  type('0.09'); await quoted('900');
  expect(suggestedRows()).toEqual([]);
  expect(cart.entries()).toEqual({});
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('ranks effective prices and tier IDs, uses eligible credits, and respects inventory, exact payments and the batch bound', async () => {
  const tier = (id, price, remaining, extra = {}) => ({ id, price, remaining, initial: remaining, flags: {}, ...extra });
  const shop = { purchasable: true, configFlags: { preventOverspending: false }, tiers: [
    tier(6, 99n, 1, { discountPercent: 200 }), tier(5, 8n, 4), tier(4, 8n, 2), tier(3, 10n, 1, { flags: { cantBuyWithCredits: true } }),
    tier(2, 15n, 3, { discountPercent: 100 }), tier(1, 80n, 0),
  ] };
  expect((await suggestNftCart(shop, 5n, 16n)).entries).toEqual([{ id: 2, qty: 2 }]);
  expect((await suggestNftCart(shop, 25n, 0n)).entries).toEqual([{ id: 3, qty: 1 }, { id: 2, qty: 1 }]);
  shop.configFlags.preventOverspending = true;
  expect(await suggestNftCart(shop, 25n, 0n)).toBeNull();
  expect((await suggestNftCart(shop, 18n, 0n)).entries).toEqual([{ id: 3, qty: 1 }, { id: 2, qty: 1 }]);
  shop.configFlags.preventOverspending = false;
  shop.tiers = [tier(1, 2n, 50), tier(2, 1n, 1000)];
  expect((await suggestNftCart(shop, 10000000000000000000000000n, 0n)).entries).toEqual([{ id: 1, qty: 50 }, { id: 2, qty: 49 }]);
  shop.tiers = [tier(1, 2n, 4, { initial: 12, reserveFrequency: 2, reserveBeneficiary: HOOK })];
  expect((await suggestNftCart(shop, 8n, 0n, async () => 2)).entries).toEqual([{ id: 1, qty: 2 }]);
  shop.purchasable = false;
  expect(await suggestNftCart(shop, 8n, 0n)).toBeNull();
});

it.each([0n, 3n])('withholds extra suggestions when already-selected reserved units cannot mint, tier price %s', async price => {
  const shop = { purchasable: true, configFlags: { preventOverspending: false }, tiers: [
    { id: 1, price, initial: 10, remaining: 2, reserveFrequency: 2, reserveBeneficiary: HOOK, flags: {} },
    { id: 2, price: 1n, initial: 10, remaining: 10, flags: {} },
  ] };
  const reservesMinted = vi.fn().mockResolvedValue(2);
  expect(await suggestNftCart(shop, 20n, 0n, reservesMinted, { 1: 2 })).toBeNull();
  expect(reservesMinted).toHaveBeenCalledExactlyOnceWith(1);
});

it('keeps new Add actions disabled until the held cart’s credit refresh settles', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.credits = 2n * 10n ** 16n;
  await shopCard(867, cart);
  type('0.02');
  const firstAdd = () => suggestedRows()[0]?.querySelector('button');
  await vi.waitFor(() => expect(firstAdd()).toBeTruthy());
  const freshCredits = deferred(), base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(call => call.functionName === 'payCreditsOf' ? freshCredits.promise : base(call));
  cart.set(1, 1, { chainId: 8453, hook: HOOK });
  await vi.waitFor(() => expect(firstAdd()?.disabled).toBe(true));
  firstAdd().click();
  freshCredits.resolve(0n);
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 1']));
  expect(cart.entries()).toEqual({ 1: 1 });
  expect(firstAdd().disabled).toBe(false);
  expect(runtime.execute).not.toHaveBeenCalled();
});

it('reprices top-ups from the verified route when the held basket changes', async () => {
  const shop = liveShop(), cart = makeNftCart();
  shop.pricing = { currency: 2, decimals: 6 };
  shop.tiers = TIERS.map(tier => ({ ...tier, price: tier.id === 1n ? 1_000_000n : 3_000_000n }));
  let price = 10n ** 15n;
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(call => call.functionName === 'pricePerUnitOf' ? Promise.resolve(price) : base(call));
  await shopCard(868, cart);
  type('0.004');
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 2', '1 × Item 1']));
  price *= 2n;
  cart.set(1, 1, { chainId: 8453, hook: HOOK });
  await vi.waitFor(() => expect(suggestedLabels()).toEqual(['1 × Item 1']));
  (await suggestedAdd('1 × Item 1')).click();
  expect(cart.entries()).toEqual({ 1: 2 });
  expect(document.querySelector('.paybox-amount').value).toBe('0.004');
});

it.each([
  [5901, 2, undefined],                    // Two were paid for already; the two left are both owed to reserves.
  [5902, 4, '0.18 ETH'],    // Two paid units and their reserves still fit.
])('checks purchasable supply for the retained cart credit receipt (%i)', async (projectId, remainingSupply, expected) => {
  const shop = liveShop(), cart = makeNftCart();
  shop.tiers = [{ ...TIERS[0], initialSupply: 4, remainingSupply, reserveFrequency: 1, reserveBeneficiary: HOOK }];
  const read = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(call => call.functionName === 'numberOfReservesMintedFor' ? Promise.resolve(0n) : read(call));
  cart.set(1, 2, { chainId: 8453, hook: HOOK });
  await shopCard(projectId, cart, 1);
  type('0.2');
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1]).toMatchObject({
    amount: 2n * 10n ** 17n, tiers: { tierIdsToMint: [1n, 1n] },
  }));
  await quoted('1');
  await settle(100);
  expect(newCredits()).toBe(expected);
  expect(cart.entries()).toEqual({ 1: 2 });
  expect(runtime.execute).not.toHaveBeenCalled();
});

const UNAVAILABLE = 'NFT purchases are unavailable on Base.';

it.each([
  ['the ruleset’s own data hook', { dataHook: HOOK }, false, HOOK],
  ['the omnichain deployer’s collection for the current ruleset', { dataHook: OMNI, omniHook: HOOK_OP }, false, HOOK_OP],
  ['REVOwner’s collection for a revnet', { dataHook: REVO, revHook: HOOK_OP }, true, HOOK_OP],
  ['none when the ruleset does not use its data hook for payments', { useDataHookForPay: false }, false, null],
  ['none when the omnichain deployer is not used for payments', { dataHook: OMNI, useDataHookForPay: false }, false, null],
  ['none when the omnichain deployer names no collection', { dataHook: OMNI, omniHook: '0x' + '00'.repeat(20) }, false, null],
  ['none for a revnet whose ruleset does not pay through REVOwner', { dataHook: HOOK }, true, null],
  ['none for a revnet whose ruleset skips its data hook on payments', { dataHook: REVO, useDataHookForPay: false }, true, null],
])('resolves the collection a payment mints from as %s, from chain on every call', async (_, chain, isRevnet, expected) => {
  const live = Object.assign(liveShop(), chain);
  const project = { id: 690, chainId: 8453, isRevnet };
  const active = await readActiveShopHook(project);
  expect(active ? active.hook : null).toBe(expected);
  const reads = live.rulesetReads;
  expect(reads).toBeGreaterThan(0);
  await readActiveShopHook(project);
  expect(live.rulesetReads).toBeGreaterThan(reads); // never answered from a cache
});

it('does not turn an unreadable ruleset into a collection that is or is not sold', async () => {
  liveShop();
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(async call => { if (call.functionName === 'currentRulesetOf') throw new Error('RPC unavailable'); return base(call); });
  await expect(readActiveShopHook({ id: 691, chainId: 8453, isRevnet: false })).rejects.toThrow();
  await expect(readActiveShopHook({ id: 691, chainId: 8453, isRevnet: true })).rejects.toThrow();
});

it('lists a configured collection in the Shop tab with adding off, and keeps a quantity already chosen', async () => {
  const live = liveShop(); live.useDataHookForPay = false;
  const cart = makeNftCart(); cart.set(1, 2, { chainId: 8453, hook: HOOK }); // chosen while it was sold
  document.body.append(renderShopSection({ id: 671, chainId: 8453, ruleset: { start: 0, weight: 10n ** 18n }, isRevnet: false }, null, cart));
  await vi.waitFor(() => expect(document.querySelectorAll('.shop-tier')).toHaveLength(2), { timeout: 5000 });
  expect(document.querySelector('.shop-unavailable').textContent).toBe(UNAVAILABLE);
  const [first, second] = document.querySelectorAll('.shop-tier');
  const [minus, plus] = first.querySelectorAll('.shop-tier-stepbtn'), plusSecond = second.querySelectorAll('.shop-tier-stepbtn')[1];
  expect(first.querySelector('.shop-tier-qty').textContent).toBe('2');
  expect([plus.disabled, plusSecond.disabled]).toEqual([true, true]);
  plus.disabled = false; plus.click(); plusSecond.disabled = false; plusSecond.click(); // forced clicks add nothing
  expect(cart.entries()).toEqual({ 1: 2 });
  minus.click(); // only the payer reduces the selection
  expect(cart.entries()).toEqual({ 1: 1 });
});

it('reads a revnet’s collection, whose inventory has no ruleset, and sells it only while the ruleset pays through REVOwner', async () => {
  const live = liveShop(); live.ruleset = null; live.dataHook = REVO;
  document.body.append(renderShopSection({ id: 680, chainId: 8453, isRevnet: true }, null, makeNftCart()));
  await vi.waitFor(() => expect(document.querySelectorAll('.shop-tier')).toHaveLength(2), { timeout: 5000 });
  expect(document.querySelector('.shop-unavailable')).toBeNull();
  expect(document.querySelector('.shop-tier .shop-tier-stepbtn:last-child').disabled).toBe(false);
  document.body.innerHTML = '';
  live.dataHook = HOOK; // the stage's data hook is no longer REVOwner
  document.body.append(renderShopSection({ id: 681, chainId: 8453, isRevnet: true }, null, makeNftCart()));
  await vi.waitFor(() => expect(document.querySelectorAll('.shop-tier')).toHaveLength(2), { timeout: 5000 });
  expect(document.querySelector('.shop-unavailable').textContent).toBe(UNAVAILABLE);
  expect(document.querySelector('.shop-tier .shop-tier-stepbtn:last-child').disabled).toBe(true);
});

it('shows a configured collection the ruleset does not pay through, sells none of it, and still takes an ordinary payment', async () => {
  const live = liveShop(); live.useDataHookForPay = false;
  const cart = makeNftCart();
  await shopCard(670, cart);
  document.querySelector('.paybox-shop-item .paybox-shop-thumb').click();
  document.querySelectorAll('.paybox-shop-item')[1].querySelector('.paybox-shop-thumb').click();
  expect(cart.entries()).toEqual({});
  expect(document.querySelectorAll('.paybox-shop-item.selected')).toHaveLength(0);
  await vi.waitFor(() => expect(feedbackText()).toContain(UNAVAILABLE + ' This payment won’t mint an NFT.'));
  expect(payButton().textContent).toBe('Pay project');
  type('1'); await quoted('9');
  expect(runtime.prepare.mock.calls.every(([, args]) => !args.tiers)).toBe(true);
  await reviewed(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect(tx.args.slice(0, 5)).toEqual([670n, NATIVE, 10n ** 18n, runtime.account, 900n * 10n ** 18n]);
  expect(tx.args[6]).toBe('0xaa'); // no tier ids ride along
  expect(tx.reverify).toBeUndefined();
});

it('keeps the cart and blocks checkout once the chain stops selling it, until the payer clears it', async () => {
  const live = liveShop();
  const cart = makeNftCart();
  await shopCard(672, cart);
  const first = document.querySelector('.paybox-shop-item');
  first.querySelector('.paybox-shop-thumb').click();
  first.querySelectorAll('.paybox-shop-stepbtn')[1].click(); // two of tier 1
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall?.[1].tiers?.tierIdsToMint).toEqual([1n, 1n]));
  await quoted('1');
  const amount = document.querySelector('.paybox-amount-row input');
  expect(amount.value).toBe('0.02');
  live.useDataHookForPay = false; // the ruleset now in effect no longer pays through the collection
  payButton().click();
  await vi.waitFor(() => expect(dialogStatus()).toContain(UNAVAILABLE + ' Your cart is unchanged.'), { timeout: 5000 });
  expect(runtime.execute).not.toHaveBeenCalled();
  [...document.querySelectorAll('button')].find(b => b.textContent === 'Close')?.click();
  // The card reads the shop again: the cart is listed as chosen, with the one explicit way out.
  await vi.waitFor(() => expect(clearCartButton()).toBeTruthy(), { timeout: 5000 });
  expect(feedbackText()).toContain(UNAVAILABLE);
  expect(cart.entries()).toEqual({ 1: 2 });
  expect(document.querySelector('.paybox-nft-label').textContent).toContain('×2');
  expect(amount.value).toBe('');
  expect(payButton().disabled).toBe(true);
  payButton().disabled = false; payButton().click(); // a forced click stops at the same line
  await vi.waitFor(() => expect(document.querySelector('.paybox-status').textContent).toBe(UNAVAILABLE + ' Clear the cart to pay the project without NFTs.'));
  const quotes = runtime.prepare.mock.calls.length;
  await settle(600); // past the quote debounce: a held cart is never quoted as a plain payment
  expect(runtime.prepare.mock.calls.length).toBe(quotes);
  expect(runtime.execute).not.toHaveBeenCalled();
  clearCartButton().click();
  expect(cart.entries()).toEqual({});
  expect(amount.value).toBe(''); // the items' price does not stay behind as a donation
  await settle(600);
  expect(runtime.prepare.mock.calls.length).toBe(quotes);
  expect(clearCartButton()).toBeFalsy();
  expect(feedbackText()).toContain('This payment won’t mint an NFT.');
});

it('does not send a reviewed cart to a replacement collection that reuses its tier ids', async () => {
  const live = liveShop();
  const cart = makeNftCart();
  await shopCard(674, cart);
  await addFirstItem();
  await reviewed();
  const NEW_TARGET = '0x' + '94'.repeat(20);
  live.dataHook = live.hook = '0x' + '92'.repeat(20); live.idTarget = NEW_TARGET; // same tier ids, another collection
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  // executeTransaction awaits these before an approval, a Safe proposal and the wallet send.
  await expect(tx.reverify()).rejects.toThrow('The shop on Base now sells another collection. Your cart is unchanged.');
  await expect(tx.onSending()).rejects.toThrow('now sells another collection');
  await vi.waitFor(() => expect(feedbackText()).toContain('Your cart is from a different collection.'), { timeout: 5000 });
  expect(cart.entries()).toEqual({ 1: 1 });
  expect(document.querySelectorAll('.paybox-shop-item')).toHaveLength(2);
  expect(document.querySelectorAll('.paybox-shop-item.selected')).toHaveLength(0); // the new item #1 is not the chosen one
  expect(payButton().disabled).toBe(true);
  expect(() => tx.assertWriteState()).toThrow();
  await settle(600);
  expect(runtime.prepare.mock.calls.some(([, args]) => args.tiers?.metadataIdTarget === NEW_TARGET)).toBe(false);
});

it('lets a reviewed cart through while the chain still sells its collection', async () => {
  liveShop();
  await shopCard(675, makeNftCart());
  await addFirstItem();
  await reviewed(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  await expect(tx.reverify()).resolves.toBeUndefined();
  await expect(tx.onSending()).resolves.toBeUndefined();
  expect(() => tx.assertWriteState()).not.toThrow();
  expect(mintedTierIds(tx.args[6])).toEqual([1]);
});

it('says so, and keeps the cart, when the sale cannot be verified before sending', async () => {
  liveShop();
  const cart = makeNftCart();
  await shopCard(676, cart);
  await addFirstItem();
  await reviewed(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(async call => { if (call.functionName === 'currentRulesetOf') throw new Error('RPC unavailable'); return base(call); });
  await expect(runtime.execute.mock.lastCall[0].reverify()).rejects.toThrow('Could not verify NFT purchases on Base. Try again.');
  expect(cart.entries()).toEqual({ 1: 1 });
});

it('checks the sale again for a cart that shop credit covers in full', async () => {
  const live = liveShop(); live.credits = 10n ** 18n;
  const cart = makeNftCart();
  await shopCard(677, cart);
  await addFirstItem();
  await vi.waitFor(() => expect(runtime.prepare.mock.lastCall[1].amount).toBe(0n)); // nothing is due
  await settle(50);
  await reviewed(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  expect([tx.args[2], tx.value]).toEqual([0n, 0n]);
  live.useDataHookForPay = false;
  await expect(tx.reverify()).rejects.toThrow(UNAVAILABLE + ' Your cart is unchanged.');
  await expect(tx.onSending()).rejects.toThrow(UNAVAILABLE);
  expect(cart.entries()).toEqual({ 1: 1 });
});

it('asks for no Permit2 signature for items the chain stopped selling after the review', async () => {
  contexts = [{ token: USDC, decimals: 6, currency: 2 }];
  const live = liveShop();
  live.pricing = { currency: 2, decimals: 6 }; live.tiers = TIERS.map(t => ({ ...t, price: 5_000_000n * t.id }));
  const cart = makeNftCart();
  await shopCard(678, cart);
  await addFirstItem();
  expect(runtime.prepare.mock.lastCall[1]).toMatchObject({ token: USDC, amount: 5_000_000n });
  await reviewed();
  live.useDataHookForPay = false;
  confirmButton().click();
  await vi.waitFor(() => expect(dialogStatus()).toContain(UNAVAILABLE + ' Your cart is unchanged.'), { timeout: 5000 });
  expect(runtime.sign).not.toHaveBeenCalled();
  expect(runtime.execute).not.toHaveBeenCalled();
  expect(cart.entries()).toEqual({ 1: 1 });
});

it('drops a late USD price after the payer changes to a direct quote', async () => {
  terminals = [terminal, registry];
  const price = deferred();
  const base = runtime.contractRead.getMockImplementation();
  runtime.contractRead.mockImplementation(call => call.functionName === 'currentUnitPrice' ? price.promise : base(call));
  runtime.prepare.mockImplementation(async (_client, args) => {
    const converting = args.terminal === registry && args.amount === 10n ** 18n;
    return { ...prepared('0xaa', (converting ? 3n : 1n) * 10n ** 18n), routerConvertsCurrency: converting };
  });
  await card(798); type('1');
  await vi.waitFor(() => expect(runtime.contractRead.mock.calls.some(([call]) => call.functionName === 'currentUnitPrice')).toBe(true));
  type('2');
  price.resolve(3_000n * 10n ** 18n);
  await quoted('1 tokens');
  expect(document.querySelector('.paybox-amount-hint').textContent).toMatch(/^Balance:/);
});

// ── The confirmed payment receipt ──
const PAID = '0x' + 'ab'.repeat(32);
const done = receipt => ({ phase: 'done', hash: PAID, chainId: 8453, blockNumber: 5n, receipt });
const mined = logs => ({ status: 'success', transactionHash: PAID, blockNumber: 5n, logs });
const openDialogEl = () => document.querySelector('dialog[open]');
const receiptBox = () => document.querySelector('dialog[open] .pay-receipt');
const receiptRows = () => [...receiptBox().querySelectorAll('.pay-receipt-row')].map(row => [row.querySelector('dt').textContent, row.querySelector('dd').textContent]);
const receiptLink = () => openDialogEl().querySelector('.pay-receipt > a');
const reviewGone = () => !openDialogEl().querySelector('.pay-confirm-sequence, .pay-confirm-current-action, .tx-confirm-status') && confirmButton().style.display === 'none';
async function sentPay(id) {
  runtime.prepare.mockResolvedValue(prepared('0xaa', 900n * 10n ** 18n));
  await card(id); type('1'); await quoted('900');
  await reviewed(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  return runtime.execute.mock.lastCall[0];
}

it('never shows a receipt for a pending, untracked, proposed or failed payment, or for an add to balance', async () => {
  runtime.parse = vi.fn(() => ({ paidAmount: 10n ** 18n, tokenCount: 1n, tiers: [], credit: 0n, beneficiary: runtime.account }));
  const tx = await sentPay(950);
  tx.onStatus('Confirming onchain | 0xabab', 'pending', { phase: 'receipt', hash: PAID, chainId: 8453 });
  tx.onStatus('Transaction submitted; confirmation tracking is temporarily unavailable.', 'pending', { phase: 'receipt', hash: PAID, chainId: 8453, trackingError: true });
  expect(openDialogEl().textContent).not.toContain('Share payment');
  tx.onProposed('Proposed to your Safe.', { phase: 'proposed', safeTxHash: PAID, chainId: 8453 });
  tx.onError('Transaction reverted onchain. No state changes were applied.', { error: Object.assign(new Error('reverted'), { onchainRevert: true }), receipt: mined([]) });
  expect(receiptBox()).toBeNull();
  expect(openDialogEl().querySelector('.modal-title').textContent).toBe('Confirm payment');
  expect(openDialogEl().querySelector('.pay-confirm-current-action')).toBeTruthy();
  openDialogEl().querySelector('.modal-close').click();

  const mode = document.querySelector('.paybox-mode'); mode.value = 'addbalance'; mode.dispatchEvent(new Event('change'));
  type('1');
  const add = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Confirm & Add to balance');
  await vi.waitFor(() => { if (!add()) payButton().click(); expect(add()?.disabled).toBe(false); }, { timeout: 5000 });
  add().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(2));
  runtime.execute.mock.lastCall[0].onSuccess('Confirmed in block 5', done(mined([])));
  expect(receiptBox()).toBeNull();
  expect(dialogStatus()).toContain('Added to balance');
  expect(runtime.parse).not.toHaveBeenCalled();
});

it('replaces the review with what the receipt proves, named from the reviewed chain after the cart is cleared', async () => {
  liveShop(); const cart = makeNftCart();
  await shopCard(951, cart);
  cart.setName(1, 'Blue', COLLECTION); cart.setImage(1, 'https://example.com/blue.png', COLLECTION);
  type('0.05');
  await vi.waitFor(() => expect(newCredits()).toBe('0.05 ETH'), { timeout: 5000 });
  await addFirstItem();
  await vi.waitFor(() => expect(newCredits()).toBe('0.04 ETH'), { timeout: 5000 });
  await reviewed(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0], receipt = mined([]);
  // The reading differs from the review on purpose: the receipt, not the cart or the quote, is what shows.
  runtime.parse = vi.fn(() => ({ paidAmount: 5n * 10n ** 16n, tokenCount: 1234n * 10n ** 18n, tiers: [{ id: 1, qty: 2 }, { id: 9, qty: 1 }], credit: 3n * 10n ** 16n, beneficiary: runtime.account }));
  tx.onSuccess('Confirmed in block 5', done(receipt));
  expect(runtime.parse).toHaveBeenCalledTimes(1);
  expect(runtime.parse.mock.lastCall[0]).toBe(receipt);
  expect(runtime.parse.mock.lastCall[1]).toEqual({ chainId: 8453, hash: PAID, projectId: 951n, payer: runtime.account, beneficiary: runtime.account,
    terminal, token: NATIVE, amount: 5n * 10n ** 16n, metadata: tx.args[6], shopHook: HOOK, projectToken: undefined });
  expect(cart.entries()).toEqual({});
  expect(openDialogEl().querySelector('.modal-title').textContent).toBe('Payment confirmed');
  expect(reviewGone()).toBe(true);
  const box = receiptBox();
  expect(openDialogEl().querySelector('.modal-title').classList.contains('pay-receipt-confirmed')).toBe(true);
  expect(box.querySelector('.pay-receipt-title').textContent).toBe('Project #951');
  expect(box.querySelector('.pay-receipt-sub').textContent).toBe('Paid 0.05 ETH on Base');
  expect(receiptRows()).toEqual([['Tokens received', formatTokenCount(1234n * 10n ** 18n) + ' tokens'], ['Shop credits earned', '0.03 ETH']]);
  const [blue, unknown] = box.querySelectorAll('.pay-receipt-item');
  expect([blue, unknown].map(item => item.querySelector('.pay-receipt-name').textContent)).toEqual(['Blue × 2', 'Item #9']);
  expect(blue.querySelector('img').src).toBe('https://example.com/blue.png');
  expect(unknown.querySelector('img')).toBeNull();
  expect(unknown.querySelector('.pay-receipt-art')).toBeNull();
  blue.querySelector('img').dispatchEvent(new Event('error'));
  expect(blue.querySelector('img')).toBeNull();
  expect(blue.querySelector('.pay-receipt-name').textContent).toBe('Blue × 2');
  expect(box.textContent).not.toMatch(/Recipient|about|estimate/i);
  expect(receiptLink().href).toContain('/tx/' + PAID);
  expect(document.activeElement.textContent).toBe('Done');
  const share = [...openDialogEl().querySelectorAll('button')].find(b => b.textContent === 'Share payment');
  share.click();
  const sheet = document.querySelector('dialog.share-sheet');
  const post = new URL(sheet.querySelector('.share-actions a').href);
  expect([...sheet.querySelectorAll('.pay-receipt-name')].map(node => node.textContent)).toEqual(['Blue × 2', 'Item #9']);
  expect([...sheet.querySelectorAll('img')].map(node => node.src)).toEqual(['https://example.com/blue.png']);
  expect(sheet.querySelector('.payment-preview').firstElementChild.className).toBe('share-caption');
  expect(post.searchParams.get('text')).toBe('Just paid Project #951 0.05 ETH and got 2 × Blue and item #9.');
  expect(post.searchParams.get('url')).toBe(receiptLink().href);
  sheet.querySelector('.modal-close').click();
  openDialogEl().querySelector('.pay-receipt-actions .ghost').click();
  expect(openDialogEl()).toBeNull();
});

it.each(['item', 'amount'])('starts a separate identical purchase when the next %s is edited', async firstEdit => {
  liveShop(); const cart = makeNftCart();
  await shopCard(956, cart);
  type('0.05'); await addFirstItem(); await quoted('0.000000000000000001 tokens');
  await reviewed(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const first = runtime.execute.mock.lastCall[0];
  first.onStatus('Payment processing', 'pending', { phase: 'receipt', hash: PAID, chainId: 8453 });
  document.querySelector('.paybox-memo').dispatchEvent(new Event('input'));
  expect(payStatus()).toContain('Payment processing');
  first.onSuccess('Confirmed in block 5', done(mined([])));
  openDialogEl().querySelector('.pay-receipt-actions .ghost').click();
  expect(payStatus()).toContain('Payment complete');

  if (firstEdit === 'item') await addFirstItem(); else type('0.05');
  expect(payStatus()).toBe('');
  if (firstEdit === 'item') type('0.05'); else await addFirstItem();
  await quoted('0.000000000000000001 tokens');
  await reviewed();
  expect(receiptBox()).toBeNull();
  expect(runtime.execute).toHaveBeenCalledTimes(1);
  confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(2));
  expect(runtime.execute.mock.lastCall[0].args).toEqual(first.args);
});

it('reads the receipt against the metadata as sent, and leaves out what it cannot prove or name', async () => {
  runtime.sign.mockResolvedValue('0x' + '11'.repeat(65));
  const tx = await directUsdc(602);
  expect(tx.args[6]).not.toBe('0xbb'); // the Permit2 signature changed the reviewed metadata
  const other = '0x' + '77'.repeat(20);
  runtime.parse = vi.fn(() => ({ paidAmount: 25_000_000n, tokenCount: null, tiers: [], credit: 10n ** 16n, beneficiary: other }));
  tx.onSuccess('Confirmed in block 5', done(mined([])));
  expect(runtime.parse.mock.lastCall[1]).toMatchObject({ token: USDC, amount: 25_000_000n, metadata: tx.args[6], shopHook: null });
  const box = receiptBox();
  expect(box.querySelector('.pay-receipt-sub').textContent).toBe('Paid 25 USDC on Base');
  // No tokens were proven, and no shop this payment reaches prices the credit: neither is shown.
  expect(box.querySelector('.pay-receipt-totals')).toBeNull();
  expect(box.textContent).not.toMatch(/credits|tokens/);
  expect(box.textContent).toContain('Beneficiary ' + other);
  openDialogEl().querySelector('.pay-receipt-actions .primary:not([style])').click();
  const composer = new URL(document.querySelector('.share-sheet .share-actions a').href);
  expect(document.querySelector('.share-sheet .pay-receipt-items')).toBeNull();
  expect(composer.searchParams.get('text')).toBe('Just paid Project #602 25 USDC.');
});

it('separates verified destination value from unproven input spend and expands exact amounts', async () => {
  const tx = await sentPay(954);
  runtime.parse = vi.fn(() => ({
    paidAmount: null, delivered: { token: NATIVE, decimals: 18, amount: 614030443669543n },
    tokenCount: null, tiers: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, qty: i === 5 ? 2 : 1 })), credit: 0n, beneficiary: runtime.account,
  }));
  tx.onSuccess('Confirmed', done(mined([])));
  const box = receiptBox(), amount = box.querySelector('.pay-receipt-amount');
  expect(box.querySelector('.pay-receipt-sub').textContent).toBe('Project received 0.0006140… ETH on Base');
  expect(amount.getAttribute('aria-expanded')).toBe('false');
  amount.click();
  expect(amount.textContent).toBe('0.000614030443669543 ETH');
  expect(amount.getAttribute('aria-expanded')).toBe('true');
  amount.click();
  expect(amount.textContent).toBe('0.0006140… ETH');
  openDialogEl().querySelector('.pay-receipt-actions .primary:not([style])').click();
  const sheet = document.querySelector('.share-sheet');
  for (const panel of [box, sheet]) {
    const list = panel.querySelector('ul[aria-label="Purchased items"]');
    expect(list.tabIndex).toBe(0);
    expect(list.children).toHaveLength(6);
    expect(list.lastElementChild.textContent).toBe('Item #6 × 2');
  }
  const post = new URL(sheet.querySelector('.share-actions a').href);
  expect(post.searchParams.get('text')).toContain('item #5, and 2 × item #6');
});

it('shows only that the payment is confirmed when the receipt has no verified match or its reader fails', async () => {
  // Raw events from another contract and transaction, through the real reader.
  const foreign = { address: '0x' + '99'.repeat(20), topics: ['0x' + '13'.repeat(32), '0x' + '00'.repeat(31) + '01'], data: '0x' + '00'.repeat(64),
    logIndex: 0, transactionHash: '0x' + 'cd'.repeat(32), blockNumber: 5n };
  const tx = await sentPay(952);
  tx.onSuccess('Confirmed in block 5', done(mined([foreign])));
  const plain = () => {
    expect(openDialogEl().querySelector('.modal-title').textContent).toBe('Payment confirmed');
    expect(reviewGone()).toBe(true);
    expect(receiptBox().querySelector('.pay-receipt-sub').textContent).toBe('Your payment went through.');
    expect(receiptBox().querySelector('.pay-receipt-title, .pay-receipt-totals')).toBeNull();
    expect(receiptLink().href).toContain('/tx/' + PAID);
    expect(receiptBox().textContent).not.toMatch(/ETH|tokens|Base/);
  };
  plain();
  // Escape (the dialog's cancel event) still closes it.
  openDialogEl().dispatchEvent(new Event('cancel', { cancelable: true }));
  expect(openDialogEl()).toBeNull();

  let amount = 2;
  for (const reading of [() => { throw new Error('bad log'); }, () => ({ paidAmount: 1n })]) { // a throw, then a malformed reading
    runtime.execute.mockClear(); runtime.parse = vi.fn(reading);
    const quotes = runtime.prepare.mock.calls.length;
    type(String(amount++));
    await vi.waitFor(() => expect(runtime.prepare.mock.calls.length).toBeGreaterThan(quotes));
    await settle(50);
    await reviewed(); confirmButton().click();
    await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
    runtime.execute.mock.lastCall[0].onSuccess('Confirmed in block 5', done(mined([foreign])));
    expect(runtime.parse).toHaveBeenCalledTimes(1);
    plain();
    [...openDialogEl().querySelectorAll('button')].find(b => b.textContent === 'Done').click();
  }
});

it('says an earlier payment recovered by its hash went through, without reading it against the current review', async () => {
  runtime.parse = vi.fn(() => ({ paidAmount: 10n ** 18n, tokenCount: 1n, tiers: [], credit: 0n, beneficiary: runtime.account }));
  liveShop(); const cart = makeNftCart();
  await shopCard(953, cart);
  await addFirstItem();
  type('0.05'); await vi.waitFor(() => expect(newCredits()).toBe('0.04 ETH'));
  await reviewed(); confirmButton().click();
  await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledTimes(1));
  const tx = runtime.execute.mock.lastCall[0];
  tx.onSuccess('Your earlier Pay on Base went through in block 4. It was not sent again.', { phase: 'done', hash: PAID, chainId: 8453, blockNumber: 4n, recovered: true });
  expect(runtime.parse).not.toHaveBeenCalled();
  expect(reviewGone()).toBe(true);
  expect(receiptBox().querySelector('.pay-receipt-sub').textContent).toBe('Your earlier payment went through.');
  expect(cart.entries()).toEqual({ 1: 1 });
  expect(amountValue()).toBe('0.05');
  expect(receiptLink().href).toContain('/tx/' + PAID);
  expect([...openDialogEl().querySelectorAll('.create-modal-foot button')].filter(b => b.style.display !== 'none').map(b => b.textContent)).toEqual(['Done', 'Share payment']);
  openDialogEl().querySelector('.pay-receipt-actions .primary:not([style])').click();
  const post = document.querySelector('.share-sheet .share-actions a');
  expect(new URL(post.href).searchParams.get('text')).toBe('My Juicebox payment was confirmed.');
});
