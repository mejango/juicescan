import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeFunctionData, encodeFunctionResult, pad } from 'viem';

const mocks = vi.hoisted(() => ({
  account: '0x1111111111111111111111111111111111111111',
  execute: vi.fn(), simulate: vi.fn(), review: vi.fn(), client: vi.fn(), safe: vi.fn(),
  resumeQuote: vi.fn(), paymentOptions: vi.fn(), postBundle: vi.fn(),
  forward: vi.fn(), pay: vi.fn(), poll: vi.fn(), retireExpired: vi.fn(), pending: vi.fn(), pin: vi.fn(),
}));
vi.mock('../src/component-base.js', async (original) => ({
  ...await original(),
  getAccount: () => mocks.account,
  getWalletClient: () => ({ getChainId: async () => 1 }),
  executeTransaction: mocks.execute,
  simulateTransaction: mocks.simulate,
  confirmTransactionModal: mocks.review,
  openPendingReview: mocks.pending,
  createPublicClientForChain: mocks.client,
}));
vi.mock('../src/wallet.js', async (original) => ({ ...await original(), isSafeConnected: mocks.safe }));
vi.mock('../src/ipfs-pin.js', async (original) => ({ ...await original(), pinJson: mocks.pin }));
vi.mock('../src/relayr.js', async (original) => ({ ...await original(),
  relayrResumeQuotedBundle: mocks.resumeQuote, relayrPaymentOptions: mocks.paymentOptions, relayrPostBundle: mocks.postBundle,
  buildForwardedTx: mocks.forward, relayrPay: mocks.pay, relayrPoll: mocks.poll, retireExpiredUnpaidRelayrSession: mocks.retireExpired,
}));

import { __test, withSafeCreation } from '../src/create-flow.js';
import { saveRelayrPendingSession, loadRelayrPendingSession, clearRelayrPendingSession } from '../src/relayr.js';

const ALICE = '0x1111111111111111111111111111111111111111';
const TARGET = '0x2222222222222222222222222222222222222222';
const HASH1 = '0x' + 'a'.repeat(64);
const HASH2 = '0x' + 'b'.repeat(64);
const KEY = 'jb-create-direct-launch';
const abi = [{ type: 'function', name: 'launchProjectFor', stateMutability: 'payable',
  inputs: [{ name: 'start', type: 'uint48' }], outputs: [] }];

function plans() {
  return [11155111, 84532].map((chainId) => ({
    chainId, address: TARGET, abi, args: [1999999999n], value: 7n, status: 'ready', hash: null,
  }));
}
function state() {
  return Object.assign(__test.initState(), { _push: vi.fn(), chainIds: [11155111, 84532] });
}
function clientFor(session, overrides = {}) {
  return (chainId) => {
    const plan = session.plans.find((p) => p.chainId === chainId);
    return {
      getTransactionReceipt: vi.fn(async ({ hash }) => ({ transactionHash: hash, status: 'success', logs: [] })),
      getTransaction: vi.fn(async () => ({
        from: ALICE, to: plan.address, chainId, input: encodeFunctionData({ abi: plan.abi, functionName: 'launchProjectFor', args: plan.args }), value: plan.value,
      })),
      ...overrides,
    };
  };
}
// What executeTransaction does once the wallet returns `hash`: the caller's onSubmitted journals it first.
async function confirmSend(opts, hash) {
  try { await opts.onSubmitted?.(hash); }
  catch (error) { opts.onError(error.message, { userRejected: false, submittedHash: hash, error }); return; }
  opts.onStatus('Submitted', 'pending', { hash, phase: 'receipt', chainId: opts.chainId });
  opts.onSuccess('Confirmed', { hash, phase: 'done' });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  __test.clearCreateDirectSession({});
  mocks.account = ALICE;
  mocks.safe.mockReturnValue(false);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: vi.fn(async (_, options, callback) => callback({ name: KEY })) } });
  mocks.review.mockResolvedValue(true);
  mocks.pin.mockResolvedValue('ipfs://QmNLfbof5rLekrACjeuLk9JmGZD2HDBHCU4z16iYKmx5SE');
  // The dialog that opens before its reads land: its review step is the same `mocks.review` the tests script.
  mocks.pending.mockImplementation(() => ({
    closed: false, setRows: vi.fn(), fail: vi.fn(), close: vi.fn(),
    showNext: async (payload, options) => (await mocks.review(payload, options)) ? { ok: true, showStatus: vi.fn(), close: vi.fn() } : { ok: false },
    confirm: async (payload, options) => !!(await mocks.review(payload, options)),
  }));
  mocks.simulate.mockResolvedValue({});
  mocks.resumeQuote.mockReturnValue(null);
  mocks.paymentOptions.mockImplementation((quote) => quote.payment_info);
  mocks.forward.mockImplementation(async (chain, from, target, data, gas, value) => ({ chain, target, data, value: String(value) }));
});

describe('direct multichain creation recovery', () => {
  it('keeps mixed-network creation direct and preserves the shared launch start', async () => {
    const draft = state();
    draft.chainIds = [11155111, 8453];
    draft.projectType = 'custom';
    draft.details.name = 'Testnet launch';
    draft.details.owner = ALICE;
    const sent = new Map();
    mocks.client.mockImplementation((chainId) => ({
      readContract: vi.fn(async () => 7n),
      getTransactionReceipt: vi.fn(async ({ hash }) => ({ transactionHash: hash, status: 'success', logs: [] })),
      getTransaction: vi.fn(async () => {
        const opts = sent.get(chainId);
        return { from: ALICE, to: opts.address, value: opts.value, input: encodeFunctionData({ abi: opts.abi, functionName: opts.functionName, args: opts.args }) };
      }),
    }));
    mocks.execute.mockImplementation((opts) => { sent.set(opts.chainId, opts); confirmSend(opts, opts.chainId === 11155111 ? HASH1 : HASH2); });
    await __test.runDeploy(draft, ALICE);
    expect(mocks.execute.mock.calls.map(([opts]) => opts.chainId)).toEqual([11155111, 8453]);
    expect(mocks.review.mock.calls[0][1].title).toBe('Review the transactions');
    expect(mocks.review.mock.calls[0][1].note).toContain('in sequence');
    const [first, second] = mocks.execute.mock.calls.map(([opts]) => opts);
    expect(first.args[3][0].mustStartAtOrAfter).toBe(second.args[3][0].mustStartAtOrAfter);
    expect(mocks.forward).not.toHaveBeenCalled();
    expect(mocks.postBundle).not.toHaveBeenCalled();
  });

  it('journals each launch leg once: its own record, not also the shared write hold', async () => {
    const draft = state(), session = { account: ALICE, plans: plans() };
    await __test.saveCreateDirectSession(draft, session);
    mocks.client.mockImplementation(clientFor(session));
    mocks.execute.mockImplementation(async (opts) => {
      expect(typeof opts.onWriteRejected).toBe('function');
      await opts.onSending();
      expect(JSON.parse(localStorage.getItem(KEY)).plans.find((p) => p.chainId === opts.chainId).status).toBe('awaiting-wallet');
      await opts.onWriteRejected();
      expect(JSON.parse(localStorage.getItem(KEY)).plans.find((p) => p.chainId === opts.chainId).status).toBe('ready');
      opts.onError('Transaction rejected by wallet', { userRejected: true });
    });
    await expect(__test.runDeploy(state(), ALICE)).rejects.toThrow('Transaction rejected by wallet');
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });

  it('restores an old direct testnet launch before expanded Relayr eligibility or changed form values', async () => {
    const original = state(), session = { account: ALICE, plans: plans() };
    session.plans[0].hash = HASH1; session.plans[0].status = 'confirmed';
    await __test.saveCreateDirectSession(original, session);
    const stored = localStorage.getItem(KEY);
    __test.clearCreateDirectSession(original);
    localStorage.setItem(KEY, stored);
    const fresh = state(); fresh.chainIds = [1, 10]; fresh.details.name = 'Changed form';
    mocks.client.mockImplementation(clientFor(session));
    mocks.execute.mockImplementationOnce(opts => confirmSend(opts, HASH2));

    await __test.runDeploy(fresh, TARGET);

    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ chainId: 84532, address: TARGET, args: [1999999999n], value: 7n });
    expect(mocks.review.mock.calls[0][1].title).toBe('Review remaining launch transactions');
    expect(fresh._deployedChains).toEqual([11155111, 84532]);
    expect(mocks.forward).not.toHaveBeenCalled(); expect(mocks.postBundle).not.toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('keeps an old direct testnet request with an unknown wallet result blocked instead of switching to Relayr', async () => {
    const original = state(), session = { account: ALICE, plans: plans() };
    session.plans[0].status = 'awaiting-wallet';
    await __test.saveCreateDirectSession(original, session);
    await expect(__test.runDeploy(state(), ALICE)).rejects.toThrow(/interrupted before its transaction hash/);
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.forward).not.toHaveBeenCalled(); expect(mocks.postBundle).not.toHaveBeenCalled();
  });

  it.each(['custom voting', 'reserved supply one'])('keeps saved bytes and refuses a new authorization for %s', async kind => {
    const draft = state(), session = { account: ALICE, recipientIds: 'onchain', plans: plans() };
    const tierAbi = [{ type: 'function', name: 'launchProjectFor', stateMutability: 'payable', inputs: [{ name: 'tier', type: 'tuple', components: [
      { name: 'price', type: 'uint104' }, { name: 'initialSupply', type: 'uint32' }, { name: 'reserveFrequency', type: 'uint16' },
      { name: 'flags', type: 'tuple', components: [{ name: 'useVotingUnits', type: 'bool' }] },
    ] }], outputs: [] }];
    session.plans[0].status = 'confirmed'; session.plans[0].hash = HASH1;
    session.plans[1].abi = tierAbi;
    session.plans[1].args = [{ price: 1n, initialSupply: kind === 'custom voting' ? 2 : 1, reserveFrequency: kind === 'custom voting' ? 0 : 1, flags: { useVotingUnits: kind === 'custom voting' } }];
    mocks.client.mockImplementation(clientFor(session));
    await __test.saveCreateDirectSession(draft, session);
    const original = encodeFunctionData({ abi: tierAbi, functionName: 'launchProjectFor', args: session.plans[1].args });
    await expect(__test.runCreateDirectSession(draft, session, true)).rejects.toThrow(kind === 'custom voting' ? /price-based governance/ : /supply of at least 2/);
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.forward).not.toHaveBeenCalled();
    const saved = __test.loadCreateDirectSession();
    expect(saved.plans[0]).toMatchObject({ hash: HASH1, status: 'confirmed' });
    expect(encodeFunctionData({ abi: tierAbi, functionName: 'launchProjectFor', args: saved.plans[1].args })).toBe(original);
  });

  it('resumes only the rejected remaining leg using the original shared start and exact calldata', async () => {
    const draft = state();
    const session = { account: ALICE, plans: plans() };
    mocks.client.mockImplementation(clientFor(session));
    mocks.execute.mockImplementationOnce((opts) => confirmSend(opts, HASH1));
    mocks.execute.mockImplementationOnce((opts) => opts.onError('Transaction rejected by wallet', { userRejected: true, submittedHash: null }));
    await __test.saveCreateDirectSession(draft, session);
    await expect(__test.runCreateDirectSession(draft, session, false)).rejects.toThrow(/rejected/);
    expect(session.plans.map((p) => p.status)).toEqual(['confirmed', 'ready']);

    const saved = localStorage.getItem(KEY);
    __test.clearCreateDirectSession(draft);
    localStorage.setItem(KEY, saved);
    const restored = __test.loadCreateDirectSession();
    expect(restored.plans[1].args).toEqual([1999999999n]);
    mocks.execute.mockImplementationOnce((opts) => confirmSend(opts, HASH2));
    await __test.runCreateDirectSession(draft, restored, true);

    expect(mocks.execute.mock.calls.map(([opts]) => opts.chainId)).toEqual([11155111, 84532, 84532]);
    expect(mocks.review.mock.calls[0][0].transactions).toHaveLength(1);
    expect(mocks.execute.mock.calls[2][0].args).toEqual(mocks.execute.mock.calls[1][0].args);
    expect(draft._deployedChains).toEqual([11155111, 84532]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  describe('after the launch lock lapsed (suspended in the wallet)', () => {
    // Each request gets its own lock: `lapse()` loses the current one; a later request takes a fresh one.
    let handles;
    const lapse = () => { handles.at(-1).lost = true; };
    beforeEach(() => {
      handles = [];
      navigator.locks.request.mockImplementation(async (name, options, callback) => {
        const handle = { name, lost: false };
        handle.held = async () => !handle.lost;
        handle.assertHeld = async () => { if (handle.lost) throw Object.assign(new Error('lost'), { code: 'LOCK_LOST' }); };
        handles.push(handle);
        return callback(handle);
      });
    });
    const saved = () => JSON.parse(localStorage.getItem(KEY)).plans;
    it('never marks a leg awaiting the wallet, and fences the wallet with the launch lock', async () => {
      const session = { account: ALICE, plans: plans() };
      mocks.client.mockImplementation(clientFor(session));
      let fence;
      mocks.execute.mockImplementationOnce(async (opts) => {
        fence = opts.locks;
        lapse();
        try { await opts.onSending(); } catch (error) { opts.onError(error.message, { userRejected: false }); }
      });
      await expect(__test.runCreateDirectSession(state(), session, false)).rejects.toThrow('lost');
      expect(fence).toEqual([handles[0]]);
      expect(saved().every((plan) => plan.status === 'ready')).toBe(true);
    });
    it('saves a hash returned after the lapse under a fresh lock, and a resume verifies it without resending', async () => {
      const session = { account: ALICE, plans: plans() };
      mocks.client.mockImplementation(clientFor(session));
      mocks.execute.mockImplementationOnce(async (opts) => {
        await opts.onSending();
        lapse();
        await confirmSend(opts, HASH1);
      });
      await expect(__test.runCreateDirectSession(state(), session, false)).rejects.toThrow('lost');
      expect(saved()[0]).toMatchObject({ status: 'submitted', hash: HASH1 });
      mocks.execute.mockImplementationOnce((opts) => confirmSend(opts, HASH2));
      await __test.runCreateDirectSession(state(), session, true);
      expect(mocks.execute).toHaveBeenCalledTimes(2);
      expect(mocks.execute.mock.calls[1][0].chainId).toBe(84532);
      expect(localStorage.getItem(KEY)).toBeNull();
    });
    it('releases a definitely unsent leg under a fresh lock, so a resume sends it again', async () => {
      const session = { account: ALICE, plans: plans() };
      mocks.client.mockImplementation(clientFor(session));
      mocks.execute.mockImplementationOnce(async (opts) => {
        await opts.onSending();
        lapse();
        // executeTransaction swallows its rejection callback's failure.
        await opts.onWriteRejected().catch(() => {});
        opts.onError('Transaction rejected by wallet', { userRejected: true });
      });
      await expect(__test.runCreateDirectSession(state(), session, false)).rejects.toThrow('rejected');
      expect(saved()[0]).toMatchObject({ status: 'ready', hash: null });
      mocks.execute.mockImplementation((opts) => confirmSend(opts, opts.chainId === 11155111 ? HASH1 : HASH2));
      await __test.runCreateDirectSession(state(), session, true);
      expect(localStorage.getItem(KEY)).toBeNull();
    });
  });

  it('persists a broadcast hash and checks it without resending after receipt tracking fails', async () => {
    const draft = state();
    const session = { account: ALICE, plans: plans() };
    mocks.client.mockImplementation(clientFor(session));
    mocks.execute.mockImplementationOnce(async (opts) => { await opts.onSubmitted(HASH1); opts.onStatus('Tracking unavailable', 'pending', { hash: HASH1, trackingError: true }); });
    await expect(__test.runCreateDirectSession(draft, session, false)).rejects.toThrow(/confirmation is unavailable/);
    expect(JSON.parse(localStorage.getItem(KEY)).plans[0].hash).toBe(HASH1);
    mocks.execute.mockImplementationOnce((opts) => confirmSend(opts, HASH2));
    await __test.runCreateDirectSession(draft, session, true);
    expect(mocks.execute.mock.calls.map(([opts]) => opts.chainId)).toEqual([11155111, 84532]);
  });

  it('sends a launch that creates its Safe only after the simulated batch creates it and launches', async () => {
    const safe = { owners: ['0x0000000000000000000000000000000000000002', '0x0000000000000000000000000000000000000003', '0x0000000000000000000000000000000000000004'],
      threshold: 2, saltNonce: '0x' + '00'.repeat(31) + '2a', proxyCreationCode: '0x6001600055', address: '0xF0CBF9d51dEe3F870E12f3b4dC36cB5f9a3e4132' };
    const draft = Object.assign(state(), { chainIds: [11155111] });
    const batch = Object.assign(withSafeCreation(plans()[0], safe), { status: 'ready', hash: null });
    const session = { account: ALICE, plans: [batch] };
    const input = encodeFunctionData({ abi: batch.abi, functionName: 'aggregate3Value', args: batch.args });
    const simulated = (created, launched) => ({ data: encodeFunctionResult({ abi: batch.abi, functionName: 'aggregate3Value',
      result: [{ success: created, returnData: created ? pad(safe.address) : '0x' }, { success: launched, returnData: '0x' }] }) });
    const call = vi.fn();
    mocks.client.mockImplementation(clientFor(session, { call, getCode: vi.fn(async () => '0x'),
      getTransaction: vi.fn(async () => ({ from: ALICE, to: batch.address, chainId: 11155111, input, value: batch.value })) }));

    // The Safe would not be created and is not there: nothing is sent.
    call.mockResolvedValueOnce(simulated(false, true));
    await expect(__test.runCreateDirectSession(draft, session, false)).rejects.toThrow(/does not match/);
    expect(mocks.execute).not.toHaveBeenCalled();

    call.mockResolvedValueOnce(simulated(true, true));
    mocks.execute.mockImplementationOnce((opts) => confirmSend(opts, HASH1));
    await __test.runCreateDirectSession(draft, __test.loadCreateDirectSession(true) || session, true);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ address: batch.address, functionName: 'aggregate3Value', value: 7n });
    // The fee is lent to the simulated call, and the resumed review names the Safe.
    expect(call.mock.calls[0][0]).toMatchObject({ account: ALICE, to: batch.address, value: 7n, stateOverride: [{ address: ALICE }] });
    expect(mocks.review.mock.calls.at(-1)[0].transactions[0]).toMatchObject({ creates: 'Safe ' + safe.address + ', 2 of 3 approvals', signers: safe.owners });
  });

  it('confirms the new Safe of a launch that mined while the window was closed', async () => {
    // The SDK's address vector: the plan's address must be its policy's.
    const safe = { owners: ['0x0000000000000000000000000000000000000002', '0x0000000000000000000000000000000000000003', '0x0000000000000000000000000000000000000004'],
      threshold: 2, saltNonce: '0x' + '00'.repeat(31) + '2a', proxyCreationCode: '0x6001600055', address: '0xF0CBF9d51dEe3F870E12f3b4dC36cB5f9a3e4132' };
    const draft = state();
    const session = { account: ALICE, plans: plans().map((plan, index) => Object.assign(plan, { safe, hash: index ? HASH2 : HASH1, status: 'submitted' })) };
    await __test.saveCreateDirectSession(draft, session);
    // Nothing runs at the Safe's address on either chain.
    const getCode = vi.fn(async () => '0x');
    mocks.client.mockImplementation(clientFor(session, { getCode }));
    await __test.runCreateDirectSession(draft, session, true);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(getCode).toHaveBeenCalledWith(expect.objectContaining({ address: safe.address }));
    const warnings = draft._push.mock.calls.filter(([text, kind]) => kind === 'err' && /multisig .* could not be confirmed/.test(text));
    expect(warnings).toHaveLength(2);
  });

  it.each(['wrong sender', 'wrong calldata', 'RPC unavailable'])('blocks further sends when a saved transaction has %s', async (failure) => {
    const draft = state();
    const session = { account: ALICE, plans: plans() };
    session.plans[0].hash = HASH1;
    session.plans[0].status = 'confirmed';
    const factory = clientFor(session);
    mocks.client.mockImplementation((chainId) => {
      const pub = factory(chainId);
      if (failure === 'RPC unavailable') pub.getTransactionReceipt.mockRejectedValue(new Error('RPC unavailable'));
      else pub.getTransaction.mockResolvedValue({
        from: failure === 'wrong sender' ? TARGET : ALICE, to: TARGET, value: 7n,
        input: failure === 'wrong calldata' ? '0x1234' : encodeFunctionData({ abi, functionName: 'launchProjectFor', args: session.plans[0].args }),
      });
      return pub;
    });
    await expect(__test.runCreateDirectSession(draft, session, true)).rejects.toThrow();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.review).not.toHaveBeenCalled();
  });

  it('does not repeat a wallet request whose hash was never captured', async () => {
    const session = { account: ALICE, plans: plans() };
    session.plans[0].status = 'awaiting-wallet';
    await expect(__test.runCreateDirectSession(state(), session, true)).rejects.toThrow(/interrupted before its transaction hash/);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('offers the held-no-hash exit for an interrupted wallet request, releasing only the state shown', async () => {
    const draft = state(); const session = { account: ALICE, plans: plans() };
    session.plans[0].status = 'awaiting-wallet';
    await __test.saveCreateDirectSession(draft, session);
    const render = vi.fn();
    const view = __test.renderDeploy(draft, render);
    const release = [...view.querySelectorAll('button')].find((button) => button.textContent === 'It was not sent, release it');
    expect(release).toBeTruthy();
    expect(view.textContent).toContain('Check your wallet');

    release.click();
    await vi.waitFor(() => expect(render).toHaveBeenCalled());
    const saved = __test.loadCreateDirectSession(true);
    expect(saved.plans.map((plan) => plan.status)).toEqual(['ready', 'ready']);
    expect(__test.renderDeploy(draft, () => {}).textContent).toContain('Discard unsubmitted launch');
  });

  it('keeps a leg held when the saved launch changed after the exit was shown', async () => {
    const draft = state(); const session = { account: ALICE, plans: plans() };
    session.plans[0].status = 'awaiting-wallet';
    await __test.saveCreateDirectSession(draft, session);
    const view = __test.renderDeploy(draft, vi.fn());
    const newer = JSON.parse(localStorage.getItem(KEY));
    newer.plans[0].hash = HASH1; newer.plans[0].status = 'submitted'; newer.revision += 1;
    localStorage.setItem(KEY, JSON.stringify(newer));
    const render = vi.fn();
    [...view.querySelectorAll('button')].find((button) => button.textContent === 'It was not sent, release it').click();
    await vi.waitFor(() => expect(draft.statusLines.some((line) => /changed/.test(line.text))).toBe(true));
    expect(JSON.parse(localStorage.getItem(KEY)).plans[0]).toMatchObject({ status: 'submitted', hash: HASH1 });
  });

  it('does not infer user cancellation from ambiguous rejection wording', async () => {
    const session = { account: ALICE, plans: plans() };
    mocks.execute.mockImplementationOnce(async (opts) => { await opts.onSending(); opts.onError('RPC rejected the broadcast response'); });
    await expect(__test.runCreateDirectSession(state(), session, false)).rejects.toThrow(/rejected/);
    expect(session.plans[0].status).toBe('awaiting-wallet');
    await expect(__test.runCreateDirectSession(state(), session, true)).rejects.toThrow(/interrupted/);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });

  it('cannot send when another window owns the launch lock', async () => {
    navigator.locks.request.mockImplementationOnce(async (_, options, callback) => callback(null));
    await expect(__test.runCreateDirectSession(state(), { account: ALICE, plans: plans() }, false)).rejects.toThrow(/another window/);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('cannot revive a session another window already cleared', async () => {
    const draft = state();
    const session = { account: ALICE, plans: plans() };
    await __test.saveCreateDirectSession(draft, session);
    localStorage.removeItem(KEY);
    await expect(__test.runCreateDirectSession(draft, session, true)).rejects.toThrow(/cleared in another window/);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('reloads a newer journal from another window before considering any remaining send', async () => {
    const draft = state();
    const session = { account: ALICE, plans: plans() };
    await __test.saveCreateDirectSession(draft, session);
    const newer = JSON.parse(localStorage.getItem(KEY));
    newer.revision += 1;
    newer.plans[0].hash = HASH1;
    newer.plans[0].status = 'submitted';
    localStorage.setItem(KEY, JSON.stringify(newer));
    mocks.client.mockImplementation(clientFor(session));
    mocks.execute.mockImplementationOnce((opts) => confirmSend(opts, HASH2));
    await __test.runCreateDirectSession(draft, session, true);
    expect(mocks.execute.mock.calls.map(([opts]) => opts.chainId)).toEqual([84532]);
  });

  it('returns an expired final-boundary request to a discardable no-send state', async () => {
    const draft = state(); const session = { account: ALICE, plans: plans().slice(0, 1) };
    session.plans[0].scheduleValidUntil = Math.floor(Date.now() / 1000) + 60;
    mocks.execute.mockImplementationOnce(async (opts) => {
      await opts.onSending();
      session.plans[0].scheduleValidUntil = Math.floor(Date.now() / 1000) - 1;
      try { opts.assertWriteState(); }
      catch (error) { await opts.onBeforeWriteAborted(); opts.onError(error.message); }
    });
    await expect(__test.runCreateDirectSession(draft, session, false)).rejects.toThrow(/schedule expired/);
    expect(session.plans[0]).toMatchObject({ status: 'ready', hash: null });
    expect(__test.renderDeploy(draft, () => {}).textContent).toContain('Discard unsubmitted launch');
  });

  it('keeps expired staged direct calls saved but refuses another wallet invocation', async () => {
    const draft = state();
    const session = { account: ALICE, plans: plans().map(plan => ({ ...plan, scheduleValidUntil: Math.floor(Date.now() / 1000) - 1 })) };
    mocks.client.mockImplementation(clientFor(session));
    await expect(__test.runCreateDirectSession(draft, session, true)).rejects.toThrow(/schedule expired/);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(__test.loadCreateDirectSession().plans[0].args).toEqual([1999999999n]);
  });

  it('keeps a single staged launch receipt across retries instead of preparing a second project', async () => {
    const draft = state(); draft.chainIds = [11155111];
    const session = { account: ALICE, plans: [{ ...plans()[0], hash: HASH1, status: 'submitted', rulesetCount: 2 }] };
    await __test.saveCreateDirectSession(draft, session);
    const saved = localStorage.getItem(KEY);
    __test.clearCreateDirectSession(draft); localStorage.setItem(KEY, saved);
    mocks.client.mockImplementation(clientFor(session));
    await expect(__test.runDeploy(draft, ALICE)).rejects.toThrow(/complete ruleset sequence/);
    await expect(__test.runDeploy(draft, ALICE)).rejects.toThrow(/complete ruleset sequence/);
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.forward).not.toHaveBeenCalled(); expect(mocks.postBundle).not.toHaveBeenCalled();
    expect(__test.loadCreateDirectSession().plans[0].hash).toBe(HASH1);
  });

  it('requires a durable journal before making a wallet request', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage denied'); });
    try {
      await expect(__test.runCreateDirectSession(state(), { account: ALICE, plans: plans() }, false)).rejects.toThrow(/could not be saved/);
      expect(mocks.execute).not.toHaveBeenCalled();
    } finally { setItem.mockRestore(); }
  });

  it('retains a broadcast hash in memory and rejects cleanly when saving it fails', async () => {
    const draft = state();
    let setItem;
    mocks.execute.mockImplementationOnce((opts) => {
      setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage denied'); });
      confirmSend(opts, HASH1);
    });
    try {
      await expect(__test.runCreateDirectSession(draft, { account: ALICE, plans: plans() }, false)).rejects.toThrow(/could not be saved/);
      expect(draft._directPending.plans[0].hash).toBe(HASH1);
      expect(mocks.execute).toHaveBeenCalledTimes(1);
    } finally { if (setItem) setItem.mockRestore(); }
  });

  it('checks completed calls but requires the original wallet before signing the remainder', async () => {
    const session = { account: ALICE, plans: plans() };
    session.plans[0].hash = HASH1;
    mocks.account = TARGET;
    mocks.client.mockImplementation(clientFor(session));
    await expect(__test.runCreateDirectSession(state(), session, true)).rejects.toThrow(/Connect 0x1111/);
    expect(session.plans[0].status).toBe('confirmed');
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('simulates all remaining calls before sending any and stops on an invalid destination', async () => {
    const session = { account: ALICE, plans: plans() };
    mocks.simulate.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Invalid creation fee'));
    await expect(__test.runCreateDirectSession(state(), session, false)).rejects.toThrow(/Invalid creation fee/);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('retries a transaction only after verifying that its exact saved call reverted', async () => {
    const draft = state();
    const session = { account: ALICE, plans: plans() };
    session.plans[0].hash = HASH1;
    mocks.client.mockImplementation(clientFor(session, {
      getTransactionReceipt: vi.fn(async ({ hash }) => ({ transactionHash: hash, status: hash === HASH1 ? 'reverted' : 'success', logs: [] })),
    }));
    mocks.execute.mockImplementation((opts) => confirmSend(opts, HASH2));
    await __test.runCreateDirectSession(draft, session, true);
    expect(session.plans[0].failedHashes).toEqual([HASH1]);
    expect(mocks.review.mock.calls[0][0].transactions).toHaveLength(2);
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });
});

describe('new creation network routing', () => {
  it('binds every staged launch signature to its frozen execution window', async () => {
    const draft = state(); draft.chainIds = [1, 10]; draft.projectType = 'custom'; draft.afterMode = 'terminal';
    draft.details.name = 'Staged launch'; draft.details.owner = ALICE;
    Object.assign(draft.stages[0], { durationSeconds: 86400, deadline: '1day' });
    mocks.client.mockImplementation(() => ({ readContract: vi.fn(async () => 7n), estimateContractGas: vi.fn(async () => 2500000n) }));
    mocks.postBundle.mockRejectedValue(new Error('captured staged quote'));
    await expect(__test.runDeploy(draft, ALICE)).rejects.toThrow(/captured staged quote/);
    const review = mocks.review.mock.calls[0][0];
    const firstStart = Number(review.transactions[0].args[3][0].mustStartAtOrAfter);
    expect(mocks.forward.mock.calls.map(args => args[6])).toEqual([firstStart - 1, firstStart - 1]);
    expect(review.summary.rows.find(row => row[0] === 'Execute before')[1]).toContain('Pending wallet or Safe');
    expect(mocks.pay).not.toHaveBeenCalled();
  });

  it('refuses funding an expired restored schedule without generating replacement requests', async () => {
    const draft = state();
    const quote = { bundle_uuid: '11111111-1111-4111-8111-111111111111', payment_info: [] };
    draft._relayrPending = saveRelayrPendingSession('create-project', {
      bundleUuid: quote.bundle_uuid, paymentState: 'quoted', account: ALICE, chains: [{ id: 1 }, { id: 10 }],
      scheduleValidUntil: Math.floor(Date.now() / 1000) - 1,
      rulesetCountByChain: { 1: 2, 10: 2 },
    });
    mocks.resumeQuote.mockReturnValue(quote);
    await expect(__test.runDeploy(draft, ALICE)).rejects.toThrow(/schedule expired/);
    expect(mocks.forward).not.toHaveBeenCalled(); expect(mocks.postBundle).not.toHaveBeenCalled(); expect(mocks.pay).not.toHaveBeenCalled();
    expect(loadRelayrPendingSession('create-project').rulesetCountByChain).toEqual({ 1: 2, 10: 2 });
  });

  it.each([
    ['mainnet', [1, 10, 8453, 42161]],
    ['testnet', [11155111, 11155420, 84532, 421614]],
  ])('bundles all four %s launches through Relayr with one shared start and explicit funding choice', async (network, chainIds) => {
    const draft = state();
    draft.projectType = 'custom'; draft.chainIds = chainIds; draft.network = network;
    draft.details.name = 'Multichain launch'; draft.details.owner = ALICE;
    mocks.client.mockImplementation(() => ({ readContract: vi.fn(async () => 7n), estimateContractGas: vi.fn(async () => 2500000n) }));
    const quote = { bundle_uuid: 'test-' + network, payment_info: [{ chain: chainIds[0], amount: '1' }] };
    mocks.postBundle.mockResolvedValue(quote);

    const deploying = __test.runDeploy(draft, ALICE);
    await vi.waitFor(() => expect(draft.quoteChoice).toBeTruthy());

    expect(mocks.forward.mock.calls.map(args => args[0])).toEqual(chainIds);
    expect(mocks.postBundle).toHaveBeenCalledTimes(1);
    expect(mocks.postBundle.mock.calls[0][1]).toMatchObject({ scope: 'create-project', account: ALICE,
      chains: chainIds.map(id => ({ id, name: expect.any(String) })) });
    const [review, options] = mocks.review.mock.calls[0];
    expect(options.title).toBe('Review the raw data sent to Relayr');
    expect(options.steps).toHaveLength(5);
    expect(options.steps[4]).toBe('Pay the network fee once');
    expect(new Set(review.transactions.map(call => String(call.args[3][0].mustStartAtOrAfter))).size).toBe(1);
    review.transactions.forEach((call, index) => {
      expect(mocks.forward.mock.calls[index]).toEqual([call.chainId, ALICE, call.address, call.calldata, 5000000n, 7n, null]);
    });
    expect(draft.quoteChoice.options[0]).toMatchObject({ opt: quote.payment_info[0] });
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.simulate).not.toHaveBeenCalled();
    draft.quoteChoice.resolve(null);
    await expect(deploying).resolves.toBe(false);
  });

  it('shows only signatures the wallet actually returned while the next signature or quote is pending', async () => {
    const draft = state();
    draft.projectType = 'custom'; draft.chainIds = [1, 10]; draft.details.name = 'Signed launch'; draft.details.owner = ALICE;
    const first = Promise.withResolvers(), second = Promise.withResolvers(), quoted = Promise.withResolvers();
    mocks.client.mockImplementation(() => ({ readContract: vi.fn(async () => 7n), estimateContractGas: vi.fn(async () => 2500000n) }));
    const sign = mocks.forward.getMockImplementation();
    for (const held of [first, second]) mocks.forward.mockImplementationOnce(async (...args) => { await held.promise; return sign(...args); });
    mocks.postBundle.mockImplementationOnce(() => quoted.promise);
    const view = () => __test.renderDeploy(draft, vi.fn());
    const statuses = () => [...view().querySelectorAll('.create-deploy-state')].map(node => node.textContent);
    const run = __test.runDeploy(draft, ALICE);

    await vi.waitFor(() => expect(mocks.forward).toHaveBeenCalledTimes(1));
    expect(statuses()).toEqual(['Waiting for wallet', 'Waiting']);
    first.resolve();
    await vi.waitFor(() => expect(mocks.forward).toHaveBeenCalledTimes(2));
    expect(statuses()).toEqual(['Request signed', 'Waiting for wallet']);
    expect(mocks.postBundle).not.toHaveBeenCalled();
    second.resolve();
    await vi.waitFor(() => expect(mocks.postBundle).toHaveBeenCalledTimes(1));
    expect(statuses()).toEqual(['Request signed', 'Request signed']);
    expect(draft._push).toHaveBeenCalledWith('2 of 2 requests signed.');
    quoted.resolve({ bundle_uuid: 'explicit-fee', payment_info: [{ chain: 1, amount: '5' }] });
    await vi.waitFor(() => expect(draft.quoteChoice).toBeTruthy());
    expect(view().querySelector('[aria-label="Payment chain"]').value).toBe('');
    expect(mocks.pay).not.toHaveBeenCalled();
    draft.quoteChoice.resolve(null);
    await expect(run).resolves.toBe(false);
  });

  it('keeps single-chain testnet creation as one direct wallet launch', async () => {
    const draft = state();
    draft.projectType = 'custom'; draft.chainIds = [84532]; draft.details.name = 'One testnet'; draft.details.owner = ALICE;
    mocks.client.mockImplementation(() => ({ readContract: vi.fn(async () => 7n),
      getTransactionReceipt: vi.fn(async () => ({ transactionHash: HASH1, status: 'success', logs: [] })),
      getTransaction: vi.fn(async () => {
        const opts = mocks.execute.mock.calls[0][0];
        return { from: ALICE, to: opts.address, chainId: 84532, input: encodeFunctionData({ abi: opts.abi, functionName: opts.functionName, args: opts.args }), value: opts.value };
      }) }));
    mocks.execute.mockImplementationOnce(opts => confirmSend(opts, HASH1));
    await __test.runDeploy(draft, ALICE);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.execute.mock.calls[0][0].chainId).toBe(84532);
    expect(mocks.forward).not.toHaveBeenCalled(); expect(mocks.postBundle).not.toHaveBeenCalled();
  });

  it('does not sign or publish a testnet bundle when its exact launch review is cancelled', async () => {
    const draft = state();
    draft.projectType = 'custom'; draft.details.name = 'Cancelled'; draft.details.owner = ALICE;
    mocks.client.mockImplementation(() => ({ readContract: vi.fn(async () => 7n) }));
    mocks.review.mockResolvedValueOnce(false);
    await expect(__test.runDeploy(draft, ALICE)).resolves.toBe(false);
    expect(mocks.forward).not.toHaveBeenCalled(); expect(mocks.postBundle).not.toHaveBeenCalled(); expect(mocks.execute).not.toHaveBeenCalled();
  });
  it('refuses a launch through Relayr, before its review, from a wallet that cannot pay on any chain', async () => {
    const draft = state();
    draft.projectType = 'custom'; draft.details.name = 'No ETH'; draft.details.owner = ALICE;
    mocks.client.mockImplementation(() => ({ readContract: vi.fn(async () => 7n), getBalance: vi.fn(async () => 0n) }));
    await expect(__test.runDeploy(draft, ALICE)).rejects.toThrow(/^No ETH to pay with\. Add ETH on /);
    expect(mocks.review).not.toHaveBeenCalled(); expect(mocks.forward).not.toHaveBeenCalled(); expect(mocks.postBundle).not.toHaveBeenCalled();
  });
});

describe('creation funding selection', () => {
  it('resumes a cancelled funding choice with the same quote and no new signatures or publication', async () => {
    const draft = state();
    const quote = { bundle_uuid: 'saved-quote', payment_info: [{ chain: 1, amount: '1' }] };
    draft._relayrPending = { paymentState: 'quoted', account: ALICE, chains: [{ id: 1 }, { id: 10 }] };
    mocks.resumeQuote.mockReturnValue(quote);
    const first = __test.runDeploy(draft, ALICE);
    const firstOptions = draft.quoteChoice.options;
    draft.quoteChoice.resolve(null);
    await expect(first).resolves.toBe(false);
    const resumed = __test.runDeploy(draft, ALICE);
    expect(draft.quoteChoice.options).toEqual(firstOptions);
    expect(mocks.postBundle).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
    draft.quoteChoice.resolve(null);
    await expect(resumed).resolves.toBe(false);
  });

  it('restores creation funding to the same quote after wallet rejection', async () => {
    const draft = state();
    const quote = { bundle_uuid: 'rejected-create', payment_info: [{ chain: 1, amount: '1' }] };
    draft._relayrPending = saveRelayrPendingSession('create-project', {
      bundleUuid: quote.bundle_uuid, paymentState: 'quoted', account: ALICE, chains: [{ id: 1 }, { id: 10 }],
    });
    mocks.resumeQuote.mockReturnValue(quote);
    const rejected = Object.assign(new Error('Rejected'), { code: 4001 });
    mocks.pay.mockImplementationOnce(async (_payment, _account, _submitted, _uuid, _reverify, onSending, onUnsent) => {
      onSending();
      expect(loadRelayrPendingSession('create-project').paymentState).toBe('sending');
      await onUnsent();
      throw rejected;
    });
    const first = __test.runDeploy(draft, ALICE);
    const outcome = expect(first).rejects.toBe(rejected);
    draft.quoteChoice.resolve(quote.payment_info[0]);
    await outcome;
    expect(draft._relayrPending).toMatchObject({ bundleUuid: quote.bundle_uuid, paymentState: 'quoted', paymentHash: null });
    expect(loadRelayrPendingSession('create-project').paymentState).toBe('quoted');
    const resumed = __test.runDeploy(draft, ALICE);
    expect(draft.quoteChoice.options[0].opt).toBe(quote.payment_info[0]);
    draft.quoteChoice.resolve(null);
    await expect(resumed).resolves.toBe(false);
    expect(mocks.postBundle).not.toHaveBeenCalled(); expect(mocks.forward).not.toHaveBeenCalled();
  });

  it('renders the submitted funding hash while mining and recovers the same bundle after tracking is interrupted', async () => {
    const draft = state();
    const quote = { bundle_uuid: 'held-create', payment_info: [{ chain: 1, amount: '1' }] };
    const session = saveRelayrPendingSession('create-project', {
      bundleUuid: quote.bundle_uuid, paymentState: 'quoted', account: ALICE, chains: [{ id: 1 }, { id: 10 }],
    });
    draft._relayrPending = session;
    const host = document.createElement('div');
    draft.deploying = true;
    draft._render = () => host.replaceChildren(__test.renderDeploy(draft, draft._render));
    draft._push = text => { draft.statusLines.push({ text }); draft._render(); };
    mocks.resumeQuote.mockReturnValue(quote);
    const mined = Promise.withResolvers();
    mocks.pay.mockImplementationOnce(async (_option, _signer, submitted, _uuid, _verify, sending) => {
      await sending();
      submitted(HASH1);
      return mined.promise;
    });
    try {
      const run = __test.runDeploy(draft, ALICE);
      const funding = host.querySelector('[aria-label="Payment chain"]');
      const pay = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Pay & deploy');
      expect(pay.disabled).toBe(true);
      expect(mocks.pay).not.toHaveBeenCalled();
      funding.value = '0';
      funding.dispatchEvent(new Event('change'));
      pay.click(); pay.click();
      await vi.waitFor(() => expect(host.querySelector('.relayr-pending-meta a')?.href).toContain(HASH1));
      expect(host.querySelector('.create-status').textContent).toMatch(/submitted.*waiting for confirmation/i);
      expect(loadRelayrPendingSession('create-project')).toMatchObject({ paymentChainId: 1, paymentHash: HASH1 });
      expect(mocks.pay).toHaveBeenCalledTimes(1);
      expect(mocks.poll).not.toHaveBeenCalled();
      mined.reject(new Error('Tracking interrupted'));
      await expect(run).rejects.toThrow('Tracking interrupted');

      const partial = [null, { tx_uuid: 'second', status: { state: 'Success' } }];
      mocks.poll.mockImplementationOnce(async (_id, update) => {
        update(partial);
        throw Object.assign(new Error('Still awaiting receipts'), { records: partial });
      });
      const resumed = state();
      await expect(__test.runDeploy(resumed, ALICE)).rejects.toThrow(/awaiting receipts/);
      expect(mocks.poll).toHaveBeenCalledWith(quote.bundle_uuid, expect.any(Function), 2500, 60000, 2, expect.any(Array), true);
      expect(mocks.pay).toHaveBeenCalledTimes(1);
      expect(mocks.forward).not.toHaveBeenCalled();
      expect(mocks.postBundle).not.toHaveBeenCalled();
      const recovered = __test.renderDeploy(resumed, vi.fn());
      expect(recovered.querySelector('.relayr-pending-meta a').href).toContain(HASH1);
      expect(recovered.querySelectorAll('.relayr-pending-chain-state')[0].textContent).toMatch(/waiting/i);
      expect(recovered.querySelectorAll('.relayr-pending-chain-state')[1].textContent).toMatch(/verif/i);
      expect(recovered.querySelector('.relayr-pending-chains').textContent).not.toContain('Deployed');
    } finally { clearRelayrPendingSession('create-project', session); }
  });

  it('blocks a restored known quote whose authenticated funding options were lost', async () => {
    const draft = state();
    draft._relayrPending = { paymentState: 'quoted', account: ALICE, chains: [{ id: 1 }, { id: 10 }] };
    await expect(__test.runDeploy(draft, ALICE)).rejects.toThrow(/unavailable after this reload/);
    expect(mocks.postBundle).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('requires an explicit choice even with one quote and preserves the full ETH amount', () => {
    const draft = state();
    const opt = { chain: 1, amount: '1' };
    draft.quoteChoice = { options: [{ opt }], resolve: vi.fn() };
    const view = __test.renderDeploy(draft, vi.fn());
    const select = view.querySelector('[aria-label="Payment chain"]');
    const pay = [...view.querySelectorAll('button')].find((button) => button.textContent === 'Pay & deploy');
    expect(select.value).toBe('');
    expect(pay.disabled).toBe(true);
    expect(select.textContent).toContain('0.000000000000000001 ETH');
    select.value = '0';
    select.dispatchEvent(new Event('change'));
    expect(pay.disabled).toBe(false);
    pay.click();
    expect(draft.quoteChoice.resolve).toHaveBeenCalledWith(opt);
  });
});


describe('expired quoted launch recovery UI', () => {
  it('offers an explicit proof-checked rebuild without signing or sending automatically', async () => {
    const session = { account: ALICE, bundleUuid: 'expired-ui', paymentState: 'quoted', paymentHash: null, chains: [{ id: 1 }], scheduleValidUntil: Math.floor(Date.now() / 1000) - 1 };
    const onClear = vi.fn();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.retireExpired.mockResolvedValueOnce(true);
    try {
      const panel = __test.createRelayrReceiptNode(session, false, vi.fn(), onClear);
      document.body.appendChild(panel);
      const rebuild = [...panel.querySelectorAll('button')].find(button => button.textContent === 'Rebuild expired launch');
      expect(rebuild).toBeTruthy(); rebuild.click();
      await vi.waitFor(() => expect(onClear).toHaveBeenCalledTimes(1));
      expect(mocks.retireExpired).toHaveBeenCalledWith('create-project', session);
      expect(mocks.forward).not.toHaveBeenCalled(); expect(mocks.postBundle).not.toHaveBeenCalled(); expect(mocks.pay).not.toHaveBeenCalled();
    } finally { confirm.mockRestore(); }
  });
  it.each(['sending', 'paid', 'live'])('does not offer retirement of a %s request', kind => {
    const session = { account: ALICE, bundleUuid: 'blocked-ui', paymentState: kind === 'sending' ? 'sending' : 'quoted', paymentHash: kind === 'paid' ? HASH1 : null, chains: [{ id: 1 }], scheduleValidUntil: Math.floor(Date.now() / 1000) + (kind === 'live' ? 100 : -1) };
    const panel = __test.createRelayrReceiptNode(session, false, vi.fn(), vi.fn());
    expect(panel.textContent).not.toContain('Rebuild expired launch');
    expect(mocks.retireExpired).not.toHaveBeenCalled();
  });
  it('keeps the receipt visible when canonical expiry cannot be proved', async () => {
    const session = { account: ALICE, bundleUuid: 'unknown-ui', paymentState: 'quoted', paymentHash: null, chains: [{ id: 1 }], scheduleValidUntil: Math.floor(Date.now() / 1000) - 1 };
    const onClear = vi.fn(), confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.retireExpired.mockRejectedValueOnce(new Error('An original request is still live or its nonce was used'));
    try {
      const panel = __test.createRelayrReceiptNode(session, false, vi.fn(), onClear);
      [...panel.querySelectorAll('button')].find(button => button.textContent === 'Rebuild expired launch').click();
      await vi.waitFor(() => expect(panel.textContent).toContain('still live'));
      expect(onClear).not.toHaveBeenCalled(); expect(mocks.pay).not.toHaveBeenCalled(); expect(mocks.forward).not.toHaveBeenCalled();
    } finally { confirm.mockRestore(); }
  });
});
