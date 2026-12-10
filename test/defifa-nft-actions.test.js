import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ account: '0x1111111111111111111111111111111111111111', viewAs: null, change: null,
  connect: vi.fn(), allowance: vi.fn(), approvalProof: vi.fn(), safe: false, resolveSafe: vi.fn(), receipt: vi.fn(), restore: vi.fn(), client: {}, execute: vi.fn(), preparePay: vi.fn(), prepareCashOut: vi.fn(), prepareTransfer: vi.fn(), holdings: vi.fn(), verify: vi.fn(), inventory: vi.fn(), indexed: vi.fn(),
  review: { closed: false, fail: vi.fn(), setRows() {}, close() {} }, openReview: vi.fn() }));
vi.mock('../src/nft-inventory-read.js', async importOriginal => ({ ...await importOriginal(), getDefifaHoldings: h.holdings }));
vi.mock('../src/defifa.js', async importOriginal => ({ ...await importOriginal(), prepareDefifaPay: h.preparePay, prepareDefifaCashOut: h.prepareCashOut, prepareDefifaTransfer: h.prepareTransfer, verifyDefifaNftTransaction: h.verify, restoreDefifaNftReceiptContext: h.restore, proveSavedCall: h.approvalProof }));
vi.mock('../src/component-base.js', async original => ({ ...await original(), getAccount: () => h.account, getViewAs: () => h.viewAs, connect: h.connect, createPublicClientForChain: () => h.client, executeTransaction: h.execute, openPendingReview: (pending) => { h.openReview(pending); return h.review; }, waitForTrackedTransactionReceipt: h.receipt, isSafeConnected: () => h.safe, readErc20Allowance: h.allowance, NATIVE_TOKEN: '0x000000000000000000000000000000000000EEEe', erc20ApproveAbi: [{ type: 'function', name: 'approve', inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }], stateMutability: 'nonpayable' }], formatAmount: (amount, decimals) => Number(amount) / 10 ** decimals,
  onEffectiveAccountChange: cb => { h.change = cb; return vi.fn(); }, ZERO_ADDRESS: '0x' + '0'.repeat(40), isAddr: value => /^0x[0-9a-fA-F]{40}$/.test(value) }));
vi.mock('../src/nft-inventory.js', () => ({ readProjectNftInventory: h.inventory, indexedDefifaTokenIds: h.indexed }));

vi.mock('../src/safe-app.js', () => ({ txHashForSafeTx: h.resolveSafe }));
import { renderDefifaNftActions } from '../src/defifa-nft-actions.js';
import { TransactionReceiptNotFoundError } from 'viem';
import { DefifaNftTransactionRevertedError } from '../src/defifa.js';
// Journal keys only: lock holder stamps (browser-locks) share this storage.
const storedKeys = () => Object.keys(localStorage).filter((key) => !key.startsWith('nana-sdk:lock-holder:'));
const TX = '0x' + 'a'.repeat(64), SAFE_TX = '0x' + 'b'.repeat(64);
const hook = '0x2222222222222222222222222222222222222222';
const native = { protocol: 'defifa', hook, implementation: hook, blockNumber: 50n, phase: 1, pricing: { currency: 61166, decimals: 18, token: '0x000000000000000000000000000000000000EEEe' }, tiers: [{ id: 1, name: 'Blue Team', price: 3n }, { id: 7, name: 'Orange Team', price: 5n }] };
const owned = { hook, blockNumber: 50n, tokens: [{ tokenId: 901n, tierId: 7 }], totalOwned: 1n, totalCandidates: 10n, nextCursor: null, complete: true };
const transaction = { chainId: 8453, address: hook, abi: ['pay', 'transferFrom', 'cashOutTokensOf'].map(name => ({ type: 'function', name, inputs: [{ name: 'id', type: 'uint256' }], outputs: [], stateMutability: 'payable' })), functionName: 'pay', args: [1n], value: 3n };
const pay = { inventory: native, transaction, amount: 3n, effectiveAttestationDelegate: hook, selectedTiers: [{ tierId: 1n, count: 1n, unitPrice: 3n }] };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const heldWrites = () => storedKeys().length;
function click(root, label) { const button = [...root.querySelectorAll('button')].find(node => node.textContent === label); expect(button).toBeTruthy(); button.click(); }
async function render(options, inventory = native) { const root = renderDefifaNftActions(inventory, 8453, 27n, value => value + ' ETH', options); document.body.appendChild(root); await flush(); return root; }
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (key, options, callback) => callback({ name: key }) } }); h.safe = false; h.connect.mockImplementation(async () => { h.account = '0x1111111111111111111111111111111111111111'; }); h.allowance.mockResolvedValue(0n); h.approvalProof.mockResolvedValue('success'); h.client.getTransactionReceipt = vi.fn().mockRejectedValue(new TransactionReceiptNotFoundError({ hash: TX })); h.execute.mockImplementation(call => call.onSending()); h.verify.mockResolvedValue(undefined); h.receipt.mockResolvedValue({ transactionHash: TX, status: 'success', blockNumber: 70n }); h.restore.mockResolvedValue({ hook, implementation: hook, account: '0x1111111111111111111111111111111111111111', transaction }); h.resolveSafe.mockResolvedValue(null); document.body.replaceChildren(); h.account = '0x1111111111111111111111111111111111111111'; h.viewAs = null; h.inventory.mockResolvedValue(native); h.holdings.mockResolvedValue(owned); h.preparePay.mockResolvedValue(pay); h.prepareTransfer.mockResolvedValue({ inventory: native, transaction: { ...transaction, functionName: 'transferFrom' } }); h.prepareCashOut.mockResolvedValue({ inventory: native, transaction: { ...transaction, functionName: 'cashOutTokensOf', value: 0n }, reclaimAmount: 0n, protocolRewards: { defifaToken: hook, defifaAmount: 2n, baseProtocolToken: hook, baseProtocolAmount: 0n, defifaDecimals: 0, baseProtocolDecimals: 18 } }); });
function cartFixture(entries = { 7: 2, 1: 1 }) {
  let selected = { ...entries }; const listeners = [];
  return { entries: () => selected, name: id => Number(id) === 7 ? 'Orange Team' : 'Blue Team', image: () => '', subscribe: fn => listeners.push(fn), onName: fn => listeners.push(fn),
    change: (id, qty) => { selected[id] = qty; listeners.forEach(fn => fn()); }, clear: vi.fn(() => { selected = {}; listeners.forEach(fn => fn()); }) };
}
function mintOptions(cart) { return { mode: 'mint', cart, cartTotal: vi.fn(() => 13n), onInventory: vi.fn() }; }
describe('native Defifa NFT action boundary', () => {
  it('uses shared-cart Pay presentation and subtotal owner with no mint quantity fields or holdings reads', async () => {
    const cart = cartFixture(), options = mintOptions(cart), root = await render(options);
    expect(root.querySelector('.paybox-amount-row .paybox-field .paybox-amount').value).toBe('13 ETH'); expect(root.querySelector('.paybox-btn').textContent).toBe('Pay'); expect(root.querySelector('.paybox-feedback').textContent).toContain('Orange Team ×2'); expect(root.querySelector('.paybox-feedback').textContent).toContain('Blue Team'); expect(root.querySelector('input[type=number]')).toBeNull(); expect(root.textContent).not.toContain('Your NFTs'); expect(h.inventory).not.toHaveBeenCalled(); expect(h.holdings).not.toHaveBeenCalled(); expect(options.cartTotal).toHaveBeenCalledWith(native, cart); expect(options.onInventory).toHaveBeenCalledWith(native);
  });
  it('shows each selected tier’s verified unit price under its name, and none for a tier the inventory lacks', async () => {
    const root = await render(mintOptions(cartFixture({ 7: 2, 1: 1, 9: 1 })));
    expect([...root.querySelectorAll('.paybox-nft-row')].map(row => row.querySelector('.paybox-nft-unit')?.textContent)).toEqual(['3 ETH', '5 ETH each', undefined]);
    expect([...root.querySelectorAll('.paybox-nft-label')].map(node => node.textContent)).toEqual(['Blue Team', 'Orange Team ×2', 'Blue Team']);
  });
  it('omits the item price when the native currency or decimals are unavailable', async () => {
    const root = await render(mintOptions(cartFixture()), { ...native, pricing: { decimals: 18 } });
    expect(root.querySelectorAll('.paybox-nft-label')).toHaveLength(2);
    expect(root.querySelector('.paybox-nft-unit')).toBeNull();
  });
  it('delegates selected artwork to the shared media renderer without a raw image path', async () => {
    const cart = cartFixture(); cart.image = () => 'data:image/svg+xml;base64,YnJva2Vu';
    const options = mintOptions(cart); options.renderMedia = vi.fn((container, media, label) => { container.textContent = label; });
    const root = await render(options);
    expect(options.renderMedia).toHaveBeenCalledTimes(2);
    expect(options.renderMedia.mock.calls.map(([, , label]) => label)).toEqual(['Blue Team', 'Orange Team']);
    expect(root.querySelectorAll('.paybox-nft-thumb img')).toHaveLength(0);
    expect(root.querySelector('.paybox-nft-thumb').textContent).toBe('Blue Team');
  });

  it('captures shared cart IDs and note into native preparation without a second selection form', async () => {
    const root = await render(mintOptions(cartFixture())); root.querySelector('.paybox-memo').value = 'Shared checkout'; click(root, 'Pay'); await flush(); expect(h.preparePay.mock.lastCall[1]).toMatchObject({ tierIdsToMint: [1n, 7n, 7n], memo: 'Shared checkout' }); expect(h.execute.mock.lastCall[0].confirmSummary.rows).toContainEqual(['Memo', 'Shared checkout']);
  });
  it('updates shared-cart feedback without losing typed memo, delegate or focus', async () => {
    const cart = cartFixture(), root = await render(mintOptions(cart)), memo = root.querySelector('.paybox-memo'), delegate = root.querySelector('input[aria-label="Voting power recipient (optional)"]'); memo.value = 'Keep note'; delegate.value = hook; memo.focus(); cart.change(7, 3);
    expect(root.querySelector('.paybox-feedback').textContent).toContain('Orange Team ×3'); expect(memo.value).toBe('Keep note'); expect(delegate.value).toBe(hook); expect(document.activeElement).toBe(memo);
  });
  it('shows signed-out cart and connects before reviewing the same native selection', async () => {
    h.account = null; const root = await render(mintOptions(cartFixture())); expect(root.querySelector('.paybox-amount').value).toBe('13 ETH'); expect(root.querySelector('.paybox-feedback').textContent).toContain('Orange Team ×2'); root.querySelector('.paybox-memo').value = 'Before connection'; root.querySelector('input[aria-label="Voting power recipient (optional)"]').value = hook; click(root, 'Connect'); await flush(); expect(h.connect).toHaveBeenCalledTimes(1); expect(h.preparePay.mock.lastCall[1]).toMatchObject({ tierIdsToMint: [1n, 7n, 7n], memo: 'Before connection', attestationDelegate: hook }); expect(root.querySelector('.paybox-memo').value).toBe('Before connection'); expect(root.querySelector('input[aria-label="Voting power recipient (optional)"]').value).toBe(hook); expect(h.holdings).not.toHaveBeenCalled();
  });
  it.each([false, true])('preserves draft edits during pending Connect, with wallet redraw %s', async emitChange => {
    h.account = null; let finish; h.connect.mockImplementationOnce(() => new Promise(resolve => { finish = () => { h.account = '0x1111111111111111111111111111111111111111'; resolve(); }; }));
    const root = await render(mintOptions(cartFixture())); root.querySelector('.paybox-memo').value = 'Original note'; root.querySelector('input[aria-label="Voting power recipient (optional)"]').value = hook; click(root, 'Connect');
    if (emitChange) { h.account = '0x1111111111111111111111111111111111111111'; h.change(); await flush(); expect(root.querySelector('.paybox-memo').value).toBe('Original note'); }
    root.querySelector('.paybox-memo').value = 'New note during connection'; root.querySelector('input[aria-label="Voting power recipient (optional)"]').value = '0x3333333333333333333333333333333333333333';
    expect(h.preparePay).not.toHaveBeenCalled(); expect(h.execute).not.toHaveBeenCalled(); finish(); await flush();
    expect(root.querySelector('.paybox-memo').value).toBe('New note during connection'); expect(root.querySelector('input[aria-label="Voting power recipient (optional)"]').value).toBe('0x3333333333333333333333333333333333333333'); expect(h.preparePay.mock.lastCall[1]).toMatchObject({ memo: 'New note during connection', attestationDelegate: '0x3333333333333333333333333333333333333333' }); expect(h.execute).toHaveBeenCalledTimes(1);
  });
  it('limits native cart units through the shared SDK bound before preparation', async () => {
    const root = await render(mintOptions(cartFixture({ 1: 129 }))); click(root, 'Pay'); await flush(); expect(h.preparePay).not.toHaveBeenCalled(); expect(h.execute).not.toHaveBeenCalled(); expect(root.textContent).toContain('128');
  });
  it('keeps owned NFT operations in holdings mode without a checkout form', async () => {
    const root = await render({ mode: 'holdings' }); expect(root.textContent).toContain('Your NFTs'); expect(root.textContent).toContain('Review NFT transfer'); expect(root.querySelector('input[type=number]')).toBeNull(); expect(root.querySelector('.paybox-amount')).toBeNull(); expect(root.textContent).not.toContain('Review NFT mint'); expect(h.inventory).not.toHaveBeenCalled(); expect(h.holdings).toHaveBeenCalledExactlyOnceWith(h.client, { chainId: 8453, projectId: 27n, account: h.account, expectedHook: hook, blockNumber: 50n });
  });
  it('reads fresh inventory and holdings after an explicit refresh of the supplied snapshot', async () => {
    const root = await render({ mode: 'holdings' }); h.inventory.mockResolvedValue({ ...native, blockNumber: 60n }); click(root, 'Refresh NFT actions'); await flush(); expect(h.inventory).toHaveBeenCalledExactlyOnceWith(h.client, { chainId: 8453, projectId: 27n }); expect(h.holdings.mock.lastCall[1].blockNumber).toBe(60n);
  });
  it('reads fresh native state after an account change despite using supplied inventory initially', async () => {
    await render(mintOptions(cartFixture())); expect(h.inventory).not.toHaveBeenCalled(); h.account = hook; h.change(); await flush(); expect(h.inventory).toHaveBeenCalledExactlyOnceWith(h.client, { chainId: 8453, projectId: 27n }); expect(h.holdings).not.toHaveBeenCalled();
  });
  it('clears only an unchanged shared cart after verified native mint and keeps a new selection', async () => {
    const cart = cartFixture();
    cart.image = id => 'https://example.com/tier-' + id + '.png';
    const options = mintOptions(cart);
    options.renderMedia = (container, media) => {
      const image = document.createElement('img');
      image.src = media.image;
      container.appendChild(image);
    };
    const root = await render(options);
    click(root, 'Pay'); await flush(); const call = h.execute.mock.lastCall[0]; await call.verifyReceipt({ status: 'success' }); await call.onSuccess('Confirmed', { phase: 'done', hash: TX }); expect(cart.clear).toHaveBeenCalledTimes(1);
    click(root, 'Share payment');
    const sheet = document.querySelector('.share-sheet');
    expect([...sheet.querySelectorAll('.pay-receipt-art img')].map(img => img.src)).toEqual(['https://example.com/tier-1.png']);
    expect(sheet.querySelector('.pay-receipt-name').textContent).toBe('Blue Team');
    expect(new URL(sheet.querySelector('.share-actions a').href).searchParams.get('text')).toBe('Just paid Project #27 3 ETH and got a Blue Team.');
    sheet.querySelector('.modal-close').click();
    const newCart = cartFixture(), other = await render(mintOptions(newCart)); click(other, 'Pay'); await flush(); const second = h.execute.mock.lastCall[0]; newCart.change(7, 3); await second.verifyReceipt({ status: 'success' }); await second.onSuccess('Confirmed', { phase: 'done', hash: TX }); expect(newCart.clear).not.toHaveBeenCalled();
  });
  it('preserves shared-cart selection for proposed Safe mint and does not claim execution', async () => {
    h.safe = true; const cart = cartFixture(), root = await render(mintOptions(cart)); click(root, 'Pay'); await flush(); await h.execute.mock.lastCall[0].onSuccess('Proposed', { phase: 'proposed', safeTxHash: SAFE_TX }); expect(cart.clear).not.toHaveBeenCalled(); expect(root.textContent).toContain('Check Safe execution'); expect(root.textContent).not.toContain('verified onchain'); expect(root.textContent).not.toContain('Share payment');
  });
  it.each(['cart', 'memo', 'delegate', 'inactive', 'disposed'])('refuses an old shared checkout after %s changes during preparation', async change => {
    const cart = cartFixture(), root = await render(mintOptions(cart)); let finish; h.preparePay.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); click(root, 'Pay');
    if (change === 'cart') cart.change(7, 3); else if (change === 'memo') root.querySelector('.paybox-memo').value = 'Changed'; else if (change === 'delegate') root.querySelector('input[aria-label="Voting power recipient (optional)"]').value = hook; else if (change === 'inactive') root.setActive(false); else root.dispose();
    finish(pay); await flush(); expect(h.execute).not.toHaveBeenCalled(); expect(heldWrites()).toBe(0);
  });
  it('refuses a changed shared cart or draft before review execution and final wallet reservation', async () => {
    const cart = cartFixture(), root = await render(mintOptions(cart)); h.execute.mockImplementationOnce(() => {}); click(root, 'Pay'); await flush(); const call = h.execute.mock.lastCall[0]; root.querySelector('.paybox-memo').value = 'Changed'; await expect(call.reverify()).rejects.toThrow('changed'); expect(() => call.onSending()).toThrow('changed'); expect(heldWrites()).toBe(0); call.onError('Checkout changed');
  });
  it('keeps submitted proof and exact record clearing active when checkout is hidden', async () => {
    const cart = cartFixture(), root = await render(mintOptions(cart)); click(root, 'Pay'); await flush(); const call = h.execute.mock.lastCall[0]; await call.onSubmitted(TX); call.onStatus('Submitted', 'pending', { phase: 'receipt', hash: TX }); root.setActive(false); const reads = h.inventory.mock.calls.length; await call.verifyReceipt({ status: 'success', transactionHash: TX }); await call.onSuccess('Confirmed', { phase: 'done', hash: TX }); expect(heldWrites()).toBe(0); expect(h.inventory).toHaveBeenCalledTimes(reads); expect(cart.clear).not.toHaveBeenCalled();
  });
  it('refuses A-to-B-to-A cart mutation even when the final quantities match the old review', async () => {
    const cart = cartFixture(), root = await render(mintOptions(cart)); h.execute.mockImplementationOnce(() => {}); click(root, 'Pay'); await flush(); const call = h.execute.mock.lastCall[0]; cart.change(7, 3); cart.change(7, 2); await expect(call.reverify()).rejects.toThrow('changed'); expect(() => call.assertWriteState()).toThrow('changed'); expect(heldWrites()).toBe(0); call.onError('Cart changed');
  });
  it('refuses detached checkout preparation and final invocation even without explicit disposal', async () => {
    const cart = cartFixture(), root = await render(mintOptions(cart)); let finish; h.preparePay.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); click(root, 'Pay'); root.remove(); finish(pay); await flush(); expect(h.execute).not.toHaveBeenCalled();
    const second = await render(mintOptions(cartFixture())); h.execute.mockImplementationOnce(() => {}); click(second, 'Pay'); await flush(); const call = h.execute.mock.lastCall[0]; second.remove(); expect(() => call.assertWriteState()).toThrow('view changed'); expect(() => call.onSending()).toThrow('view changed'); expect(heldWrites()).toBe(0); call.onError('View changed');
  });
  it('keeps original late proof but starts no reads or cart clearing after raw DOM removal', async () => {
    const cart = cartFixture(), root = await render(mintOptions(cart)); click(root, 'Pay'); await flush(); const call = h.execute.mock.lastCall[0], reads = h.inventory.mock.calls.length; root.remove(); await call.verifyReceipt({ status: 'success', transactionHash: TX }); await call.onSuccess('Confirmed', { phase: 'done', hash: TX }); expect(heldWrites()).toBe(0); expect(cart.clear).not.toHaveBeenCalled(); expect(h.inventory).toHaveBeenCalledTimes(reads);
  });
  it.each(['cart A-to-B-to-A', 'disposed', 'account'])('clears original evidence but preserves the visible cart after %s changed during submission', async change => {
    const cart = cartFixture(), root = await render(mintOptions(cart)); click(root, 'Pay'); await flush(); const call = h.execute.mock.lastCall[0]; await call.onSubmitted(TX); call.onStatus('Submitted', 'pending', { phase: 'receipt', hash: TX });
    if (change === 'cart A-to-B-to-A') { cart.change(7, 3); cart.change(7, 2); } else if (change === 'disposed') root.dispose(); else { h.account = hook; h.change(); }
    await call.verifyReceipt({ status: 'success', transactionHash: TX }); await call.onSuccess('Confirmed', { phase: 'done', hash: TX }); expect(heldWrites()).toBe(0); expect(cart.clear).not.toHaveBeenCalled(); expect(cart.entries()).toEqual({ 7: 2, 1: 1 });
  });
  it.each(['memo', 'delegate'])('clears original proof but retains the cart after a new %s draft was entered during submission', async field => {
    const cart = cartFixture(), root = await render(mintOptions(cart)); click(root, 'Pay'); await flush(); const call = h.execute.mock.lastCall[0]; await call.onSubmitted(TX); call.onStatus('Submitted', 'pending', { phase: 'receipt', hash: TX });
    if (field === 'memo') root.querySelector('.paybox-memo').value = 'Next payment note'; else root.querySelector('input[aria-label="Voting power recipient (optional)"]').value = hook;
    await call.verifyReceipt({ status: 'success', transactionHash: TX }); await call.onSuccess('Confirmed', { phase: 'done', hash: TX }); expect(heldWrites()).toBe(0); expect(cart.clear).not.toHaveBeenCalled(); expect(cart.entries()).toEqual({ 7: 2, 1: 1 });
  });
  it('reviews one exact Safe ERC20 approval in the pay namespace without a mint call or nested approval', async () => {
    h.safe = true; h.preparePay.mockResolvedValue({ ...pay, inventory: { ...native, pricing: { token: hook, decimals: 6 } }, amount: 600n, transaction: { ...transaction, value: 0n } });
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.lastCall[0];
    expect(call).toMatchObject({ address: hook, functionName: 'approve', args: [hook, 600n], value: 0n, expectedSafe: true }); expect(call.tokenAddr).toBeUndefined(); expect(call.approvalAmount).toBeUndefined(); expect(call.confirmNote).toContain('No NFTs are minted'); expect(JSON.parse(localStorage.getItem(storedKeys()[0]))).toMatchObject({ namespace: 'defifa:pay:27', safe: true, call: { to: hook } });
  });
  it('verifies a saved approval after remount and requires a fresh mint review with sufficient allowance', async () => {
    h.safe = true; h.preparePay.mockResolvedValue({ ...pay, inventory: { ...native, pricing: { token: hook, decimals: 6 } }, amount: 600n, transaction: { ...transaction, value: 0n } });
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); await h.execute.mock.lastCall[0].onSuccess('Approval proposed', { phase: 'proposed', safeTxHash: SAFE_TX }); root.dispose(); root.remove();
    h.resolveSafe.mockResolvedValue(TX); h.allowance.mockResolvedValue(600n); const remount = await render(); expect(remount.textContent).toContain('Pending token approval'); click(remount, 'Check Safe execution'); await flush(); expect(h.approvalProof).toHaveBeenCalledTimes(1); expect(h.allowance.mock.lastCall).toEqual([h.client, hook, h.account, hook, 70n]); expect(h.restore).not.toHaveBeenCalled(); expect(h.verify).not.toHaveBeenCalled(); expect(h.execute).toHaveBeenCalledTimes(1); expect(remount.textContent).toContain('Review NFT mint again');
    remount.querySelector('input[type=number]').value = '1'; click(remount, 'Review NFT mint'); await flush(); expect(h.execute).toHaveBeenCalledTimes(2); expect(h.execute.mock.lastCall[0]).toMatchObject({ functionName: 'pay', expectedSafe: true, safeSingleCall: true, tokenAddr: hook, spenderAddr: hook, approvalAmount: 600n });
  });
  it('keeps failed approval proof pending until shared canonical proof returns failed', async () => {
    h.safe = true; h.preparePay.mockResolvedValue({ ...pay, inventory: { ...native, pricing: { token: hook, decimals: 6 } }, amount: 600n, transaction: { ...transaction, value: 0n } });
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); await h.execute.mock.lastCall[0].onSuccess('Approval proposed', { phase: 'proposed', safeTxHash: SAFE_TX }); h.resolveSafe.mockResolvedValue(TX);
    h.approvalProof.mockRejectedValueOnce(new Error('Receipt not canonical')); click(root, 'Check Safe execution'); await flush(); expect(heldWrites()).toBe(1); expect(root.textContent).not.toContain('Review NFT mint'); h.approvalProof.mockResolvedValueOnce('failed'); click(root, 'Check Safe execution'); await flush(); expect(heldWrites()).toBe(0); expect(root.textContent).toContain('failed onchain'); expect(h.execute).toHaveBeenCalledTimes(1);
  });
  it('keeps a canonically successful but non-granting approval pending at its exact receipt block', async () => {
    h.safe = true; h.preparePay.mockResolvedValue({ ...pay, inventory: { ...native, pricing: { token: hook, decimals: 6 } }, amount: 600n, transaction: { ...transaction, value: 0n } });
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); await h.execute.mock.lastCall[0].onSuccess('Approval proposed', { phase: 'proposed', safeTxHash: SAFE_TX }); h.resolveSafe.mockResolvedValue(TX); h.allowance.mockResolvedValue(599n);
    click(root, 'Check Safe execution'); await flush(); expect(h.approvalProof).toHaveBeenCalledTimes(1); expect(h.allowance.mock.lastCall).toEqual([h.client, hook, h.account, hook, 70n]); expect(heldWrites()).toBe(1); expect(root.textContent).toContain('did not grant'); expect(root.textContent).not.toContain('Review NFT mint again'); expect(root.textContent).not.toContain('Review NFT mint'); expect(h.execute).toHaveBeenCalledTimes(1);
  });
  it('requires the reviewed allowance postcondition in the approval-leg receipt callback too', async () => {
    h.safe = true; h.preparePay.mockResolvedValue({ ...pay, inventory: { ...native, pricing: { token: hook, decimals: 6 } }, amount: 600n, transaction: { ...transaction, value: 0n } });
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.lastCall[0], receipt = { status: 'success', transactionHash: TX, blockNumber: 77n };
    h.allowance.mockResolvedValue(599n); await expect(call.verifyReceipt(receipt)).rejects.toThrow('did not grant'); expect(h.allowance.mock.lastCall).toEqual([h.client, hook, h.account, hook, 77n]); h.allowance.mockResolvedValue(600n); await expect(call.verifyReceipt(receipt)).resolves.toBeUndefined(); expect(heldWrites()).toBe(1);
  });
  it('uses a wallet-returned Safe execution receipt directly without querying proposal lookup', async () => {
    h.safe = true; const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); await h.execute.mock.lastCall[0].onSuccess('Safe execution returned', { phase: 'proposed', safeTxHash: TX }); h.client.getTransactionReceipt.mockResolvedValue({ status: 'success', transactionHash: TX });
    click(root, 'Check Safe execution'); await flush(); expect(h.client.getTransactionReceipt).toHaveBeenCalledExactlyOnceWith({ hash: TX }); expect(h.resolveSafe).not.toHaveBeenCalled(); expect(h.receipt).not.toHaveBeenCalled(); expect(root.textContent).toContain('verified onchain');
  });
  it('does not fall back to proposal lookup after an unknown RPC receipt failure', async () => {
    h.safe = true; const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); await h.execute.mock.lastCall[0].onSuccess('Proposed', { phase: 'proposed', safeTxHash: SAFE_TX }); h.client.getTransactionReceipt.mockRejectedValue(new Error('RPC unavailable'));
    click(root, 'Check Safe execution'); await flush(); expect(h.resolveSafe).not.toHaveBeenCalled(); expect(heldWrites()).toBe(1); expect(root.textContent).toContain('remains unverified'); expect(root.textContent).not.toContain('not executed');
  });
  it('binds the durable route and refuses reservation after the wallet route changes', async () => {
    h.execute.mockImplementationOnce(() => {}); const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.lastCall[0]; expect(call.expectedSafe).toBe(false); h.safe = true; expect(() => call.onSending()).toThrow('route changed'); expect(heldWrites()).toBe(0); call.onError('Wallet route changed');
  });
  it('reviews category-ordered mixed tiers using SDK selected costs and sorted bigint IDs', async () => {
    h.inventory.mockResolvedValue({ ...native, tiers: [{ id: 3, name: 'Third', price: 9n }, ...native.tiers, { id: 2, name: 'Second', price: 7n }] });
    h.preparePay.mockResolvedValue({ ...pay, selectedTiers: [{ tierId: 1n, count: 2n, unitPrice: 3n }, { tierId: 3n, count: 1n, unitPrice: 8n }] });
    const root = await render(), fields = root.querySelectorAll('input[type=number]'); expect(fields[0].getAttribute('aria-label')).toContain('Third'); fields[0].value = '1'; fields[1].value = '2'; click(root, 'Review NFT mint'); await flush();
    expect(h.preparePay.mock.lastCall[1].tierIdsToMint).toEqual([1n, 1n, 3n]); expect(h.execute.mock.lastCall[0].confirmSummary.rows).toContainEqual(['Tier 3: Third', '1 NFTs at 8 ETH each']); expect(h.execute.mock.lastCall[0].confirmSummary.rows).toContainEqual(['Tier 1: Blue Team', '2 NFTs at 3 ETH each']);
  });
  it('reviews a non-first tier even when prepared inventory contains only the first tier', async () => {
    h.preparePay.mockResolvedValue({ ...pay, inventory: { ...native, tiers: [native.tiers[0]] }, selectedTiers: [{ tierId: 7n, count: 1n, unitPrice: 4n }] });
    const root = await render(); root.querySelectorAll('input[type=number]')[1].value = '1'; click(root, 'Review NFT mint'); await flush(); expect(h.execute.mock.lastCall[0].confirmSummary.rows).toContainEqual(['Tier 7: Orange Team', '1 NFTs at 4 ETH each']);
  });
  it('forwards exact ERC20 approval and refreshed SDK block without inferring currency from zero value', async () => {
    const erc20 = '0x3333333333333333333333333333333333333333'; h.preparePay.mockResolvedValue({ ...pay, inventory: { ...native, pricing: { token: erc20, decimals: 6 } }, transaction: { ...transaction, value: 0n }, amount: 600n });
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.lastCall[0]; expect(call).toMatchObject({ tokenAddr: erc20, spenderAddr: hook, approvalAmount: 600n, value: 0n }); expect(await call.reverify()).toEqual({ simulationBlockNumber: 50n });
  });
  it('allows exactly the shared SDK selection budget and rejects the next unit', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '128'; click(root, 'Review NFT mint'); await flush(); expect(h.preparePay.mock.lastCall[1].tierIdsToMint).toHaveLength(128);
  });
  it('restores a known submitted intent after remount and cannot send the same action again', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); h.execute.mock.lastCall[0].onError('Receipt unavailable', { submittedHash: TX }); await flush(); root.dispose(); root.remove(); const remount = await render();
    expect(remount.textContent).toContain('Check original transaction'); expect(remount.textContent).not.toContain('Review NFT mint'); click(remount, 'Check original transaction'); await flush(); expect(h.execute).toHaveBeenCalledTimes(1); expect(h.preparePay).toHaveBeenCalledTimes(1); expect(remount.textContent).toContain('verified onchain'); expect(remount.textContent).toContain('Review NFT mint');
  });
  it('retries persisting a wallet-returned hash before clearing its verified original reservation', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('Storage temporarily unavailable'); });
    h.execute.mock.lastCall[0].onError('Receipt unavailable', { submittedHash: TX }); await flush(); write.mockRestore(); expect(root.textContent).toContain('Check original transaction'); click(root, 'Check original transaction'); await flush(); expect(root.textContent).toContain('verified onchain'); expect(root.textContent).toContain('Review NFT mint'); expect(heldWrites()).toBe(0); expect(h.execute).toHaveBeenCalledTimes(1);
  });
  it('keeps holding an action an earlier SDK-backed build saved, and settles it from its receipt', async () => {
    const legacy = 'nana-sdk:reviewed-write:v1:namespace:8453:' + h.account.toLowerCase() + ':defifa:pay:27';
    const sdkRecord = JSON.stringify({ version: 1, id: 'old', chainId: 8453, account: h.account.toLowerCase(), safe: false, namespace: 'defifa:pay:27', hash: TX, call: { to: hook, data: '0x1234', value: '3' } });
    localStorage.setItem(legacy, sdkRecord);
    const root = await render(); expect(root.textContent).toContain('Check original transaction'); expect(root.textContent).not.toContain('Review NFT mint');
    // A tab still on the SDK build keeps reading its record, so it cannot send the same mint again.
    expect(localStorage.getItem(legacy)).toBe(sdkRecord);
    const moved = storedKeys().find((key) => key !== legacy);
    expect(JSON.parse(localStorage.getItem(moved))).toMatchObject({ chainId: 8453, safe: false, hash: TX, legacyId: 'old', call: { to: hook, data: '0x1234', value: '3' } });
    // Another render while it is held reads the moved hold and copies nothing again.
    await render(); expect(heldWrites()).toBe(2);
    click(root, 'Check original transaction'); await flush(); expect(h.restore.mock.lastCall[1].record).toMatchObject({ hash: TX, call: { data: '0x1234' } });
    expect(heldWrites()).toBe(0); expect(root.textContent).toContain('Review NFT mint'); expect(h.execute).not.toHaveBeenCalled();
    await render(); expect(heldWrites()).toBe(0);
  });
  it('takes the hash the SDK build saved after its unanswered wallet request was moved', async () => {
    const legacy = 'nana-sdk:reviewed-write:v1:namespace:8453:' + h.account.toLowerCase() + ':defifa:pay:27';
    const pending = { version: 1, id: 'old', chainId: 8453, account: h.account.toLowerCase(), safe: false, hash: null, call: { to: hook, data: '0x1234', value: '3' } };
    localStorage.setItem(legacy, JSON.stringify(pending));
    const first = await render(); expect(first.textContent).not.toContain('Check original transaction'); expect(first.textContent).not.toContain('Review NFT mint');
    localStorage.setItem(legacy, JSON.stringify({ ...pending, hash: TX }));
    const root = await render(); expect(root.textContent).toContain('Check original transaction');
    click(root, 'Check original transaction'); await flush(); expect(h.restore.mock.lastCall[1].record).toMatchObject({ hash: TX });
    expect(heldWrites()).toBe(0); expect(localStorage.getItem(legacy)).toBeNull(); expect(h.execute).not.toHaveBeenCalled();
  });
  it('releases a moved hold when the SDK build later records its wallet rejection', async () => {
    const legacy = 'nana-sdk:reviewed-write:v1:namespace:8453:' + h.account.toLowerCase() + ':defifa:pay:27';
    localStorage.setItem(legacy, JSON.stringify({ version: 1, id: 'old', chainId: 8453, account: h.account.toLowerCase(), safe: false, hash: null, call: { to: hook, data: '0x1234', value: '3' } }));
    const first = await render(); expect(first.textContent).not.toContain('Review NFT mint');
    localStorage.setItem(legacy + ':released:old', '1');
    await render(); await flush();
    const root = await render(); expect(storedKeys().sort()).toEqual([legacy, legacy + ':released:old']); expect(root.textContent).toContain('Review NFT mint'); expect(h.execute).not.toHaveBeenCalled();
  });
  it('leaves a newer attempt the SDK build saved after the moved one in place when the moved hold settles', async () => {
    const legacy = 'nana-sdk:reviewed-write:v1:namespace:8453:' + h.account.toLowerCase() + ':defifa:pay:27';
    localStorage.setItem(legacy, JSON.stringify({ version: 1, id: 'old', chainId: 8453, account: h.account.toLowerCase(), safe: false, hash: TX, call: { to: hook, data: '0x1234', value: '3' } }));
    const root = await render();
    const newer = JSON.stringify({ version: 1, id: 'newer', chainId: 8453, account: h.account.toLowerCase(), safe: false, hash: SAFE_TX, call: { to: hook, data: '0x5678', value: '3' } });
    localStorage.setItem(legacy, newer);
    click(root, 'Check original transaction'); await flush();
    expect(localStorage.getItem(legacy)).toBe(newer); expect(root.textContent).toContain('Check original transaction'); expect(root.textContent).not.toContain('Review NFT mint');
  });
  it('keeps hashless unknown submission blocked after remount without accepting candidate hashes', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); h.execute.mock.lastCall[0].onError('Wallet disconnected'); root.dispose(); root.remove(); const remount = await render(); expect(remount.textContent).toContain('did not say whether it was sent'); expect(remount.textContent).not.toContain('Review NFT mint'); expect(remount.textContent).not.toContain('Check original transaction'); expect(remount.querySelector('input[aria-label*=hash]')).toBeNull();
  });
  it('checks unexecuted and executed Safe proposals without preparing or proposing again', async () => {
    h.safe = true; const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); h.execute.mock.lastCall[0].onSuccess('Proposed', { phase: 'proposed', safeTxHash: SAFE_TX }); await flush(); click(root, 'Check Safe execution'); await flush(); expect(root.textContent).toContain('remains unverified'); expect(h.restore).not.toHaveBeenCalled();
    h.resolveSafe.mockResolvedValue(TX); click(root, 'Check Safe execution'); await flush(); expect(h.restore.mock.lastCall[1].record).toMatchObject({ safe: true, hash: SAFE_TX }); expect(h.execute).toHaveBeenCalledTimes(1); expect(h.preparePay).toHaveBeenCalledTimes(1); expect(root.textContent).toContain('verified onchain');
  });
  it('retains ordinary receipt errors but releases authenticated finalized failure for a deliberate new intent', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); h.execute.mock.lastCall[0].onError('Reverted', { submittedHash: TX }); await flush(); h.verify.mockRejectedValueOnce(new Error('Network failure')); click(root, 'Check original transaction'); await flush(); expect(root.textContent).not.toContain('Review NFT mint');
    h.verify.mockRejectedValueOnce(new DefifaNftTransactionRevertedError(TX, 8453)); click(root, 'Check original transaction'); await flush(); expect(root.textContent).toContain('failed onchain'); expect(root.textContent).toContain(TX); expect(root.textContent).toContain('Review NFT mint'); expect(h.execute).toHaveBeenCalledTimes(1);
  });
  describe('after the hold lock lapsed (suspended in the wallet)', () => {
    // Each request gets its own lock: `lapse()` loses the current one; a later request takes a fresh one.
    let handles;
    const lapse = () => { handles.at(-1).lost = true; };
    const stored = () => JSON.parse(localStorage.getItem(storedKeys()[0]) || 'null');
    beforeEach(() => {
      handles = [];
      Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (key, options, callback) => {
        const handle = { name: key, lost: false };
        handle.held = async () => !handle.lost;
        handle.assertHeld = async () => { if (handle.lost) throw Object.assign(new Error('lost'), { code: 'LOCK_LOST' }); };
        handles.push(handle);
        return callback(handle);
      } } });
    });
    async function mint() {
      const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush();
      const call = h.execute.mock.lastCall[0];
      expect(call.locks).toEqual([handles.at(-1)]);
      return { root, call };
    }
    it('records a hash returned after the lapse under a fresh lock, keeps tracking it, and offers its check', async () => {
      const { call } = await mint();
      lapse();
      await expect(call.onSubmitted(TX)).resolves.toBeUndefined();
      expect(stored().hash).toBe(TX.toLowerCase());
      call.onStatus('Submitted', 'pending', { phase: 'receipt', hash: TX }); await flush();
      const remount = await render();
      expect(remount.textContent).toContain('Check original transaction');
      click(remount, 'Check original transaction'); await flush();
      expect(remount.textContent).toContain('verified onchain'); expect(heldWrites()).toBe(0);
    });
    it('releases a definite rejection after the lapse under a fresh lock', async () => {
      const { root, call } = await mint();
      lapse();
      await call.onWriteRejected(); call.onError('Rejected', { userRejected: true }); await flush();
      expect(heldWrites()).toBe(0); expect(root.textContent).toContain('Retry');
    });
    it('offers the held-no-hash exit, which a reload keeps, until the user releases it', async () => {
      const { root, call } = await mint();
      call.onError('Transport lost', { userRejected: false }); await flush(); root.dispose(); root.remove();
      const remount = await render();
      expect(remount.textContent).toContain('if it was not sent, release it'); expect(remount.textContent).not.toContain('Review NFT mint');
      click(remount, 'It was not sent, release it'); await flush();
      expect(heldWrites()).toBe(0); expect(remount.textContent).toContain('Review NFT mint');
    });
  });
  it('only releases reservations through specific engine pre-write/rejection callbacks', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.lastCall[0]; await call.onWriteRejected(); call.onError('Rejected', { userRejected: true }); expect(heldWrites()).toBe(0); expect(root.textContent).toContain('Retry');
  });
  it('shows exact mixed tier names/prices and actual NFT IDs, using bounded snapshot holdings', async () => {
    const root = await render(); expect(root.textContent).toContain('Blue Team, 3 ETH per NFT'); expect(root.textContent).toContain('Orange Team, 5 ETH per NFT'); expect(root.textContent).toContain('NFT 901, tier 7: Orange Team');
    expect(h.holdings).toHaveBeenCalledWith(h.client, { chainId: 8453, projectId: 27n, account: h.account, expectedHook: hook, blockNumber: 50n });
  });
  it('hands indexed token IDs to the onchain holdings proof as hints, and reads holdings without them when the indexer fails', async () => {
    h.indexed.mockResolvedValueOnce([901n]); await render(); expect(h.indexed).toHaveBeenCalledWith(8453, hook, h.account); expect(h.holdings.mock.lastCall[1]).toMatchObject({ indexedTokenIds: [901n], blockNumber: 50n });
    h.indexed.mockResolvedValueOnce(undefined); await render(); expect(h.holdings.mock.lastCall[1]).not.toHaveProperty('indexedTokenIds');
  });
  it('captures mint account/tier inputs, defaults delegate to zero and reviews existing-NFT effects', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '2'; click(root, 'Review NFT mint'); await flush();
    expect(h.preparePay.mock.calls[0][1]).toMatchObject({ account: h.account, expectedHook: hook, tierIdsToMint: [1n, 1n], attestationDelegate: '0x' + '0'.repeat(40) });
    const call = h.execute.mock.calls[0][0]; expect(call.confirmNote).toContain('ALL existing NFTs'); expect(call.confirmSummary.rows).toContainEqual(['Voting power recipient', hook]);
    root.querySelector('input[type=number]').value = '99'; await call.reverify(); expect(h.preparePay.mock.lastCall[1].tierIdsToMint).toEqual([1n, 1n]);
    await call.verifyReceipt({ status: 'success' }); expect(h.verify).toHaveBeenCalledWith(h.client, { hook, implementation: hook, account: h.account, transaction }, { status: 'success' });
  });
  it.each(['-1', '1.5', '129', '999999999999999999999'])('refuses invalid or unbounded mint quantity %s before SDK preparation', async value => {
    const root = await render(); root.querySelector('input[type=number]').value = value; click(root, 'Review NFT mint'); await flush(); expect(h.preparePay).not.toHaveBeenCalled(); expect(h.execute).not.toHaveBeenCalled();
  });
  it('refuses changed account and refreshed quote before engine can send', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.calls[0][0];
    h.account = hook; await expect(call.reverify()).rejects.toThrow('account changed'); h.account = '0x1111111111111111111111111111111111111111';
    h.preparePay.mockResolvedValue({ ...pay, effectiveAttestationDelegate: h.account }); await expect(call.reverify()).rejects.toThrow('changed');
  });
  it.each(['phase', 'price', 'transaction'])('rejects changed %s during final reverify', async field => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.calls[0][0];
    const changed = field === 'phase' ? { ...pay, inventory: { ...native, phase: 2 } } : field === 'price' ? { ...pay, inventory: { ...native, tiers: [{ ...native.tiers[0], price: 4n }] } } : { ...pay, transaction: { ...transaction, value: 9n } };
    h.preparePay.mockResolvedValue(changed); await expect(call.reverify()).rejects.toThrow('changed');
  });
  it('cashout accepts zero ETH plus protocol rewards and freezes reviewed minimum reclaim', async () => {
    const root = await render(); root.querySelector('input[type=checkbox]').checked = true; click(root, 'Review NFT cash out'); await flush();
    expect(h.prepareCashOut).toHaveBeenCalledTimes(2); expect(h.prepareCashOut.mock.lastCall[1]).toMatchObject({ tokenIds: [901n], minimumReclaim: 0n });
    expect(h.execute.mock.calls[0][0].confirmSummary.rows).toContainEqual(['Defifa rewards', '2 (' + hook + ')']);
  });
  it('opens the review at the click with the rows it knows, and ends it with the reason when preparing fails', async () => {
    let finish; h.prepareTransfer.mockImplementationOnce(() => new Promise((resolve, reject) => { finish = reject; }));
    const root = await render(); root.querySelector('input[type=checkbox]').checked = true; root.querySelector('input[aria-label="Transfer recipient"]').value = hook; click(root, 'Review NFT transfer');
    expect(h.openReview).toHaveBeenCalledOnce();
    expect(h.openReview.mock.calls[0][0]).toEqual({ action: 'Transfer Defifa NFT', rows: [['Collection', hook], ['Account', h.account], ['NFT IDs', '901'], ['Recipient', hook]] });
    expect(h.execute).not.toHaveBeenCalled();
    finish(new Error('NFT is no longer owned.')); await flush();
    expect(h.review.fail).toHaveBeenCalledWith('NFT is no longer owned.');
    expect(h.execute).not.toHaveBeenCalled();
  });
  it('hands the open review to the send, with the minimum pending until the cash out is prepared', async () => {
    const root = await render(); root.querySelector('input[type=checkbox]').checked = true; click(root, 'Review NFT cash out');
    expect(h.openReview.mock.calls[0][0].rows).toContainEqual(['Minimum reclaim', null]);
    await flush();
    expect(h.execute.mock.calls[0][0].confirmSession).toBe(h.review);
  });
  it('keeps the panel on screen, out of reach, while the same account refreshes', async () => {
    const root = await render(); const body = root.children[1];
    expect(root.textContent).toContain('Your NFTs');
    let finish; h.inventory.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    click(root, 'Refresh NFT actions');
    expect(root.textContent).toContain('Your NFTs'); expect(body.inert).toBe(true); expect(body.getAttribute('aria-busy')).toBe('true');
    expect(root.querySelector('[role=status]').textContent).toBe('Loading NFT actions…');
    finish(native); await flush();
    expect(body.inert).toBe(false); expect(body.hasAttribute('aria-busy')).toBe(false); expect(root.textContent).toContain('Your NFTs');
  });
  it('transfers the selected actual NFT with reviewed recipient, not a tier-derived token ID', async () => {
    h.holdings.mockResolvedValue({ ...owned, tokens: [{ tokenId: '901', tierId: 7n }] });
    const root = await render(); expect(root.textContent).toContain('tier 7: Orange Team'); root.querySelector('input[type=checkbox]').checked = true; root.querySelector('input[aria-label="Transfer recipient"]').value = hook; click(root, 'Review NFT transfer'); await flush();
    expect(h.prepareTransfer.mock.lastCall[1]).toMatchObject({ tokenId: 901n, recipient: hook });
  });
  it('shows read failure and Retry with no unused transaction fields', async () => {
    h.holdings.mockRejectedValue(new Error('RPC unavailable')); const root = await render(); expect(root.textContent).toContain('RPC unavailable'); expect(root.querySelector('input')).toBeNull(); click(root, 'Retry'); await flush(); expect(h.execute).not.toHaveBeenCalled();
  });
  it('does not mistake an empty candidate page for empty holdings and continues the same snapshot', async () => {
    h.holdings.mockResolvedValueOnce({ ...owned, tokens: [], nextCursor: '100', complete: false }).mockResolvedValue(owned); const root = await render(); expect(root.textContent).toContain('Owned NFTs: 1'); expect(root.textContent).toContain('More NFT candidates'); click(root, 'Load more owned NFTs'); await flush();
    expect(h.holdings.mock.lastCall[1]).toMatchObject({ cursor: '100', blockNumber: 50n }); expect(root.textContent).toContain('NFT 901');
  });
  it('preserves selected NFTs and typed inputs when another holdings page arrives', async () => {
    h.holdings.mockResolvedValueOnce({ ...owned, nextCursor: '100', complete: false }).mockResolvedValue({ ...owned, tokens: [{ tokenId: 902n, tierId: 1n }] });
    const root = await render(); root.querySelector('input[type=checkbox]').checked = true; root.querySelector('input[type=number]').value = '2'; root.querySelector('input[aria-label="Transfer recipient"]').value = hook;
    click(root, 'Load more owned NFTs'); await flush(); expect(root.querySelector('input[type=checkbox]').checked).toBe(true); expect(root.querySelector('input[type=number]').value).toBe('2'); expect(root.querySelector('input[aria-label="Transfer recipient"]').value).toBe(hook);
  });
  it('cannot replace submitted transaction recovery with a late holdings page', async () => {
    let finish; h.holdings.mockResolvedValueOnce({ ...owned, nextCursor: '100', complete: false }).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const root = await render(); click(root, 'Load more owned NFTs'); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush();
    h.execute.mock.calls[0][0].onError('Receipt unavailable', { submittedHash: TX }); finish(owned); await flush(); expect(root.textContent).toContain('Check original transaction'); expect(root.textContent).not.toContain('Review NFT mint'); expect(h.execute).toHaveBeenCalledTimes(1);
  });
  it('does not show another account stale pagination results or prepare after account change', async () => {
    let finish; h.holdings.mockResolvedValueOnce({ ...owned, nextCursor: '100', complete: false }).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({ ...owned, tokens: [], totalOwned: 0n });
    const root = await render(); click(root, 'Load more owned NFTs'); h.account = hook; h.change(); await flush(); finish(owned); await flush(); expect(root.textContent).toContain('Owned NFTs: 0'); expect(root.textContent).not.toContain('NFT 901'); expect(h.execute).not.toHaveBeenCalled();
  });
  it('checks original account after pending preparation and never hands a changed account to the engine', async () => {
    let finish; h.preparePay.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint');
    h.account = hook; h.change(); finish(pay); await flush(); expect(h.execute).not.toHaveBeenCalled(); expect(root.textContent).toContain('account changed');
  });
  it('refreshes the current account before exposing actions after a prior account submission becomes pending', async () => {
    const root = await render(), originalAccount = h.account; root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.lastCall[0];
    h.account = hook; h.change(); let finish; h.holdings.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); call.onError('Receipt unavailable', { submittedHash: TX }); await flush();
    expect(root.textContent).toContain('Loading NFT actions'); expect(root.textContent).not.toContain('NFT 901'); expect(root.querySelector('input')).toBeNull();
    finish({ ...owned, tokens: [], totalOwned: 0n }); await flush(); expect(root.textContent).toContain('Owned NFTs: 0'); expect(root.textContent).not.toContain('NFT 901'); expect(root.textContent).not.toContain('Check original transaction'); expect(localStorage.getItem(storedKeys()[0])).toContain(originalAccount); expect(localStorage.getItem(storedKeys()[0])).toContain(TX);
  });
  it('fits long native names and diagnostic hashes with explicit wrapping', async () => {
    h.inventory.mockResolvedValue({ ...native, tiers: [{ ...native.tiers[0], name: 'A'.repeat(300) }] }); const root = await render(); expect(root.style.overflowWrap).toBe('anywhere'); expect(root.querySelector('label span').style.overflowWrap).toBe('anywhere'); expect(root.querySelector('[role=status]').style.wordBreak).toBe('break-word'); expect(root.querySelector('input[type=number]').max).toBe('128');
  });
  it('finishes original receipt proof and clears its exact saved record after unmount without new reads', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.lastCall[0]; await call.onSubmitted(TX); call.onStatus('Submitted', 'pending', { phase: 'receipt', hash: TX });
    let finish; h.verify.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); const proof = call.verifyReceipt({ status: 'success', transactionHash: TX }).then(() => call.onSuccess('Confirmed', { phase: 'done', hash: TX }));
    root.dispose(); root.remove(); finish(); await proof; expect(h.verify).toHaveBeenCalledTimes(1); expect(heldWrites()).toBe(0); expect(h.inventory).toHaveBeenCalledTimes(1); expect(h.holdings).toHaveBeenCalledTimes(1); expect(h.execute).toHaveBeenCalledTimes(1);
  });
  it('finishes original recovery proof after wallet change without replacing current account UI or loading again', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); h.execute.mock.lastCall[0].onError('Receipt unavailable', { submittedHash: TX }); await flush();
    let finish; h.verify.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); click(root, 'Check original transaction'); await flush(); h.account = hook; h.holdings.mockResolvedValue({ ...owned, tokens: [], totalOwned: 0n }); h.change(); await flush(); const readCount = h.inventory.mock.calls.length;
    finish(); await flush(); expect(heldWrites()).toBe(0); expect(h.inventory).toHaveBeenCalledTimes(readCount); expect(root.textContent).toContain('Owned NFTs: 0'); expect(root.textContent).not.toContain('Original NFT transaction');
  });
  it('keeps a Safe proposal pending while refreshing visible holdings without claiming verified execution', async () => {
    const root = await render(); root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.calls[0][0]; await call.onSuccess('Proposed to your Safe', { phase: 'proposed' }); expect(root.textContent).toContain('Proposed to your Safe'); expect(root.textContent).not.toContain('verified onchain'); expect(h.inventory).toHaveBeenCalledTimes(2);
  });
  it('preserves submitted receipt context and retries only verification after a failed proof', async () => {
    const root = await render(), originalAccount = h.account; root.querySelector('input[type=number]').value = '1'; click(root, 'Review NFT mint'); await flush(); const call = h.execute.mock.calls[0][0], receipt = { status: 'success', transactionHash: TX, blockNumber: 70n };
    h.verify.mockRejectedValueOnce(new Error('Receipt not canonical'));
    await expect(call.verifyReceipt(receipt)).rejects.toThrow('not canonical'); call.onError('Receipt not canonical', { submittedHash: TX }); await flush();
    expect(root.textContent).not.toContain('Review NFT mint'); expect(root.textContent).toContain('Check original transaction');
    h.verify.mockResolvedValue(undefined); click(root, 'Check original transaction'); await flush();
    expect(h.execute).toHaveBeenCalledTimes(1); expect(h.preparePay).toHaveBeenCalledTimes(1); expect(h.verify.mock.lastCall).toEqual([h.client, { hook, implementation: hook, account: originalAccount, transaction }, receipt]); expect(root.textContent).toContain('verified onchain');
  });
  it('fails closed on changed native identity and never replaces failed refresh with success', async () => {
    h.inventory.mockResolvedValue({ ...native, hook: h.account }); const root = await render(); expect(root.textContent).toContain('identity changed'); expect(root.querySelector('input')).toBeNull(); expect(h.holdings).not.toHaveBeenCalled();
  });
  it('hides mint and cashout during scoring and prevents View as transactions', async () => {
    h.inventory.mockResolvedValue({ ...native, phase: 3 }); const root = await render(); expect(root.textContent).not.toContain('Review NFT mint'); expect(root.textContent).not.toContain('Review NFT cash out'); h.viewAs = hook; h.change(); await flush(); expect(root.querySelector('input')).toBeNull(); expect(root.textContent).toContain('Leave View as');
  });
});
