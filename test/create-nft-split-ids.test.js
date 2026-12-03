import { describe, expect, it, vi } from 'vitest';
import { resolveSuckerGroup } from '../src/sucker-group.js';
import { resolveItemSplitProjects, splitHookAddresses, __test } from '../src/create-flow.js';

vi.mock('../src/sucker-group.js', async (importOriginal) => ({ ...(await importOriginal()), resolveSuckerGroup: vi.fn() }));

const { initState, itemDraft, itemSplits, verifyLegacyItemSplitIds } = __test;
const BASE = 8453, OP = 10;
const WALLET = '0x2222222222222222222222222222222222222222';

function stateWithProjectSplit() {
  const state = initState();
  state.chainIds = [BASE, OP];
  const item = itemDraft();
  item.price = '1';
  item.splitOn = true;
  item.splitRecipients = [{ pct: '10', recip: '12', benef: WALLET }];
  state.shopEnabled = true;
  state.nfts = [item];
  return state;
}

describe('item sale splits use each chain’s own recipient project ID', () => {
  it('routes the Optimism split to the project the sucker registry names there', async () => {
    resolveSuckerGroup.mockResolvedValueOnce([{ chainId: BASE, projectId: 12n }, { chainId: OP, projectId: 47n }]);
    const state = stateWithProjectSplit();
    await resolveItemSplitProjects(state);
    expect(resolveSuckerGroup).toHaveBeenLastCalledWith(expect.any(Function), BASE, 12n);
    expect(itemSplits(state.nfts[0], state, BASE, 0).splits[0].projectId).toBe(12n);
    expect(itemSplits(state.nfts[0], state, OP, 0).splits[0].projectId).toBe(47n);
  });

  it('fails closed on a chain where the recipient cannot be verified', async () => {
    resolveSuckerGroup.mockRejectedValueOnce(new Error('rpc down'));
    const state = stateWithProjectSplit();
    await resolveItemSplitProjects(state);
    expect(itemSplits(state.nfts[0], state, BASE, 0).splits[0].projectId).toBe(12n);
    expect(() => itemSplits(state.nfts[0], state, OP, 0)).toThrow('Could not verify project #12 on Optimism.');
  });

  it('never copies the entered ID to another chain without a resolution', () => {
    const state = stateWithProjectSplit();
    expect(() => itemSplits(state.nfts[0], state, OP, 0)).toThrow('Could not verify project #12 on Optimism.');
  });
});

describe('reference chain and saved launches', () => {
  it('uses the caller’s first selected chain as the reference', async () => {
    resolveSuckerGroup.mockResolvedValueOnce([{ chainId: OP, projectId: 12n }, { chainId: BASE, projectId: 30n }]);
    const state = stateWithProjectSplit();
    await resolveItemSplitProjects(state, OP);
    expect(resolveSuckerGroup).toHaveBeenLastCalledWith(expect.any(Function), OP, 12n);
    expect(itemSplits(state.nfts[0], state, OP, 0).splits[0].projectId).toBe(12n);
    expect(itemSplits(state.nfts[0], state, BASE, 0).splits[0].projectId).toBe(30n);
  });

  it('refuses a result whose reference chain changed while it was read', async () => {
    let resolve;
    resolveSuckerGroup.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const state = stateWithProjectSplit();
    const pending = resolveItemSplitProjects(state);
    state.chainIds = [OP];
    resolve([{ chainId: BASE, projectId: 12n }, { chainId: OP, projectId: 47n }]);
    await expect(pending).rejects.toThrow('The selected chains changed');
    expect(state._itemSplitIds).toBeUndefined();
  });

  const legacy = (pid) => ({ plans: [
    { chainId: BASE, args: [{ tiersConfig: { tiers: [{ splits: [{ projectId: 12n }] }] } }] },
    { chainId: OP, args: [{ tiersConfig: { tiers: [{ splits: [{ projectId: pid }] }] } }] },
  ] });

  it('continues a legacy saved launch only where the registry confirms the copied ID', async () => {
    resolveSuckerGroup.mockResolvedValueOnce([{ chainId: BASE, projectId: 12n }, { chainId: OP, projectId: 12n }]);
    const session = legacy(12n);
    await expect(verifyLegacyItemSplitIds(session, session.plans)).resolves.toBeUndefined();
    resolveSuckerGroup.mockResolvedValueOnce([{ chainId: BASE, projectId: 12n }, { chainId: OP, projectId: 47n }]);
    await expect(verifyLegacyItemSplitIds(session, session.plans)).rejects.toThrow('Could not verify project #12 on Optimism.');
    resolveSuckerGroup.mockRejectedValueOnce(new Error('rpc down'));
    await expect(verifyLegacyItemSplitIds(session, session.plans)).rejects.toThrow('Could not verify project #12 on Optimism.');
  });
});

describe('item sale splits to hooks and project balances', () => {
  const HOOK = '0x1111111111111111111111111111111111111111';
  const ZERO = '0x0000000000000000000000000000000000000000';
  function stateWith(rows) {
    const state = stateWithProjectSplit();
    state.chainIds = [BASE];
    state.nfts[0].splitRecipients = rows;
    return state;
  }

  it('sends a share to a split hook, with an optional project and recipient', () => {
    const bare = stateWith([{ pct: '10', kind: 'hook', recip: HOOK, benef: '' }]);
    expect(itemSplits(bare.nfts[0], bare, BASE, 0).splits[0]).toMatchObject({ hook: HOOK, projectId: 0n, beneficiary: ZERO, preferAddToBalance: false });
    const full = stateWith([{ pct: '10', kind: 'hook', recip: HOOK, benef: WALLET, hookProject: '7' }]);
    expect(itemSplits(full.nfts[0], full, BASE, 0).splits[0]).toMatchObject({ hook: HOOK, projectId: 7n, beneficiary: WALLET });
    expect(splitHookAddresses(full)).toEqual([HOOK]);
  });

  it.each(['12', '', ZERO])('refuses a hook row with no valid contract address (%s)', (recip) => {
    const state = stateWith([{ pct: '10', kind: 'hook', recip, benef: '' }]);
    expect(() => itemSplits(state.nfts[0], state, BASE, 0)).toThrow('valid contract address');
  });

  it.each(['', ZERO])('refuses a paid project with no destination token beneficiary (%s)', (benef) => {
    const state = stateWith([{ pct: '10', recip: '12', benef }]);
    expect(() => itemSplits(state.nfts[0], state, BASE, 0)).toThrow('receives its tokens');
  });

  it('adds to a project’s balance without a token beneficiary', () => {
    const state = stateWith([{ pct: '10', recip: '12', benef: '', addToBalance: true }]);
    expect(itemSplits(state.nfts[0], state, BASE, 0).splits[0]).toMatchObject({ projectId: 12n, preferAddToBalance: true, beneficiary: ZERO, hook: ZERO });
  });
});
