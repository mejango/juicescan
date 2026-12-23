import { beforeEach, expect, it, vi } from 'vitest';
import { encodeFunctionData } from 'viem';
import { getABI } from '../src/abi-registry.js';

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), refresh: vi.fn(), direct: vi.fn(), clearUnsubmitted: vi.fn(), savedRelay: vi.fn(),
  recordExists: vi.fn(), until: vi.fn(), retire: vi.fn(), account: '0x1111111111111111111111111111111111111111' }));
vi.mock('../src/pending-payments.js', async original => ({ ...await original(), preparePendingPayment: mocks.prepare,
  refreshPendingPayment: mocks.refresh, reverifyPendingPayment: vi.fn() }));
vi.mock('../src/direct-batch.js', async original => ({ ...await original(), runDirectBatch: mocks.direct, hasDirectBatch: () => false,
  clearUnsubmittedDirectBatch: mocks.clearUnsubmitted }));
vi.mock('../src/relayr.js', async original => ({ ...await original(), loadRelayrPendingSession: mocks.savedRelay,
  relayrPendingRecordExists: mocks.recordExists, relayrUnpaidUntil: mocks.until, retireExpiredUnpaidRelayrSession: mocks.retire }));
vi.mock('../src/component-base.js', async original => ({ ...await original(), getAccount: () => mocks.account,
  getViewAs: () => null, isSafeConnected: () => false }));

import { runPendingProjectPayments } from '../src/discover.js';
import { hasSavedActionPlan } from '../src/action-plan.js';
import { makeStatusSetter } from '../src/component-base.js';

const gateway = '0x4a56aef5b6a5b9742abb02ca67c5a85ba183d901';
const row = { pendingCallId: '0x' + '1'.padStart(64, '0'), chainId: 1, amount: 100n, sourceProjectId: 7, projectId: 1,
  token: '0x000000000000000000000000000000000000eeee', beneficiary: mocks.account };
const project = { id: 7, chainId: 1, idByChain: { 1: 7 }, chains: [{ id: 1 }] };
const SCOPE = 'action:1:7:pending-payments';
function call() {
  const abi = getABI('JBRouterTerminalGateway').filter(entry => entry.type === 'function' && entry.name === 'processPendingCall');
  const args = [row.pendingCallId, { amount: row.amount, preferAddToBalance: false, shouldReturnHeldFees: false,
    beneficiary: row.beneficiary, projectId: 1n, refundTo: mocks.account, sourceProjectId: 7n, token: row.token }, '', '0x' + '0'.repeat(63) + '7'];
  return { chainId: 1, to: gateway, abi, functionName: 'processPendingCall', args, data: encodeFunctionData({ abi, functionName: 'processPendingCall', args }),
    value: 0n, pendingPayment: row, expectedState: { pendingPayment: true }, gas: 6579366n };
}
function status() {
  const box = document.createElement('div'); const line = document.createElement('div');
  box.appendChild(line); document.body.appendChild(box);
  return { box, setStatus: makeStatusSetter(line) };
}
const saved = () => hasSavedActionPlan(SCOPE, mocks.account);

beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); document.body.innerHTML = '';
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: vi.fn((_key, options, fn) => (fn || options)({ assertHeld: async () => {} })) } });
  mocks.prepare.mockImplementation(async () => call());
  mocks.refresh.mockImplementation(async () => call());
  mocks.savedRelay.mockReturnValue(null); mocks.recordExists.mockReturnValue(false); mocks.until.mockReturnValue(null);
  mocks.clearUnsubmitted.mockResolvedValue(true);
});

it('saves nothing when the wallet is declined before anything is sent, so the next review uses fresh values', async () => {
  mocks.direct.mockRejectedValue(new Error('User rejected the request.'));
  await expect(runPendingProjectPayments(project, [row], status().setStatus)).rejects.toThrow('User rejected');
  expect(saved()).toBe(false);
  mocks.direct.mockResolvedValue([]);
  await runPendingProjectPayments(project, [row], status().setStatus).catch(() => {});
  expect(mocks.prepare).toHaveBeenCalledTimes(2);
});

it('keeps the action when a wallet send may be out', async () => {
  mocks.direct.mockRejectedValue(new Error('Wallet response lost.'));
  mocks.clearUnsubmitted.mockResolvedValue(false);
  await expect(runPendingProjectPayments(project, [row], status().setStatus)).rejects.toThrow('response lost');
  expect(saved()).toBe(true);
});

/** A run whose first round left a signed, unpaid Relayr quote behind. */
async function signedUnpaid(until) {
  mocks.direct.mockImplementation(async () => {
    mocks.savedRelay.mockReturnValue({ bundleUuid: 'b', paymentState: 'quoted', account: mocks.account });
    mocks.recordExists.mockReturnValue(true);
    throw new Error('Payment cancelled.');
  });
  mocks.until.mockReturnValue(until);
  const shown = status();
  await expect(runPendingProjectPayments(project, [row], shown.setStatus)).rejects.toThrow('Payment cancelled');
  expect(saved()).toBe(true);
  return shown;
}

it('starts over while the unpaid signatures are live, without waiting for them to expire', async () => {
  const { box } = await signedUnpaid(Date.now() + 60_000);
  const button = box.querySelector('button');
  expect(button.textContent).toBe('Start over');
  expect(box.textContent).not.toMatch(/You can start over after/);
  mocks.retire.mockImplementation(async () => { mocks.recordExists.mockReturnValue(false); });
  button.click();
  await vi.waitFor(() => expect(box.querySelector('button')).toBeNull());
  // The third argument lets go of the live requests' nonce reservations.
  expect(mocks.retire.mock.calls[0][2]).toBe(true);
  expect(saved()).toBe(false);
  expect(box.textContent).toMatch(/Started over\. Nothing was paid/);
});

it('starts over once the unpaid signatures expired, proving them dead before dropping the action', async () => {
  const { box } = await signedUnpaid(Date.now() - 1);
  const button = box.querySelector('button');
  expect(button.textContent).toBe('Start over');
  mocks.retire.mockImplementation(async () => { mocks.recordExists.mockReturnValue(false); });
  button.click();
  await vi.waitFor(() => expect(box.querySelector('button')).toBeNull());
  expect(mocks.retire).toHaveBeenCalledOnce();
  expect(saved()).toBe(false);
  expect(box.textContent).toMatch(/Started over/);
});

it('keeps the action when the signatures cannot be proven dead', async () => {
  const { box } = await signedUnpaid(Date.now() - 1);
  mocks.retire.mockRejectedValue(new Error('An original request is still live or its nonce was used.'));
  box.querySelector('button').click();
  await vi.waitFor(() => expect(box.textContent).toMatch(/still live/));
  expect(saved()).toBe(true);
});
