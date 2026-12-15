import { walletInvocationFor } from './wallet-invocation-fixture.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeFunctionData } from 'viem';

const state = vi.hoisted(() => ({ wallet: null, client: null,
  account: '0x1111111111111111111111111111111111111111',
  forwarder: '0x2222222222222222222222222222222222222222' }));
vi.mock('../src/component-base.js', () => ({
  invokeWallet: (...args) => walletInvocationFor(state)(...args), isSafeConnected: () => false, getWalletClient: () => state.wallet, getAccount: () => state.account,
  createPublicClientForChain: () => state.client, getAddress: () => state.forwarder,
  switchChain: vi.fn(), getViewAs: () => null, VIEW_AS_TX_ERROR: 'View as is read-only.',
  waitForTrackedTransactionReceipt: vi.fn(), confirmTransactionModal: vi.fn(),
}));
import { batchForwardedTxs, buildForwardedTx, relayrPostBundle, relayrSignedProofOf, relayrSupportsForwarding, verifyRelayrQuotedRequests,
  RELAYR_PAYMENT_ADDRESS, RELAYR_PAYMENT_SELECTOR, RELAYR_NATIVE_TOKEN } from '../src/relayr.js';
import { verifyDestinationReceipts } from '../src/relayr-destination.js';

const TARGET = '0x3333333333333333333333333333333333333333';
const DATA = '0x12345678';
let trusted, domain;

describe('Relayr preserves the original wallet identity', () => {
  beforeEach(() => {
    trusted = true;
    domain = ['0x0f', 'ERC2771Forwarder', '1', 8453n, state.forwarder, '0x' + '00'.repeat(32), []];
    state.wallet = { getChainId: vi.fn(async () => 8453), signTypedData: vi.fn(async () => '0x' + 'ab'.repeat(65)) };
    state.client = { readContract: vi.fn(async ({ functionName }) => {
      if (functionName === 'isTrustedForwarder') return trusted;
      if (functionName === 'eip712Domain') return domain;
      if (functionName === 'nonces') return 7n;
      throw new Error('Unexpected read');
    }), estimateGas: vi.fn(async () => 350000n) };
  });

  it('estimates the exact forwarded identity and signs the live nonce, chain, calldata, and value', async () => {
    const tx = await buildForwardedTx(8453, state.account, TARGET, DATA, 400000n, 123n);
    expect(state.client.readContract).toHaveBeenCalledWith(expect.objectContaining({
      address: TARGET, functionName: 'isTrustedForwarder', args: [state.forwarder],
    }));
    expect(state.client.estimateGas).toHaveBeenCalledWith({
      account: state.forwarder, to: TARGET, data: DATA + state.account.slice(2), value: 123n,
    });
    expect(state.wallet.signTypedData).toHaveBeenCalledWith(expect.objectContaining({
      domain: { name: 'ERC2771Forwarder', version: '1', chainId: 8453n, verifyingContract: state.forwarder },
      message: expect.objectContaining({ from: state.account, to: TARGET, nonce: 7n, data: DATA, gas: 700000n, value: 123n }),
    }));
    expect(tx).toMatchObject({ chain: 8453, target: state.forwarder, value: '123' });
    const abi = state.client.readContract.mock.calls.find(([request]) => request.functionName === 'nonces')[0].abi;
    const decoded = decodeFunctionData({ abi, data: tx.data });
    expect(decoded.functionName).toBe('execute');
    expect(decoded.args[0]).toMatchObject({ from: state.account, to: TARGET, data: DATA, value: 123n, gas: 700000n });
  });

  it('runs a chain\'s requests as one batch, signed at consecutive nonces, and proves each one\'s success', async () => {
    const first = await buildForwardedTx(8453, state.account, TARGET, DATA, 400000n, 0n);
    const second = await buildForwardedTx(8453, state.account, TARGET, '0x87654321', 400000n, 0n, undefined, undefined, null, 1);
    const raw = { chain: 10, target: TARGET, data: DATA, value: '0' };
    expect(state.wallet.signTypedData.mock.calls.map(([typed]) => typed.message.nonce)).toEqual([7n, 8n]);
    const txs = batchForwardedTxs([first, raw, second]);
    expect(txs).toHaveLength(2);
    expect(txs[1]).toBe(raw);
    expect(batchForwardedTxs([first, raw])).toEqual([first, raw]);
    const abi = state.client.readContract.mock.calls.find(([request]) => request.functionName === 'nonces')[0].abi;
    const decoded = decodeFunctionData({ abi, data: txs[0].data });
    expect(decoded.functionName).toBe('executeBatch');
    expect(decoded.args[0].map(request => request.data)).toEqual([DATA, '0x87654321']);
    expect(decoded.args[1]).toBe('0x0000000000000000000000000000000000000000');
    expect(txs[0]).toMatchObject({ chain: 8453, target: state.forwarder, value: '0' });
    // The batch is reserved at its first request's nonce.
    expect(relayrSignedProofOf(txs[0])).toMatchObject({ nonce: '7' });
    // Signed out of order, the requests cannot run as a batch.
    const stale = await buildForwardedTx(8453, state.account, TARGET, '0x99999999', 400000n, 0n, undefined, undefined, null, 5);
    expect(() => batchForwardedTxs([first, stale])).toThrow(/consecutive nonces/);
    // A failed batched call's value would go to no one: a request that carries value never joins a batch.
    const paid = await buildForwardedTx(8453, state.account, TARGET, '0x77777777', 400000n, 5n, undefined, undefined, null, 1);
    expect(() => batchForwardedTxs([first, paid])).toThrow(/native token/);

    const hash = '0x' + 'cd'.repeat(32), blockHash = '0x' + 'ef'.repeat(32);
    const log = success => ({ address: state.forwarder, topics: ['0x842fb24a83793558587a3dab2be7674da4a51d09c5542d6dd354e5d0ea70813c'],
      data: '0x' + '00'.repeat(63) + (success ? '01' : '00') });
    const prove = logs => verifyDestinationReceipts(
      [{ chain: 8453, requestHash: 'bound' }],
      [{ request: txs[0] }],
      () => ({
        getTransaction: async () => ({ hash, to: state.forwarder, input: txs[0].data, value: 0n, blockNumber: 5n, blockHash }),
        getTransactionReceipt: async () => ({ status: 'success', transactionHash: hash, blockNumber: 5n, blockHash, logs }),
        getBlock: async () => ({ number: 5n, hash: blockHash }),
      }),
      { relayrRequestFingerprint: () => 'bound', relayrDestinationHash: () => hash, sanitizedRelayrSafeExecution: () => null },
    );
    await expect(prove([log(true), log(true)])).resolves.toBe(true);
    await expect(prove([log(true), log(false)])).rejects.toThrow(/inside the relayed batch failed/);
    await expect(prove([log(true)])).rejects.toThrow(/inside the relayed batch failed/);

    // Before payment, each call of the batch is read from simulated logs; a node that cannot report them is refused.
    const id = '01234567-89ab-cdef-0123-456789abcdef', due = Math.floor(Date.now() / 1000) + 3600;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ bundle_uuid: id, tx_uuids: ['11234567-89ab-cdef-0123-456789abcdef'], payment_info: [{
      chain: 8453, target: RELAYR_PAYMENT_ADDRESS, token: RELAYR_NATIVE_TOKEN, amount: '123', payment_deadline: String(due),
      calldata: RELAYR_PAYMENT_SELECTOR + id.replace(/-/g, '').padEnd(64, '0') + BigInt(due).toString(16).padStart(64, '0') }] }) })));
    state.client.getBlock = vi.fn(async () => ({ number: 5n, timestamp: BigInt(Math.floor(Date.now() / 1000)) }));
    const quoted = await relayrPostBundle([txs[0]], { scope: 'batch-preflight', account: state.account });
    let simulated = [log(true), log(true)];
    state.client.request = vi.fn(async ({ method }) => {
      if (method === 'eth_call') return '0x';
      if (!simulated) throw new Error('the method eth_simulateV1 does not exist');
      return [{ calls: [{ status: '0x1', logs: simulated }] }];
    });
    await expect(verifyRelayrQuotedRequests(quoted.bundle_uuid, state.account)).resolves.toBeUndefined();
    simulated = [log(true), log(false)];
    await expect(verifyRelayrQuotedRequests(quoted.bundle_uuid, state.account)).rejects.toThrow(/One of the relayed calls would fail/);
    simulated = null;
    await expect(verifyRelayrQuotedRequests(quoted.bundle_uuid, state.account)).rejects.toThrow(/cannot be checked together/);
    vi.unstubAllGlobals();
  });

  it('caps the signed forwarder request at the reviewed schedule deadline', async () => {
    const deadline = Math.floor(Date.now() / 1000) + 300;
    const tx = await buildForwardedTx(8453, state.account, TARGET, DATA, 400000n, 0n, deadline);
    expect(state.wallet.signTypedData.mock.calls[0][0].message.deadline).toBe(deadline);
    const abi = state.client.readContract.mock.calls.find(([request]) => request.functionName === 'nonces')[0].abi;
    expect(Number(decodeFunctionData({ abi, data: tx.data }).args[0].deadline)).toBe(deadline);
  });

  it('refuses an expired reviewed schedule before opening the signing prompt', async () => {
    const deadline = Math.floor(Date.now() / 1000) - 1;
    await expect(buildForwardedTx(8453, state.account, TARGET, DATA, 400000n, 0n, deadline)).rejects.toThrow(/schedule expired/);
    expect(state.wallet.signTypedData).not.toHaveBeenCalled();
  });

  it('never opens the signing prompt once the caller\'s plan lock lapsed', async () => {
    const planLock = { held: async () => false, assertHeld: async () => { throw Object.assign(new Error('lost'), { name: 'LockLostError', code: 'LOCK_LOST' }); } };
    await expect(buildForwardedTx(8453, state.account, TARGET, DATA, 400000n, 0n, undefined, [planLock])).rejects.toMatchObject({ code: 'LOCK_LOST', walletNotInvoked: true });
    expect(state.wallet.signTypedData).not.toHaveBeenCalled();
  });

  it.each([false, undefined, 'true'])('does not sign for a recipient returning %s instead of trusted=true', async value => {
    trusted = value;
    await expect(buildForwardedTx(8453, state.account, TARGET, DATA)).rejects.toThrow(/does not support the trusted forwarder/);
    expect(state.wallet.signTypedData).not.toHaveBeenCalled();
    expect(state.wallet.getChainId).not.toHaveBeenCalled();
  });

  it('does not sign when the recipient trust read fails', async () => {
    state.client.readContract.mockRejectedValue(new Error('No such function'));
    await expect(buildForwardedTx(8453, state.account, TARGET, DATA)).rejects.toThrow(/direct wallet transaction/);
    expect(state.wallet.signTypedData).not.toHaveBeenCalled();
  });

  it('routes only supported recipients that affirm the deployed forwarder', async () => {
    await expect(relayrSupportsForwarding(8453, TARGET)).resolves.toBe(true);
    trusted = false;
    await expect(relayrSupportsForwarding(8453, TARGET)).resolves.toBe(false);
    state.client.readContract.mockRejectedValue(new Error('Unavailable'));
    await expect(relayrSupportsForwarding(8453, TARGET)).resolves.toBe(false);
    state.client.readContract.mockClear();
    await expect(relayrSupportsForwarding(137, TARGET)).resolves.toBe(false);
    expect(state.client.readContract).not.toHaveBeenCalled();
  });

  it.each([11155111, 11155420, 84532, 421614])('signs a supported testnet %s using its exact live domain and trusted forwarder', async chainId => {
    domain[3] = BigInt(chainId);
    state.wallet.getChainId.mockResolvedValue(chainId);
    await expect(relayrSupportsForwarding(chainId, TARGET)).resolves.toBe(true);
    const tx = await buildForwardedTx(chainId, state.account, TARGET, DATA, 400000n, 123n);
    expect(tx).toMatchObject({ chain: chainId, target: state.forwarder, value: '123' });
    expect(state.wallet.signTypedData).toHaveBeenCalledWith(expect.objectContaining({
      domain: expect.objectContaining({ chainId: BigInt(chainId), verifyingContract: state.forwarder }),
      message: expect.objectContaining({ from: state.account, to: TARGET, nonce: 7n, data: DATA, value: 123n }),
    }));
    domain[3] = 1n;
    await expect(buildForwardedTx(chainId, state.account, TARGET, DATA)).rejects.toThrow(/domain does not match/);
    expect(state.wallet.signTypedData).toHaveBeenCalledTimes(1);
  });

  it.each([137, 0, NaN, 8453.5])('rejects unsupported destination %s before any wallet or RPC request', async chainId => {
    await expect(buildForwardedTx(chainId, state.account, TARGET, DATA)).rejects.toThrow(/does not support this destination/);
    expect(state.client.readContract).not.toHaveBeenCalled();
    expect(state.wallet.signTypedData).not.toHaveBeenCalled();
    expect(state.wallet.getChainId).not.toHaveBeenCalled();
  });

  it.each([
    [0, '0x1f'], [3, 10n], [4, TARGET], [6, [1n]],
  ])('rejects an unsupported or mismatched domain field %s', async (field, value) => {
    domain[field] = value;
    await expect(buildForwardedTx(8453, state.account, TARGET, DATA)).rejects.toThrow(/domain does not match/);
    expect(state.wallet.signTypedData).not.toHaveBeenCalled();
  });
});
