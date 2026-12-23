import { walletInvocationFor } from './wallet-invocation-fixture.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keccak256 } from 'viem';

const state = vi.hoisted(() => ({
  account: '0x1111111111111111111111111111111111111111',
  wallet: null,
  client: null,
  review: null,
}));

vi.mock('../src/component-base.js', () => ({
  invokeWallet: (...args) => walletInvocationFor(state)(...args), isSafeConnected: () => false, getWalletClient: () => state.wallet,
  getAccount: () => state.account,
  createPublicClientForChain: () => state.client,
  getAddress: () => '0x2222222222222222222222222222222222222222',
  switchChain: vi.fn(async chainId => { state.wallet.getChainId.mockResolvedValue(chainId); }),
  getViewAs: () => null,
  VIEW_AS_TX_ERROR: 'View as is read-only.',
  waitForTrackedTransactionReceipt: (client, hash, wallet, chainId) => client.track(hash, wallet, chainId),
  confirmTransactionModal: (...args) => state.review(...args),
}));

vi.mock('../src/chain.js', () => ({
  CHAINS: Object.fromEntries([1, 10, 8453, 42161, 11155111, 11155420, 84532, 421614].map(id => [id, { id }])),
  chainNameFor: id => (id === 1 ? 'Ethereum' : `chain ${id}`),
}));

import {
  RELAYR_NATIVE_TOKEN,
  RELAYR_PAYMENT_ADDRESS,
  RELAYR_PAYMENT_CODE_HASH,
  RELAYR_PAYMENT_SELECTOR,
  relayrPay,
  relayrPostBundle,
  relayrPaymentOptions,
  relayrPaymentDetails,
  saveRelayrPendingSession,
  loadRelayrPendingSession,
  restoreUnsentRelayrPayment,
  requireUnpaidRelayrSession,
} from '../src/relayr.js';

const HASH = `0x${'ab'.repeat(32)}`;
const BUNDLE_UUID = '01234567-89ab-cdef-0123-456789abcdef';
const OTHER_UUID = 'fedcba98-7654-3210-fedc-ba9876543210';
const NOW = 2_000_000_000;
const DEADLINE = NOW + 3600;
// Canonical runtime at RELAYR_PAYMENT_ADDRESS. Its exact hash is pinned by relayr.js.
const PAYMENT_RUNTIME = '0x608060405260043610156010575f80fd5b5f3560e01c63103903a7146022575f80fd5b604036600319011260ef576004356fffffffffffffffffffffffffffffffff19811680910360ef5760243564ffffffffff811680910360ef5780421160ce575f341560c6575b5f8080809373755ff2f75a0a586ecfa2b9a3c959cb662458a1053491f11560bb5760407fb96b060a9c075a83da0cf1f9405deeb5df21df681a762de16c3d5eaf99531cd8918151903482526020820152a2005b6040513d5f823e3d90fd5b506108fc6068565b90630f01bd8760e21b5f5260045260245264ffffffffff421660445260645ffd5b5f80fdfea26469706673582212206ea0d2ba1e0cb26cc9293b24f1a7aecc1de7e328ca83d6b3bf5382ac44c7390064736f6c634300081a0033';

function paymentCalldata(uuid = BUNDLE_UUID, deadline = DEADLINE, selector = RELAYR_PAYMENT_SELECTOR) {
  var uuidWord = uuid.replace(/-/g, '').toLowerCase().padEnd(64, '0');
  var deadlineWord = BigInt(deadline).toString(16).padStart(64, '0');
  return selector + uuidWord + deadlineWord;
}

function paymentFor(overrides = {}) {
  var deadline = Object.prototype.hasOwnProperty.call(overrides, 'deadline') ? overrides.deadline : DEADLINE;
  return {
    chain: 1,
    target: RELAYR_PAYMENT_ADDRESS,
    token: RELAYR_NATIVE_TOKEN,
    amount: '1',
    calldata: paymentCalldata(BUNDLE_UUID, deadline),
    payment_deadline: String(deadline),
    ...overrides,
  };
}

async function publishFor(chainIds, payments = [paymentFor()]) {
  const uuid = BUNDLE_UUID;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({
    bundle_uuid: uuid, payment_info: payments,
    tx_uuids: chainIds.map((_, index) => '11234567-89ab-cdef-0123-' + String(index + 1).padStart(12, '0')),
  }) })));
  return relayrPostBundle(chainIds.map(chain => ({ chain, target: '0x3333333333333333333333333333333333333333', data: '0x1234', value: '0' })));
}

describe('Relayr payment quote authentication', () => {
  it('accepts only the canonical payment target, selector, and native token', () => {
    expect(relayrPaymentDetails(paymentFor(), BUNDLE_UUID, NOW)).toMatchObject({
      chainId: 1,
      target: RELAYR_PAYMENT_ADDRESS,
      amount: 1n,
      bundleUuid: BUNDLE_UUID,
      deadline: BigInt(DEADLINE),
    });
    expect(() => relayrPaymentDetails(paymentFor({
      target: '0x2222222222222222222222222222222222222222',
    }), BUNDLE_UUID, NOW)).toThrow(/unrecognized payment contract/i);
    expect(() => relayrPaymentDetails(paymentFor({
      token: '0x0000000000000000000000000000000000000000',
    }), BUNDLE_UUID, NOW)).toThrow(/unsupported payment token/i);
    expect(() => relayrPaymentDetails(paymentFor({
      calldata: paymentCalldata(BUNDLE_UUID, DEADLINE, '0xdeadbeef'),
    }), BUNDLE_UUID, NOW)).toThrow(/unrecognized payment function/i);
  });

  it('binds calldata to the exact bundle UUID and quoted deadline', () => {
    expect(() => relayrPaymentDetails(paymentFor(), OTHER_UUID, NOW)).toThrow(/does not match this bundle/i);
    expect(() => relayrPaymentDetails(paymentFor({
      calldata: paymentCalldata(BUNDLE_UUID, DEADLINE + 1),
    }), BUNDLE_UUID, NOW)).toThrow(/does not match the quote deadline/i);
  });

  it('rejects a quote at or inside the payment-expiry safety window', () => {
    var expiring = paymentFor({ deadline: NOW + 15 });
    expect(() => relayrPaymentDetails(expiring, BUNDLE_UUID, NOW)).toThrow(/quote expired/i);
    expect(relayrPaymentDetails(paymentFor({ deadline: NOW + 16 }), BUNDLE_UUID, NOW).deadline)
      .toBe(BigInt(NOW + 16));
  });
});

describe('Relayr payment receipt tracking', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  beforeEach(async () => {
    state.account = '0x1111111111111111111111111111111111111111';
    state.review = vi.fn().mockResolvedValue(true);
    state.wallet = {
      getChainId: vi.fn().mockResolvedValue(1),
      sendTransaction: vi.fn().mockResolvedValue(HASH),
    };
    state.client = {
      request: vi.fn(async function ({ method }) {
        if (method === 'eth_getCode') return PAYMENT_RUNTIME;
        if (method === 'eth_call') return '0x';
        throw new Error('unexpected RPC method');
      }),
      call: vi.fn(),
      simulateContract: vi.fn(),
      track: vi.fn().mockResolvedValue({ status: 'success' }),
    };
    await publishFor([1]);
  });

  it.each([11155111, 11155420, 84532, 421614])('funds testnet %s only after exact runtime, review, and destination verification', async chain => {
    const payment = paymentFor({ chain });
    await publishFor([11155111, 84532], [payment]);
    await expect(relayrPay(payment, state.account, null, BUNDLE_UUID)).resolves.toBe(HASH);
    expect(state.wallet.sendTransaction).toHaveBeenCalledWith(expect.objectContaining({ chain: { id: chain }, to: RELAYR_PAYMENT_ADDRESS, value: 1n }));
    expect(state.client.request).toHaveBeenCalledWith({ method: 'eth_getCode', params: [RELAYR_PAYMENT_ADDRESS, 'latest'] });
    expect(state.review).toHaveBeenCalledWith(expect.objectContaining({ chainId: chain }), expect.anything());
  });

  it.each([
    [[11155111, 84532], 1],
    [[1, 8453], 84532],
  ])('rejects bypassing the chooser to fund %j on wrong-family chain %s', async (destinations, chain) => {
    const quote = await publishFor(destinations, [paymentFor({ chain })]);
    // Even a changed caller-visible binding cannot override the original published destinations.
    quote.expected_transactions = [{ chain }];
    await expect(relayrPay(paymentFor({ chain }), state.account, null, BUNDLE_UUID)).rejects.toThrow(/same network family/);
    expect(state.client.request).not.toHaveBeenCalled();
    expect(state.review).not.toHaveBeenCalled();
    expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
    expect(() => relayrPaymentOptions(quote)).toThrow(/no payment option in the destination network family/);
  });

  it('rejects a payment without its original published destination quote', async () => {
    const uuid = '00000000-1111-2222-3333-444444444444';
    await expect(relayrPay(paymentFor({ calldata: paymentCalldata(uuid) }), state.account, null, uuid)).rejects.toThrow(/original Relayr destination quote is unavailable/);
    expect(state.client.request).not.toHaveBeenCalled();
    expect(state.review).not.toHaveBeenCalled();
    expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it('checks network family again if the selected payment changes during review', async () => {
    await publishFor([11155111, 84532]);
    const payment = paymentFor({ chain: 84532 });
    state.review.mockImplementation(async () => { payment.chain = 1; return true; });
    await expect(relayrPay(payment, state.account, null, BUNDLE_UUID)).rejects.toThrow(/same network family/);
    expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it('requires exact runtime authentication, mandatory review, and a raw no-CCIP simulation', async () => {
    const submitted = vi.fn();
    await expect(relayrPay(paymentFor(), state.account, submitted, BUNDLE_UUID)).resolves.toBe(HASH);
    expect(keccak256(PAYMENT_RUNTIME)).toBe(RELAYR_PAYMENT_CODE_HASH);
    expect(state.review).toHaveBeenCalledOnce();
    expect(state.review).toHaveBeenCalledWith(expect.objectContaining({
      address: RELAYR_PAYMENT_ADDRESS,
      calldata: paymentCalldata(),
      value: 1n,
    }), expect.objectContaining({ title: 'Review Relayr payment' }));
    expect(state.client.request).toHaveBeenCalledWith({
      method: 'eth_getCode', params: [RELAYR_PAYMENT_ADDRESS, 'latest'],
    });
    expect(state.client.request).toHaveBeenCalledWith({
      method: 'eth_call',
      params: [{
        from: state.account,
        to: RELAYR_PAYMENT_ADDRESS,
        value: '0x1',
        data: paymentCalldata(),
        gas: '0x249f0',
      }, 'latest'],
    });
    expect(state.client.call).not.toHaveBeenCalled();
    expect(state.client.simulateContract).not.toHaveBeenCalled();
    expect(state.review.mock.invocationCallOrder[0]).toBeLessThan(state.wallet.sendTransaction.mock.invocationCallOrder[0]);
    expect(submitted).toHaveBeenCalledWith(HASH);
    expect(submitted.mock.invocationCallOrder[0]).toBeLessThan(state.client.track.mock.invocationCallOrder[0]);
  });

  it('names the shortfall when the wallet holds less than the payment, whatever the node said', async () => {
    const refused = new Error('RPC request failed');
    state.client.request.mockImplementation(async ({ method, params }) => {
      if (method === 'eth_getCode') return PAYMENT_RUNTIME;
      if (method === 'eth_call' && params[0].to === RELAYR_PAYMENT_ADDRESS) throw refused;
      return '0x';
    });
    state.client.getBalance = vi.fn(async () => 2n);
    const payment = paymentFor({ amount: '5' });
    await publishFor([1], [payment]);
    await expect(relayrPay(payment, state.account, vi.fn(), BUNDLE_UUID)).rejects.toMatchObject({
      message: 'Not enough ETH on Ethereum. The payment is 0.000000000000000005 ETH and this wallet holds 0.000000000000000002 ETH.', cause: refused,
    });
    // Enough ETH, or a balance that cannot be read: the node's own failure stands.
    state.client.getBalance = vi.fn(async () => 5n);
    await expect(relayrPay(payment, state.account, vi.fn(), BUNDLE_UUID)).rejects.toBe(refused);
    delete state.client.getBalance;
    await expect(relayrPay(payment, state.account, vi.fn(), BUNDLE_UUID)).rejects.toBe(refused);
    expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it('rejects a different runtime before review or wallet submission', async () => {
    state.client.request.mockImplementation(async function ({ method }) {
      if (method === 'eth_getCode') return '0x6000';
      if (method === 'eth_call') return '0x';
      throw new Error('unexpected RPC method');
    });
    await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID))
      .rejects.toThrow(/contract code is not recognized/i);
    expect(state.review).not.toHaveBeenCalled();
    expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it('never opens the wallet when the mandatory payment review is cancelled', async () => {
    state.review.mockResolvedValue(false);
    await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID)).rejects.toThrow(/cancelled/i);
    expect(state.review).toHaveBeenCalledOnce();
    expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it('keeps a receipt RPC failure explicitly submitted and non-retryable', async () => {
    state.client.track.mockRejectedValue(new Error('Invalid RPC parameters'));
    const submitted = vi.fn();
    await expect(relayrPay(paymentFor(), state.account, submitted, BUNDLE_UUID)).rejects.toMatchObject({
      name: 'RelayrPaymentSubmittedError',
      code: 'RELAYR_PAYMENT_SUBMITTED',
      hash: HASH,
      chainId: 1,
    });
    expect(submitted).toHaveBeenCalledWith(HASH);
  });

  it('journals before opening the wallet and preserves an uncertain submission without a hash', async () => {
    const sending = vi.fn();
    const submitted = vi.fn();
    state.wallet.sendTransaction.mockRejectedValue(new Error('Provider disconnected after broadcast'));
    await expect(relayrPay(paymentFor(), state.account, submitted, BUNDLE_UUID, null, sending))
      .rejects.toMatchObject({ code: 'RELAYR_PAYMENT_UNCERTAIN', bundleUuid: BUNDLE_UUID, chainId: 1 });
    expect(sending).toHaveBeenCalledOnce();
    expect(sending.mock.invocationCallOrder[0]).toBeLessThan(state.wallet.sendTransaction.mock.invocationCallOrder[0]);
    expect(submitted).not.toHaveBeenCalled();
    expect(state.client.track).not.toHaveBeenCalled();
  });

  it('rechecks caller freshness after the final chain await and releases only the unsent payment', async () => {
    let finish, started;
    const reading = new Promise(resolve => { started = resolve; });
    state.wallet.getChainId.mockResolvedValueOnce(1).mockImplementationOnce(() => { started(); return new Promise(resolve => { finish = resolve; }); });
    const sending = vi.fn(), unsent = vi.fn(), fresh = vi.fn(() => { throw new Error('schedule expired'); });
    const pending = relayrPay(paymentFor(), state.account, null, BUNDLE_UUID, null, sending, unsent, fresh).catch(error => error);
    await reading; expect(sending).toHaveBeenCalledOnce(); expect(fresh).not.toHaveBeenCalled();
    finish(1); const error = await pending;
    expect(error).toMatchObject({ message: 'schedule expired', walletNotInvoked: true });
    expect(unsent).toHaveBeenCalledOnce(); expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it.each([false, true])('releases a definite rejection before the payment lock closes (nested: %s)', async nested => {
    const rejection = Object.assign(new Error('User rejected'), { code: 4001 });
    const error = nested ? new Error('Provider error', { cause: rejection }) : rejection;
    let locked = false;
    vi.stubGlobal('navigator', { locks: { request: async (key, _options, callback) => {
      locked = true;
      try { return await callback({ name: key }); } finally { locked = false; }
    } } });
    const unsent = vi.fn(() => { expect(locked).toBe(true); });
    state.wallet.sendTransaction.mockRejectedValue(error);
    await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID, null, vi.fn(), unsent)).rejects.toBe(error);
    expect(unsent).toHaveBeenCalledOnce();
    expect(state.client.track).not.toHaveBeenCalled();
  });

  it('journals the submitted hash before the payment lock closes', async () => {
    let locked = false;
    vi.stubGlobal('navigator', { locks: { request: async (key, _options, callback) => {
      locked = true;
      try { return await callback({ name: key }); } finally { locked = false; }
    } } });
    const submitted = vi.fn(() => { expect(locked).toBe(true); });
    await expect(relayrPay(paymentFor(), state.account, submitted, BUNDLE_UUID)).resolves.toBe(HASH);
    expect(submitted).toHaveBeenCalledWith(HASH);
  });

  describe('after the payment lock lapsed (suspended in the wallet)', () => {
    // Each request gets its own lock: `lapse()` loses the current one; a later request takes a fresh one.
    let handles;
    const lapse = () => { handles.at(-1).lost = true; };
    beforeEach(() => {
      handles = [];
      vi.stubGlobal('navigator', { locks: { request: async (key, _options, callback) => {
        const handle = { name: key, lost: false };
        handle.held = async () => !handle.lost;
        handle.assertHeld = async () => { if (handle.lost) throw Object.assign(new Error('lost'), { name: 'LockLostError', code: 'LOCK_LOST' }); };
        handles.push(handle);
        return callback(handle);
      } } });
    });
    // The caller's real journal: a quote saved as sending for this attempt.
    const SCOPE = 'lapsed-payment';
    function journal() {
      const session = saveRelayrPendingSession(SCOPE, { account: state.account, bundleUuid: BUNDLE_UUID, paymentState: 'quoted', expectedCount: 1 });
      return {
        sending: () => { session.paymentState = 'sending'; session.paymentAttempt = 'attempt-1'; saveRelayrPendingSession(SCOPE, session); },
        unsent: () => restoreUnsentRelayrPayment(SCOPE, session),
        submitted: hash => { session.paymentHash = hash; session.paymentState = null; saveRelayrPendingSession(SCOPE, session); },
        saved: () => loadRelayrPendingSession(SCOPE, { account: state.account }),
      };
    }
    it('never journals sending or opens the wallet', async () => {
      const sending = vi.fn(), unsent = vi.fn();
      // Lapses inside the payment lock, before its fence.
      const reverify = () => { if (handles.length) lapse(); };
      await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID, reverify, sending, unsent)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(sending).not.toHaveBeenCalled(); expect(unsent).not.toHaveBeenCalled(); expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
    });
    it('never journals sending or opens the wallet once the caller\'s plan lock lapsed', async () => {
      const sending = vi.fn(), unsent = vi.fn(), planLock = { held: async () => false, assertHeld: async () => { throw Object.assign(new Error('lost'), { name: 'LockLostError', code: 'LOCK_LOST' }); } };
      await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID, null, sending, unsent, null, [planLock])).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(sending).not.toHaveBeenCalled(); expect(unsent).not.toHaveBeenCalled(); expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
    });
    it('restores the quote under a fresh lock when the wallet was refused unsent', async () => {
      const j = journal();
      await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID, null, () => { j.sending(); lapse(); }, j.unsent))
        .rejects.toMatchObject({ code: 'LOCK_LOST', walletNotInvoked: true });
      expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
      expect(handles).toHaveLength(2);
      expect(j.saved()).toMatchObject({ bundleUuid: BUNDLE_UUID, paymentState: 'quoted', paymentHash: null });
      expect(() => requireUnpaidRelayrSession(SCOPE, BUNDLE_UUID)).not.toThrow();
    });
    it('restores the quote under a fresh lock after a definite 4001 rejection', async () => {
      const j = journal();
      state.wallet.sendTransaction.mockImplementation(async () => { lapse(); throw Object.assign(new Error('User rejected'), { code: 4001 }); });
      await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID, null, j.sending, j.unsent)).rejects.toMatchObject({ code: 4001 });
      expect(j.saved()).toMatchObject({ paymentState: 'quoted', paymentHash: null });
      expect(() => requireUnpaidRelayrSession(SCOPE, BUNDLE_UUID)).not.toThrow();
    });
    it('leaves a newer attempt on the same bundle as it is', async () => {
      const j = journal();
      state.wallet.sendTransaction.mockImplementation(async () => {
        lapse();
        // Another window took the lock and started its own attempt.
        saveRelayrPendingSession(SCOPE, { ...j.saved(), paymentAttempt: 'attempt-2' });
        throw Object.assign(new Error('User rejected'), { code: 4001 });
      });
      await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID, null, j.sending, j.unsent)).rejects.toMatchObject({ code: 4001 });
      expect(j.saved()).toMatchObject({ paymentState: 'sending', paymentAttempt: 'attempt-2' });
    });
    it('saves a hash returned after the lapse under a fresh lock and reports it submitted', async () => {
      const j = journal();
      state.wallet.sendTransaction.mockImplementation(async () => { lapse(); return HASH; });
      await expect(relayrPay(paymentFor(), state.account, j.submitted, BUNDLE_UUID, null, j.sending, j.unsent)).rejects.toMatchObject({
        code: 'RELAYR_PAYMENT_SUBMITTED', hash: HASH, chainId: 1, cause: { code: 'LOCK_LOST' },
      });
      expect(handles).toHaveLength(2);
      expect(j.saved()).toMatchObject({ paymentHash: HASH });
    });
    it('never replays the whole session once another window took the payment lock since', async () => {
      const j = journal(), submitted = vi.fn(j.submitted);
      const { browserLocks } = await import('../src/browser-locks.js');
      state.wallet.sendTransaction.mockImplementation(async () => {
        lapse();
        await browserLocks().request('jb-relayr-payment:' + state.account.toLowerCase(), {}, async () => {});
        return HASH;
      });
      await expect(relayrPay(paymentFor(), state.account, submitted, BUNDLE_UUID, null, j.sending, j.unsent)).rejects.toMatchObject({
        code: 'RELAYR_PAYMENT_SUBMITTED', hash: HASH,
      });
      expect(submitted).not.toHaveBeenCalled();
      expect(j.saved()).toMatchObject({ paymentState: 'sending', paymentAttempt: 'attempt-1', paymentHash: null });
    });
  });

  it.each([new Error('Provider disconnected'), Object.assign(new Error('User rejected'), { name: 'UserRejectedRequestError' })])(
    'does not release a sending attempt without explicit rejection evidence: %s', async error => {
      const unsent = vi.fn();
      state.wallet.sendTransaction.mockRejectedValue(error);
      await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID, null, vi.fn(), unsent))
        .rejects.toMatchObject({ code: 'RELAYR_PAYMENT_UNCERTAIN' });
      expect(unsent).not.toHaveBeenCalled();
    });

  it('does not open the wallet when another pending bundle prevents journaling', async () => {
    const conflict = Object.assign(new Error('A bundle is already pending'), { code: 'RELAYR_PENDING_CONFLICT' });
    await expect(relayrPay(paymentFor(), state.account, null, BUNDLE_UUID, null, () => { throw conflict; }))
      .rejects.toBe(conflict);
    expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it('checks the exact signed request again inside the final payment lock and blocks stale nonce execution', async () => {
    const target = '0x3333333333333333333333333333333333333333';
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({
      bundle_uuid: OTHER_UUID, tx_uuids: ['11234567-89ab-cdef-0123-456789abcdef'], payment_info: [],
    }) })));
    try {
      await relayrPostBundle([{ chain: 1, target, data: '0x12345678', value: '12' }]);
      let destinationCalls = 0;
      state.client.request.mockImplementation(async ({ method, params }) => {
        if (method === 'eth_getCode') return PAYMENT_RUNTIME;
        if (method === 'eth_call' && params[0].to === target && ++destinationCalls === 2) throw new Error('Forwarder nonce advanced after review');
        return '0x';
      });
      const sending = vi.fn();
      await expect(relayrPay(paymentFor({ calldata: paymentCalldata(OTHER_UUID) }), state.account, null, OTHER_UUID, null, sending))
        .rejects.toThrow(/no longer simulates/);
      expect(state.review).toHaveBeenCalledOnce();
      expect(destinationCalls).toBe(2);
      expect(sending).not.toHaveBeenCalled();
      expect(state.wallet.sendTransaction).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
