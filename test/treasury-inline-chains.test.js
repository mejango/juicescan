import { beforeEach, describe, expect, it, vi } from 'vitest';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../src/component-base.js', async original => ({
  ...await original(),
  createPublicClientForChain: chainId => ({ readContract: call => rpc(chainId, call) }),
}));
import { buildFundsTokenBlock } from '../src/discover.js';

const native = '0x000000000000000000000000000000000000eeee';
const token = { decimals: 18, symbol: 'ETH', addrForChain: () => native };
const owners = { 1: '0x1111111111111111111111111111111111111111', 8453: '0x2222222222222222222222222222222222222222' };
const chains = [{ id: 1, name: 'Ethereum' }, { id: 8453, name: 'Base' }];
const project = { id: 13, chainId: 1, chains, idByChain: { 1: 13, 8453: 45 }, owner: owners[1] };
const eth = 10n ** 18n;
function response(chain, { functionName, args }) {
  const base = chain === 8453;
  switch (functionName) {
    case 'controllerOf': return owners[1];
    case 'accountingContextsOf': return [{ token: native, decimals: 18, currency: 61166 }];
    case 'currentRulesetOf': return [{ id: base ? 88n : 77n, cycleNumber: 2 }, {}];
    case 'balanceOf': return (base ? 12n : 8n) * eth;
    case 'currentSurplusOf': return eth;
    case 'payoutLimitsOf': return [{ currency: 61166, amount: (base ? 8n : 6n) * eth }];
    case 'surplusAllowancesOf': return [{ currency: 61166, amount: (base ? 3n : 2n) * eth }];
    case 'usedPayoutLimitOf': return 2n * eth;
    case 'usedSurplusAllowanceOf': return eth;
    case 'ownerOf': return owners[chain];
    case 'splitsOf':
      expect(args).toEqual([base ? 45n : 13n, base ? 88n : 77n, BigInt(native)]);
      return base ? [{ percent: 500000000, projectId: 0, beneficiary: owners[1] }] : [];
    default: throw Error('Unexpected read: ' + functionName);
  }
}
beforeEach(() => {
  document.body.innerHTML = '';
  rpc.mockReset().mockImplementation(async (chain, call) => response(chain, call));
});
describe('Funds section by chain', () => {
  it('stacks the two sections and binds each amount, recipient and action to its own deployment', async () => {
    const block = buildFundsTokenBlock(project, token, false);
    document.body.append(block);
    const [payouts, allowance] = block.querySelectorAll('.funds-access-section');
    expect([payouts, allowance].map(s => s.querySelector('h3').textContent)).toEqual(['Payouts', 'Surplus allowance']);
    const [mainRow, baseRow] = payouts.querySelectorAll('.funds-access-chain');
    await vi.waitFor(() => expect(baseRow.querySelectorAll('.payouts-amt')).toHaveLength(2));
    expect([...baseRow.querySelectorAll('.payouts-amt')].map(e => e.textContent)).toEqual(['3 ETH', '3 ETH']);
    expect(mainRow.querySelector('.payouts-amt').textContent).toBe('4 ETH');
    await vi.waitFor(() => expect(baseRow.textContent).toContain('0x2222'));
    expect([...allowance.querySelectorAll('.funds-access-chain')].map(e => e.textContent)).toEqual([
      expect.stringContaining('Allowance remaining 1 ETH'), expect.stringContaining('Allowance remaining 2 ETH'),
    ]);
    expect(block.querySelector('select')).toBeNull();
    baseRow.querySelector('button[aria-label="Distribute payouts on Base"]').click();
    const modal = document.querySelector('.modal-body');
    expect(modal.textContent).toContain('ChainBase');
    expect(modal.querySelector('.ops-chainrow select.ops-chain-select')).toBeTruthy(); // payout currency
    expect(modal.querySelector('.ops-chainrow select.field')).toBeNull();
    await vi.waitFor(() => expect(rpc.mock.calls.filter(([chain, call]) =>
      chain === 8453 && call.functionName === 'accountingContextsOf' && call.args[0] === 45n).length).toBeGreaterThan(1));
    allowance.querySelector('button[aria-label="Use surplus allowance on Base"]').click();
    expect([...document.querySelectorAll('.modal-body')].at(-1).textContent).toContain('ChainBase');
  });
  it('contains errors on the affected chain and keeps a single deployment compact', async () => {
    rpc.mockImplementation(async (chain, call) => {
      if (chain === 8453) throw Error('No RPC');
      return response(chain, call);
    });
    const block = buildFundsTokenBlock(project, token, false);
    await vi.waitFor(() => expect(block.querySelector('.payouts-amt')?.textContent).toBe('4 ETH'));
    expect(block.querySelectorAll('.funds-access-chain')[1].textContent).toContain('Could not read fund access');
    expect(block.querySelector('.rf-funds-big').textContent).toBe('—');
    const single = buildFundsTokenBlock({ ...project, chains: [chains[0]] }, token, false);
    expect(single.querySelectorAll('.funds-access-chain')).toHaveLength(2);
    expect(single.querySelector('.funds-access-chain h4')).toBeNull();
  });
});
