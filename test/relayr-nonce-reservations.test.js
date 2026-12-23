import { walletInvocationFor } from './wallet-invocation-fixture.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  account: '0x1111111111111111111111111111111111111111',
  forwarder: '0x2222222222222222222222222222222222222222',
  nonce: 7n, timestamp: 2000000000n, client: null, wallet: null, inLock: false,
}));
vi.mock('../src/component-base.js', () => ({
  getAccount: () => state.account, invokeWallet: (...args) => walletInvocationFor(state)(...args), isSafeConnected: () => false, getWalletClient: () => state.wallet,
  createPublicClientForChain: chainId => ({ ...state.client, readContract: request => state.client.readContract(request, chainId) }),
  getAddress: () => state.forwarder, switchChain: vi.fn(async chainId => { state.wallet.getChainId.mockResolvedValue(chainId); }), getViewAs: () => null,
  VIEW_AS_TX_ERROR: 'View as is read-only.', waitForTrackedTransactionReceipt: vi.fn(), confirmTransactionModal: vi.fn(),
}));
import { buildForwardedTx, relayrPostBundle, relayrResumeQuotedBundle, verifyRelayrQuotedRequests,
  clearRelayrPendingSession, loadRelayrPendingSession, saveRelayrPendingSession, retireExpiredUnpaidRelayrSession, relayrUnpaidUntil, RELAYR_PAYMENT_ADDRESS, RELAYR_PAYMENT_SELECTOR,
  RELAYR_NATIVE_TOKEN } from '../src/relayr.js';

const ACCOUNT = '0x1111111111111111111111111111111111111111';
const TARGET = '0x3333333333333333333333333333333333333333';
const NONCE_KEY = 'jb-relayr-forwarder-nonces-v1';
const NOW = 2000000000;
const reservations = () => JSON.parse(localStorage.getItem(NONCE_KEY) || '[]');
const journal = scope => ({ scope, account: state.account });
const entry = (chainId = 8453, data = '0x12345678') => buildForwardedTx(chainId, state.account, TARGET, data, 500000n);
let fetchQuote, locks;

function quote(count = 1) {
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  return { bundle_uuid: id, tx_uuids: Array.from({ length: count }, (_, i) => `11234567-89ab-cdef-0123-${String(i + 1).padStart(12, '0')}`),
    payment_info: [{ chain: 8453, target: RELAYR_PAYMENT_ADDRESS, token: RELAYR_NATIVE_TOKEN, amount: '123',
      payment_deadline: String(deadline), calldata: RELAYR_PAYMENT_SELECTOR + id.replace(/-/g, '').padEnd(64, '0')
        + BigInt(deadline).toString(16).padStart(64, '0') }] };
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  state.account = ACCOUNT; state.forwarder = '0x2222222222222222222222222222222222222222';
  state.nonce = 7n; state.timestamp = BigInt(NOW); state.inLock = false; state.lock = null;
  state.wallet = { getChainId: vi.fn(async () => 8453), signTypedData: vi.fn(async ({ message }) =>
    '0x' + BigInt(message.nonce).toString(16).padStart(128, '0') + '1b') };
  state.client = {
    getBlock: vi.fn(async () => ({ number: 99n, timestamp: state.timestamp })),
    readContract: vi.fn(async (request, chainId) => {
      if (request.functionName === 'isTrustedForwarder') return true;
      if (request.functionName === 'nonces') return state.nonce;
      if (request.functionName === 'eip712Domain') return ['0x0f', 'ERC2771Forwarder', '1', BigInt(chainId), state.forwarder, '0x' + '00'.repeat(32), []];
      throw new Error('Unexpected read');
    }),
    estimateGas: vi.fn(async () => 200000n), request: vi.fn(async () => '0x'),
  };
  // One queue per lock name, as Web Locks behave: a different name taken inside a held lock does not wait on it.
  const queues = new Map();
  locks = vi.fn((name, options, callback) => {
    const publication = name === 'jb-relayr-forwarder-publication-v1';
    const next = (queues.get(name) || Promise.resolve()).then(async () => {
      if (publication) state.inLock = true;
      try { return await callback(state.lock || { name }); } finally { if (publication) state.inLock = false; }
    });
    queues.set(name, next.catch(() => {}));
    return next;
  });
  vi.stubGlobal('navigator', { locks: { request: locks } });
  fetchQuote = vi.fn(async (_, options) => ({ ok: true, json: async () => quote(JSON.parse(options.body).transactions.length) }));
  vi.stubGlobal('fetch', fetchQuote);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('forwarded nonce publication reservations', () => {
  it('binds creation-style buildForwardedTx entries before POST without sending metadata or persisting signatures', async () => {
    const tx = await entry();
    fetchQuote.mockImplementation(async (_, options) => {
      expect(state.inLock).toBe(true);
      expect(reservations()).toEqual([expect.objectContaining({ signer: ACCOUNT, forwarder: state.forwarder,
        chain: 8453, nonce: '7', deadline: String(NOW + 47 * 3600), scope: 'create' })]);
      expect(localStorage.getItem(NONCE_KEY)).not.toContain(tx.data);
      expect(loadRelayrPendingSession('create').paymentState).toBe('publication');
      expect(JSON.parse(options.body).transactions[0]).toEqual({ ...tx, virtual_nonce: 0 });
      return { ok: true, json: async () => quote() };
    });
    const result = await relayrPostBundle([tx], journal('create'));
    expect(locks).toHaveBeenCalledWith('jb-relayr-forwarder-publication-v1', {}, expect.any(Function));
    expect(relayrResumeQuotedBundle('create')).toBe(result);
    await expect(verifyRelayrQuotedRequests(result.bundle_uuid, ACCOUNT)).resolves.toBeUndefined();
  });

  it.each(['0x12345678', '0xdeadbeef'])('blocks another action scope using the reserved nonce with calldata %s', async data => {
    await relayrPostBundle([await entry()], journal('claims'));
    await expect(relayrPostBundle([await entry(8453, data)], journal('set-metadata')))
      .rejects.toMatchObject({ code: 'RELAYR_NONCE_RESERVED', scope: 'claims' });
    expect(fetchQuote).toHaveBeenCalledTimes(1);
    expect(loadRelayrPendingSession('set-metadata')).toBeNull();
  });

  it('serializes two concurrently reviewed scopes through one shared publication lock', async () => {
    const a = await entry(), b = await entry(8453, '0xdeadbeef');
    const results = await Promise.allSettled([
      relayrPostBundle([a], journal('first')), relayrPostBundle([b], journal('second')),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(results[1]).toMatchObject({ status: 'rejected', reason: { code: 'RELAYR_NONCE_RESERVED' } });
    expect(fetchQuote).toHaveBeenCalledTimes(1);
  });

  it('retains unknown publication reservations across reload and manual action-receipt clearing', async () => {
    fetchQuote.mockRejectedValueOnce(new Error('Transport lost after POST'));
    await expect(relayrPostBundle([await entry()], journal('unknown'))).rejects.toMatchObject({ code: 'RELAYR_PUBLICATION_PENDING' });
    clearRelayrPendingSession('unknown', loadRelayrPendingSession('unknown'));
    vi.resetModules();
    const reloaded = await import('../src/relayr.js');
    const next = await reloaded.buildForwardedTx(8453, ACCOUNT, TARGET, '0xdeadbeef', 500000n);
    await expect(reloaded.relayrPostBundle([next], journal('other'))).rejects.toMatchObject({ code: 'RELAYR_NONCE_RESERVED' });
    expect(fetchQuote).toHaveBeenCalledTimes(1);
  });

  it.each(['signer', 'chain', 'forwarder'])('keeps independent %s nonce domains separate', async field => {
    await relayrPostBundle([await entry()], journal('first'));
    if (field === 'signer') state.account = '0x4444444444444444444444444444444444444444';
    if (field === 'forwarder') state.forwarder = '0x5555555555555555555555555555555555555555';
    await expect(relayrPostBundle([await entry(field === 'chain' ? 10 : 8453)], journal('independent'))).resolves.toHaveProperty('bundle_uuid');
    expect(reservations()).toHaveLength(2);
  });

  it('allows a fresh signed nonce after chain-proven consumption and removes the old reservation', async () => {
    await relayrPostBundle([await entry()], journal('first'));
    state.nonce = 8n;
    await relayrPostBundle([await entry()], journal('next-round'));
    expect(reservations()).toHaveLength(1);
    expect(reservations()[0]).toMatchObject({ nonce: '8', scope: 'next-round' });
  });

  it('requires the chain timestamp past the old deadline; wall-clock expiry and equality do not release it', async () => {
    await relayrPostBundle([await entry()], journal('first'));
    Date.now.mockReturnValue((NOW + 48 * 3600) * 1000);
    const next = await entry();
    await expect(relayrPostBundle([next], journal('later'))).rejects.toMatchObject({ code: 'RELAYR_NONCE_RESERVED' });
    state.timestamp = BigInt(NOW + 47 * 3600);
    await expect(relayrPostBundle([next], journal('later'))).rejects.toMatchObject({ code: 'RELAYR_NONCE_RESERVED' });
    state.timestamp++;
    await expect(relayrPostBundle([next], journal('later'))).resolves.toHaveProperty('bundle_uuid');
    expect(reservations()[0].scope).toBe('later');
  });

  it('rejects stale signed requests without substituting the new chain nonce', async () => {
    const old = await entry(); state.nonce++;
    await expect(relayrPostBundle([old], journal('stale'))).rejects.toThrow(/signed forwarder request is stale/);
    expect(fetchQuote).not.toHaveBeenCalled();
  });

  it('rejects duplicate nonce entries within one bundle before publication', async () => {
    await expect(relayrPostBundle([await entry(), await entry(8453, '0xdeadbeef')], journal('duplicate')))
      .rejects.toThrow(/repeats a signed forwarder nonce/);
    expect(fetchQuote).not.toHaveBeenCalled();
    expect(reservations()).toEqual([]);
  });

  it('does not accept a raw forwarded entry or caller-invented nonce proof', async () => {
    await expect(relayrPostBundle([{ chain: 8453, target: state.forwarder, data: '0x12345678', value: '0',
      forwardRequest: { nonce: '7', signer: ACCOUNT } }], journal('forged'))).rejects.toThrow(/missing its original signed nonce proof/);
    expect(fetchQuote).not.toHaveBeenCalled();
  });

  it('blocks forwarded publication without a durable scope', async () => {
    await expect(relayrPostBundle([await entry()])).rejects.toThrow(/durable action scope/);
    expect(fetchQuote).not.toHaveBeenCalled();
  });

  it('publishes forwarded requests on the lock fallback without Web Locks', async () => {
    const tx = await entry();
    vi.stubGlobal('navigator', {});
    await expect(relayrPostBundle([tx], journal('no-lock'))).resolves.toHaveProperty('bundle_uuid');
    expect(reservations()).toHaveLength(1);
  });

  it('never reserves a nonce or publishes once the publication lock lapsed', async () => {
    const tx = await entry();
    state.lock = { name: 'jb-relayr-forwarder-publication-v1', assertHeld: async () => { throw Object.assign(new Error('lost'), { code: 'LOCK_LOST' }); } };
    await expect(relayrPostBundle([tx], journal('lapsed'))).rejects.toMatchObject({ code: 'LOCK_LOST' });
    expect(reservations()).toEqual([]);
    expect(loadRelayrPendingSession('lapsed')).toBeNull();
    expect(fetchQuote).not.toHaveBeenCalled();
  });

  describe('when the caller\'s plan lock lapsed, with the publication lock still held', () => {
    // `holds` is how many fence checks the plan lock passes before it reads as lost.
    const planLock = holds => ({ assertHeld: async () => { if (holds-- <= 0) throw Object.assign(new Error('lost'), { name: 'LockLostError', code: 'LOCK_LOST' }); } });
    it.each([
      ['at the final signature (before the reservation write)', 0],
      ['after the reservation write, before the POST', 1],
    ])('lapsed %s: never publishes, leaves no reservation, and a retry publishes', async (_when, holds) => {
      const tx = await entry();
      await expect(relayrPostBundle([tx], { ...journal('plan-lapsed'), locks: [planLock(holds)] })).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(loadRelayrPendingSession('plan-lapsed')).toBeNull();
      expect(fetchQuote).not.toHaveBeenCalled();
      expect(reservations()).toEqual([]);
      await expect(relayrPostBundle([tx], journal('plan-lapsed'))).resolves.toHaveProperty('bundle_uuid');
      expect(reservations()).toHaveLength(1);
    });
  });

  describe('when the publication lock lapses during the quote POST', () => {
    // Each request gets its own lock; the POST loses the current one, as while the app was in the background.
    let handles;
    beforeEach(() => {
      handles = [];
      vi.stubGlobal('navigator', { locks: { request: async (name, _options, callback) => {
        const handle = { name, lost: false };
        handle.held = async () => !handle.lost;
        handle.assertHeld = async () => { if (handle.lost) throw Object.assign(new Error('lost'), { code: 'LOCK_LOST' }); };
        handles.push(handle);
        return callback(handle);
      } } });
      const answer = fetchQuote.getMockImplementation();
      fetchQuote.mockImplementation(async (...args) => { handles.at(-1).lost = true; return answer(...args); });
    });
    it('adopts the returned quote under a fresh lock, so it can be resumed', async () => {
      await expect(relayrPostBundle([await entry()], journal('lapsed-quote'))).rejects.toMatchObject({ code: 'RELAYR_PUBLICATION_PENDING', cause: { code: 'LOCK_LOST' } });
      expect(handles).toHaveLength(2);
      const saved = loadRelayrPendingSession('lapsed-quote');
      expect(saved.paymentState).toBe('quoted'); expect(saved.bundleUuid).not.toMatch(/^publication-pending:/);
      const quote = relayrResumeQuotedBundle('lapsed-quote');
      expect(quote.bundle_uuid).toBe(saved.bundleUuid);
      await expect(verifyRelayrQuotedRequests(quote.bundle_uuid, ACCOUNT)).resolves.toBeUndefined();
    });
    it('never adopts a quote over a different publication saved since', async () => {
      const answer = fetchQuote.getMockImplementation();
      fetchQuote.mockImplementation(async (...args) => {
        const current = loadRelayrPendingSession('lapsed-other');
        // Another window replaced this window's publication marker.
        saveRelayrPendingSession('lapsed-other', { ...current, publicationRequestHashes: ['0x' + '11'.repeat(32)] });
        return answer(...args);
      });
      await expect(relayrPostBundle([await entry()], journal('lapsed-other'))).rejects.toMatchObject({ code: 'RELAYR_PUBLICATION_PENDING' });
      expect(loadRelayrPendingSession('lapsed-other').paymentState).toBe('publication');
      expect(relayrResumeQuotedBundle('lapsed-other')).toBeNull();
    });
  });

  it.each(['getItem', 'setItem'])('does not publish when reservation storage %s fails', async method => {
    const tx = await entry();
    const original = Storage.prototype[method];
    vi.spyOn(Storage.prototype, method).mockImplementation(function (key, ...args) {
      if (key === NONCE_KEY) throw new Error('Denied');
      return original.call(this, key, ...args);
    });
    await expect(relayrPostBundle([tx], journal('denied'))).rejects.toThrow(/browser storage/);
    expect(fetchQuote).not.toHaveBeenCalled();
  });

  it('fails closed on corrupt reservations or unavailable chain state', async () => {
    const tx = await entry();
    localStorage.setItem(NONCE_KEY, '{broken');
    await expect(relayrPostBundle([tx], journal('corrupt'))).rejects.toThrow(/cannot be read/);
    localStorage.removeItem(NONCE_KEY);
    state.client.getBlock.mockRejectedValue(new Error('RPC unavailable'));
    await expect(relayrPostBundle([tx], journal('offline'))).rejects.toThrow(/Could not verify/);
    expect(fetchQuote).not.toHaveBeenCalled();
  });

  it('requires the original reservation again before funding a known quote', async () => {
    const result = await relayrPostBundle([await entry()], journal('original'));
    const saved = reservations(); saved[0].scope = 'other'; localStorage.setItem(NONCE_KEY, JSON.stringify(saved));
    await expect(verifyRelayrQuotedRequests(result.bundle_uuid, ACCOUNT)).rejects.toThrow(/reservation no longer matches/);
    expect(state.client.request).not.toHaveBeenCalled();
  });

  it('exempts raw payer and Safe target calls from forwarder reservations', async () => {
    vi.stubGlobal('navigator', {});
    await expect(relayrPostBundle([{ chain: 8453, target: TARGET, data: '0x1234', value: '0' }], journal('raw')))
      .resolves.toHaveProperty('bundle_uuid');
    expect(reservations()).toEqual([]);
    expect(state.client.getBlock).not.toHaveBeenCalled();
  });
});


describe('expired unpaid schedule retirement', () => {
  async function published() {
    const tx = await buildForwardedTx(8453, ACCOUNT, TARGET, '0x12345678', 500000n, 0n, NOW + 60);
    await relayrPostBundle([tx], { scope: 'staged-create', account: ACCOUNT, scheduleValidUntil: NOW + 60 });
    vi.spyOn(Date, 'now').mockReturnValue((NOW + 61) * 1000);
    return loadRelayrPendingSession('staged-create');
  }
  it('archives unpaid signatures of an unscheduled action once their own deadline passed onchain', async () => {
    const tx = await buildForwardedTx(8453, ACCOUNT, TARGET, '0x12345678', 500000n);
    await relayrPostBundle([tx], { scope: 'payouts', account: ACCOUNT });
    const session = loadRelayrPendingSession('payouts');
    const until = (NOW + 47 * 3600) * 1000;
    expect(relayrUnpaidUntil('payouts', session)).toBe(until);
    await expect(retireExpiredUnpaidRelayrSession('payouts', session)).rejects.toThrow(/live/);
    vi.spyOn(Date, 'now').mockReturnValue(until + 1000);
    // The device clock is past the deadline, the chain is not.
    await expect(retireExpiredUnpaidRelayrSession('payouts', session)).rejects.toThrow(/still live/);
    expect(loadRelayrPendingSession('payouts').bundleUuid).toBe(session.bundleUuid);
    state.timestamp = BigInt(until / 1000 + 1);
    await retireExpiredUnpaidRelayrSession('payouts', session);
    expect(loadRelayrPendingSession('payouts')).toBeNull();
    expect(relayrUnpaidUntil('payouts', { ...session, paymentHash: '0x01' })).toBeNull();
  });
  it('starts over a never-paid quote while its request can still run, and frees its nonce for a replacement', async () => {
    const tx = await buildForwardedTx(8453, ACCOUNT, TARGET, '0x12345678', 500000n);
    await relayrPostBundle([tx], { scope: 'payouts', account: ACCOUNT });
    const session = loadRelayrPendingSession('payouts');
    expect(reservations().map(row => row.scope)).toEqual(['payouts']);
    // Another action cannot take the nonce while the quote is saved.
    await expect(relayrPostBundle([await entry()], journal('other'))).rejects.toMatchObject({ code: 'RELAYR_NONCE_RESERVED' });
    await retireExpiredUnpaidRelayrSession('payouts', session, true);
    expect(loadRelayrPendingSession('payouts')).toBeNull();
    expect(reservations()).toEqual([]);
    // The replacement signs at the same nonce: the forwarder runs only one of the two.
    await relayrPostBundle([await entry()], journal('other'));
    expect(reservations().map(row => row.scope)).toEqual(['other']);
  });
  it('keeps a never-paid quote whose nonce was used, and one whose payment started', async () => {
    const tx = await buildForwardedTx(8453, ACCOUNT, TARGET, '0x12345678', 500000n);
    await relayrPostBundle([tx], { scope: 'payouts', account: ACCOUNT });
    const session = loadRelayrPendingSession('payouts');
    const nonce = state.nonce;
    state.nonce = nonce + 1n;
    await expect(retireExpiredUnpaidRelayrSession('payouts', session, true)).rejects.toThrow(/nonce was used/);
    state.nonce = nonce;
    saveRelayrPendingSession('payouts', { ...session, paymentState: 'sending' });
    await expect(retireExpiredUnpaidRelayrSession('payouts', session, true)).rejects.toThrow();
    expect(loadRelayrPendingSession('payouts')).not.toBeNull();
    expect(reservations().map(row => row.scope)).toEqual(['payouts']);
  });
  it('still starts over an expired unpaid quote after another action pruned its reservation', async () => {
    const tx = await buildForwardedTx(8453, ACCOUNT, TARGET, '0x12345678', 500000n);
    await relayrPostBundle([tx], { scope: 'payouts', account: ACCOUNT });
    const session = loadRelayrPendingSession('payouts');
    const until = relayrUnpaidUntil('payouts', session);
    vi.spyOn(Date, 'now').mockReturnValue(until + 1000);
    state.timestamp = BigInt(until / 1000 + 1);
    // Another action publishes at the same nonce: the expired reservation is pruned, its proof kept.
    await relayrPostBundle([await entry()], journal('other'));
    expect(reservations().map(row => row.scope)).toEqual(['other']);
    expect(relayrUnpaidUntil('payouts', session)).toBe(until);
    state.nonce = 8n;
    await retireExpiredUnpaidRelayrSession('payouts', session);
    expect(loadRelayrPendingSession('payouts')).toBeNull();
  });
  it('archives proven expired unused requests while retaining their nonce reservations', async () => {
    const session = await published(); state.timestamp = BigInt(NOW + 61);
    const before = reservations();
    await retireExpiredUnpaidRelayrSession('staged-create', session);
    expect(loadRelayrPendingSession('staged-create')).toBeNull();
    const archiveKey = Object.keys(localStorage).find(key => key.startsWith('jb-relayr-retired-v1:'));
    expect(JSON.parse(localStorage.getItem(archiveKey))).toMatchObject({ receipt: { bundleUuid: session.bundleUuid }, proof: [{ chain: 8453, timestamp: String(NOW + 61), nonce: '7' }] });
    expect(reservations()).toEqual(before);
    expect(fetchQuote).toHaveBeenCalledTimes(1); expect(state.wallet.signTypedData).toHaveBeenCalledTimes(1);
    // A deliberate fresh review can publish only after the existing publication
    // owner independently verifies the retained signature has expired onchain.
    await relayrPostBundle([await entry()], journal('fresh-create'));
    expect(fetchQuote).toHaveBeenCalledTimes(2);
    expect(reservations()).toHaveLength(1); expect(reservations()[0].scope).toBe('fresh-create');
  });
  it.each(['live', 'consumed', 'unknown'])('does not clear %s authorization evidence based on the browser clock', async condition => {
    const session = await published();
    if (condition === 'consumed') { state.timestamp = BigInt(NOW + 61); state.nonce = 8n; }
    if (condition === 'unknown') state.client.getBlock.mockRejectedValue(new Error('RPC unavailable'));
    const before = reservations();
    await expect(retireExpiredUnpaidRelayrSession('staged-create', session)).rejects.toThrow();
    expect(loadRelayrPendingSession('staged-create').bundleUuid).toBe(session.bundleUuid);
    expect(reservations()).toEqual(before);
    expect(Object.keys(localStorage).filter(key => key.startsWith('jb-relayr-retired-v1:'))).toHaveLength(0);
    expect(fetchQuote).toHaveBeenCalledTimes(1); expect(state.wallet.signTypedData).toHaveBeenCalledTimes(1);
  });
  it('does not retire a payment that started in another window', async () => {
    const session = await published(); state.timestamp = BigInt(NOW + 61);
    saveRelayrPendingSession('staged-create', { ...session, paymentState: 'sending' });
    await expect(retireExpiredUnpaidRelayrSession('staged-create', session)).rejects.toMatchObject({ code: 'RELAYR_PENDING_CONFLICT' });
    expect(loadRelayrPendingSession('staged-create').paymentState).toBe('sending');
    expect(reservations()).toHaveLength(1);
  });
  it('never archives or clears the receipt once the payment lock lapsed', async () => {
    const session = await published(); state.timestamp = BigInt(NOW + 61);
    state.lock = { name: 'jb-relayr-payment', assertHeld: async () => { throw Object.assign(new Error('lost'), { code: 'LOCK_LOST' }); } };
    await expect(retireExpiredUnpaidRelayrSession('staged-create', session)).rejects.toMatchObject({ code: 'LOCK_LOST' });
    expect(loadRelayrPendingSession('staged-create').bundleUuid).toBe(session.bundleUuid);
    expect(Object.keys(localStorage).filter(key => key.startsWith('jb-relayr-retired-v1:'))).toHaveLength(0);
  });
  it('retains the active receipt if its archive cannot be saved', async () => {
    const session = await published(); state.timestamp = BigInt(NOW + 61);
    const original = Storage.prototype.setItem;
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (key, value) { if (key.startsWith('jb-relayr-retired-v1:')) throw new Error('quota'); return original.call(this, key, value); });
    try {
      await expect(retireExpiredUnpaidRelayrSession('staged-create', session)).rejects.toThrow(/could not be archived/);
      expect(loadRelayrPendingSession('staged-create').bundleUuid).toBe(session.bundleUuid);
      expect(reservations()).toHaveLength(1);
    } finally { storage.mockRestore(); }
  });
});

describe('the caller’s own publication record', () => {
  it('is written under the publication lock once the marker holds the action, and never for a refused second bundle', async () => {
    const seen = [];
    const onPublication = () => seen.push([state.inLock, loadRelayrPendingSession('create').paymentState]);
    await relayrPostBundle([await entry()], { ...journal('create'), onPublication });
    expect(seen).toEqual([[true, 'publication']]);
    await expect(relayrPostBundle([await entry(8453, '0xdeadbeef')], { ...journal('create'), onPublication })).rejects.toMatchObject({ code: 'RELAYR_PUBLICATION_PENDING' });
    expect(seen).toHaveLength(1);
  });
});

describe('replacing a paid bundle’s unfinished request at the same nonce', () => {
  const PAY = '0x' + 'ab'.repeat(32);
  const secondQuote = () => {
    const next = quote(), id = 'fedcba98-7654-3210-fedc-ba9876543210';
    next.payment_info[0].calldata = next.payment_info[0].calldata.replace(next.bundle_uuid.replace(/-/g, ''), id.replace(/-/g, ''));
    next.bundle_uuid = id;
    return next;
  };
  async function paidBundle() {
    await relayrPostBundle([await entry()], journal('create'));
    const paid = saveRelayrPendingSession('create', { ...loadRelayrPendingSession('create'), paymentHash: PAY, paymentState: null });
    expect(paid.paymentHash).toBe(PAY);
    return paid;
  }
  const again = () => buildForwardedTx(8453, state.account, TARGET, '0x12345678', 500000n, undefined, undefined, undefined, 7n);

  it('publishes the replacement, keeps one reservation at that nonce and archives the paid receipt', async () => {
    const paid = await paidBundle();
    state.timestamp = BigInt(NOW + 60); vi.spyOn(Date, 'now').mockReturnValue((NOW + 60) * 1000);
    fetchQuote.mockImplementation(async () => ({ ok: true, json: async () => secondQuote() }));
    const result = await relayrPostBundle([await again()], { ...journal('create'), replaces: { bundleUuid: paid.bundleUuid } });
    expect(reservations()).toEqual([expect.objectContaining({ nonce: '7', scope: 'create', deadline: String(NOW + 60 + 47 * 3600) })]);
    expect(loadRelayrPendingSession('create')).toMatchObject({ bundleUuid: result.bundle_uuid, paymentState: 'quoted', paymentHash: null });
    const archived = Object.keys(localStorage).find(key => key.startsWith('jb-relayr-retired-v1:') && key.endsWith(paid.bundleUuid));
    expect(JSON.parse(localStorage.getItem(archived)).receipt.paymentHash).toBe(PAY);
  });

  it('still refuses a second bundle that does not name the paid one, or names another', async () => {
    await paidBundle();
    await expect(relayrPostBundle([await again()], journal('create'))).rejects.toMatchObject({ code: 'RELAYR_PUBLICATION_PENDING' });
    await expect(relayrPostBundle([await again()], { ...journal('create'), replaces: { bundleUuid: 'other' } }))
      .rejects.toMatchObject({ code: 'RELAYR_PUBLICATION_PENDING' });
    expect(fetchQuote).toHaveBeenCalledTimes(1);
  });

  it('replaces its own unpaid quote, and never a bundle whose payment outcome is unknown', async () => {
    await relayrPostBundle([await entry()], journal('create'));
    const quoted = loadRelayrPendingSession('create');
    expect(quoted.paymentState).toBe('quoted');
    fetchQuote.mockImplementation(async () => ({ ok: true, json: async () => secondQuote() }));
    const result = await relayrPostBundle([await again()], { ...journal('create'), replaces: { bundleUuid: quoted.bundleUuid } });
    expect(loadRelayrPendingSession('create').bundleUuid).toBe(result.bundle_uuid);
    expect(reservations()).toHaveLength(1);
    saveRelayrPendingSession('create', { ...loadRelayrPendingSession('create'), paymentState: 'sending', paymentAttempt: 'a' });
    await expect(relayrPostBundle([await again()], { ...journal('create'), replaces: { bundleUuid: result.bundle_uuid } }))
      .rejects.toMatchObject({ code: 'RELAYR_PUBLICATION_PENDING' });
  });

  it('puts the earlier reservation back when the bundle changes hands before anything is published', async () => {
    const paid = await paidBundle();
    const before = reservations();
    state.timestamp = BigInt(NOW + 60); vi.spyOn(Date, 'now').mockReturnValue((NOW + 60) * 1000);
    const tx = await again();
    // Another window clears the receipt while this one reads the chain for its reservation.
    state.client.getBlock.mockImplementationOnce(async () => { clearRelayrPendingSession('create', paid); return { number: 99n, timestamp: state.timestamp }; });
    await expect(relayrPostBundle([tx], { ...journal('create'), replaces: { bundleUuid: paid.bundleUuid } }))
      .rejects.toMatchObject({ code: 'RELAYR_PUBLICATION_PENDING' });
    expect(fetchQuote).toHaveBeenCalledTimes(1);
    expect(reservations()).toEqual(before);
  });

  it('never replaces another action’s reservation at that nonce', async () => {
    await relayrPostBundle([await entry(8453, '0xdeadbeef')], journal('claims'));
    saveRelayrPendingSession('create', { bundleUuid: '99999999-89ab-cdef-0123-456789abcdef', account: ACCOUNT, paymentHash: PAY, expectedCount: 1,
      chains: [{ id: 8453, name: 'Base' }] });
    await expect(relayrPostBundle([await again()], { ...journal('create'), replaces: { bundleUuid: '99999999-89ab-cdef-0123-456789abcdef' } }))
      .rejects.toMatchObject({ code: 'RELAYR_NONCE_RESERVED', scope: 'claims' });
    expect(loadRelayrPendingSession('create').paymentHash).toBe(PAY);
  });

  it('signs nothing once the nonce moved, and gives the paid receipt back when Relayr refuses the replacement', async () => {
    const paid = await paidBundle();
    state.nonce = 8n;
    await expect(again()).rejects.toThrow('may have run');
    expect(state.wallet.signTypedData).toHaveBeenCalledTimes(1);
    state.nonce = 7n;
    fetchQuote.mockImplementation(async () => ({ ok: false, status: 422, text: async () => 'SimulationReverted' }));
    await expect(relayrPostBundle([await again()], { ...journal('create'), replaces: { bundleUuid: paid.bundleUuid } })).rejects.toThrow('Relayr HTTP 422');
    expect(loadRelayrPendingSession('create')).toMatchObject({ bundleUuid: paid.bundleUuid, paymentHash: PAY });
    expect(reservations()).toHaveLength(1);
    // No answer at all: nothing can be paid for the replacement, so the paid receipt comes back too.
    fetchQuote.mockImplementation(async () => { throw new Error('offline'); });
    await expect(relayrPostBundle([await again()], { ...journal('create'), replaces: { bundleUuid: paid.bundleUuid } })).rejects.toThrow('did not confirm a quote');
    expect(loadRelayrPendingSession('create')).toMatchObject({ bundleUuid: paid.bundleUuid, paymentHash: PAY });
  });
});
