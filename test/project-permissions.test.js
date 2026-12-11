import { describe, expect, it, vi } from 'vitest';
import { fetchPermissionOperators, renderPermissionsCard } from '../src/project-permissions.js';

const owner = '0x' + 'ab'.repeat(20), previous = '0x' + 'cd'.repeat(20);
const operator = '0x' + '12'.repeat(20), bot = '0x' + '34'.repeat(20);
const deployments = [{ chainId: 1, projectId: 13 }, { chainId: 8453, projectId: 45 }];
const row = (account, chainId, projectId, permissions, extras) => ({ account, operator, chainId, projectId, permissions, ...extras });
const setup = (rows = [], overrides = {}) => ({
  readProjectOwner: vi.fn(async () => owner),
  readPermissionPage: vi.fn(async (_, chain, scope) => ({ items: rows.filter(r => r.chainId === chain && r.projectId === scope) })),
  isRevOwner: () => false, isLiveRevnetOperator: vi.fn(), ...overrides,
});

describe('project permissions', () => {
  it('only enumerates grants for each deployment’s actual owner and keeps the project and wildcard scopes separate', async () => {
    const deps = setup([
      row(owner.toUpperCase(), 1, 13, [24, 26]), row(owner, 8453, 45, [24]), row(owner, 1, 0, [1]),
      row(previous, 8453, 45, [55], { isRevnetOperator: true }), row(previous, 1, 0, [59]), row(owner, 1, 13, [], {operator: bot}),
    ]);
    const { owners, operators, unavailable } = await fetchPermissionOperators(deployments, deps);
    expect(deps.readProjectOwner.mock.calls).toEqual([[1, 13], [8453, 45]]);
    expect(deps.readPermissionPage.mock.calls).toEqual([[owner, 1, 13], [owner, 1, 0], [owner, 8453, 45], [owner, 8453, 0]]);
    expect(owners).toEqual([{account: owner, chains: [1, 8453], revnet: false}]);
    expect(unavailable).toEqual([]);
    expect(operators).toHaveLength(2);
    expect(operators[0]).toMatchObject({ operator, account: owner, chains: [1, 8453], permsUnion: [24, 26], byChain: {1: [24, 26], 8453: [24]}, differs: true, revnetOperatorChains: [] });
    expect(operators[1]).toMatchObject({ wildcard: true, chains: [1], permsUnion: [1] });
  });

  it('keeps the same operator’s grants under different owners separate for edits', async () => {
    const { operators } = await fetchPermissionOperators(deployments, setup([
      row(owner, 1, 13, [24]), row(previous, 8453, 45, [26]), row(owner, 8453, 45, [44]),
    ], { readProjectOwner: async cid => cid === 1 ? owner : previous }));
    expect(operators.map(g => [g.account, g.chains, g.permsUnion])).toEqual([[owner, [1], [24]], [previous, [8453], [26]]]);
  });

  it('retains verified chains, owners and scopes when another lookup fails', async () => {
    const deps = setup([], {
      readProjectOwner: async cid => { if (cid === 8453) throw Error(); return owner; },
      readPermissionPage: vi.fn(async (_, chain, scope) => { if (!scope) throw Error(); return {items: [row(owner, chain, scope, [24])]}; }),
    });
    const result = await fetchPermissionOperators(deployments, deps);
    expect(deps.readPermissionPage).toHaveBeenCalledTimes(2);
    expect(result.unavailable).toEqual([1, 8453]);
    expect(result.owners[0].chains).toEqual([1]);
    expect(result.operators[0].chains).toEqual([1]);
    for (const invalid of [null, '0x' + '00'.repeat(20)]) {
      const deps = setup([], { readProjectOwner: async () => invalid });
      expect((await fetchPermissionOperators(deployments, deps)).owners).toEqual([]);
      expect(deps.readPermissionPage).not.toHaveBeenCalled();
    }
  });

  it('resolves Revnet roles against the actual REVOwner, never taking operator-granted or indexed flags as authority', async () => {
    const deps = setup([row(owner, 1, 13, [1]), row(operator, 1, 13, [2], {operator: bot, isRevnetOperator: true})], {
      isRevOwner: (_, account) => account === owner,
      isLiveRevnetOperator: vi.fn(async (_, __, candidate) => candidate === operator),
    });
    const result = await fetchPermissionOperators(deployments, deps);
    expect(result.operators.map(g => [g.operator, g.revnetOperatorChains])).toEqual([[operator, [1]]]);
    expect(deps.isLiveRevnetOperator.mock.calls).toEqual([[1, 13, operator]]);
  });

  it('keeps the owner on the public card and offers an edit only for the verified grant', async () => {
    const el = (tag, name = '') => Object.assign(document.createElement(tag), {className: name});
    const deps = { ...setup([row(previous, 1, 13, [1], {operator: bot}), row(owner, 8453, 45, [24])]),
      deployments, el, skel: () => el('span'), addressNode: a => document.createTextNode(a === bot ? 'splitsbankrbot.eth' : a),
      chainLogo: () => el('span'), chainNameOf: String, openSetPermissionsModal: vi.fn(), permissionLabel: String, permissionDesc: String,
      permissionIdsOnChain: (g, cid) => g.byChain[cid], truncAddr: String };
    const card = renderPermissionsCard({}, deps);
    await vi.waitFor(() => expect(card.textContent).toContain('Project owner'));
    expect(card.textContent).toContain(owner);
    expect(card.textContent).not.toContain('splitsbankrbot.eth');
    expect(card.textContent).toContain(operator);
    const edit = Array.from(card.querySelectorAll('button')).filter(b => b.textContent === 'Edit permissions');
    expect(edit).toHaveLength(1); edit[0].click();
    expect(deps.openSetPermissionsModal).toHaveBeenCalledWith({}, expect.objectContaining({account: owner, operator, chains: [8453]}));
  });
});
