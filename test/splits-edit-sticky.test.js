// The split editor's Sticky option: the row sends the chain's distributor as the hook, the Sticky token as the
// beneficiary and the holders' group as the project id, and reopens a stored Sticky split the same way.
import { describe, expect, it } from 'vitest';
import { addSplitRecipientRow, buildSplitsEditPayload, resolveSplitsEditByChain } from '../src/discover.js';

const DISTRIBUTOR = '0x489d011dc34983eb2e219a5010806caa418cb46b';
const TOKEN = '0x1111111111111111111111111111111111111111';
const CHAINS = [{ id: 1, name: 'Ethereum' }, { id: 8453, name: 'Base' }];

function editor(extra) {
  const box = document.createElement('div'), rows = [];
  addSplitRecipientRow(box, rows, Object.assign({ sym: 'TKN', projectSymbol: 'TKN', projectId: 7, chainId: 1, chains: CHAINS, allowSticky: true, onChange() {} }, extra));
  return { box, rows };
}
function choose(select, value) { select.value = value; select.dispatchEvent(new Event('change')); }
function type(input, value) { input.value = value; input.dispatchEvent(new Event('input')); }
const hookOf = (hook, chainId) => (typeof hook === 'function' ? hook(chainId) : hook);

describe('Sticky in the split editor', () => {
  it('rejects a zero custom hook in the editor and on an individually selected chain', async () => {
    const { box, rows } = editor({ allowSticky: false });
    choose(box.querySelector('select'), 'hook');
    type(rows[0].pct, '100');
    const hookInput = box.querySelector('[placeholder*="split hook address"]');
    const zero = '0x' + '0'.repeat(40);
    type(hookInput, zero);
    expect(buildSplitsEditPayload(rows).error).toMatch(/hook.*nonzero/);
    type(hookInput, TOKEN);
    box.querySelector('.operator-chain-address-toggle').click();
    const addresses = box.querySelectorAll('.operator-chain-address-input');
    type(addresses[0], TOKEN); type(addresses[1], zero);
    const { splits } = buildSplitsEditPayload(rows);
    await expect(resolveSplitsEditByChain(splits, CHAINS, 1)).rejects.toThrow(/hook.*nonzero/);
  });

  it('requires a nonzero project-pay beneficiary, and keeps project balance additions available', () => {
    const { box, rows } = editor({ allowProjectBalanceMode: true, prefill: { projectId: 7, beneficiary: TOKEN, pct: 100 } });
    const beneficiary = [...box.querySelectorAll('.splits-edit-recipbox input')].at(-1);
    type(beneficiary, '0x' + '0'.repeat(40));
    expect(buildSplitsEditPayload(rows).error).toMatch(/receives the project tokens/);
    const route = [...box.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'balance'));
    choose(route, 'balance');
    expect(buildSplitsEditPayload(rows).splits[0]).toMatchObject({ projectId: 7n, preferAddToBalance: true });
  });

  it('lists Distribution caller last and says who can send the distribution', () => {
    const SENDER = 'Goes to whoever sends this distribution';
    const hint = (extra) => {
      const { box } = editor(extra);
      expect([...box.querySelector('.create-split-typesel').options].map((o) => o.textContent)).toEqual(['Address', 'Project', 'Hook', 'Distribution caller']);
      choose(box.querySelector('.create-split-typesel'), 'caller');
      return [...box.querySelectorAll('.splits-edit-hint')].find((node) => node.style.display !== 'none' && node.textContent.startsWith(SENDER)).textContent;
    };
    expect(hint()).toBe(SENDER + ' permissionlessly'); // reserved group
    expect(hint({ allowProjectBalanceMode: true, ownerMustSendPayouts: false })).toBe(SENDER + ' permissionlessly');
    expect(hint({ allowProjectBalanceMode: true, ownerMustSendPayouts: true })).toBe(SENDER + ' with payout permission');
    expect(hint({ allowProjectBalanceMode: true })).toBe(SENDER); // payout rule not read
  });

  it('sends the distributor, the Sticky token and the group', () => {
    const { box, rows } = editor();
    choose(box.querySelector('select'), 'hook');
    const kinds = box.querySelector('.create-split-subsel');
    expect([...kinds.options].map((o) => o.textContent)).toEqual(['Sticky', 'Custom']);
    choose(kinds, 'sticky');
    type(rows[0].pct, '100');
    type(box.querySelector('[aria-label="Sticky token"]'), TOKEN);
    let out = buildSplitsEditPayload(rows);
    expect(out.splits[0]).toMatchObject({ projectId: 0n, beneficiary: TOKEN, preferAddToBalance: false });
    expect(hookOf(out.splits[0].hook, 8453)).toBe(DISTRIBUTOR);

    const group = [...box.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'tenure'));
    choose(group, 'tenure');
    expect(buildSplitsEditPayload(rows).error).toMatch(/Enter the minimum weeks/);
    type(box.querySelector('[aria-label="Minimum weeks"]'), '4');
    expect(buildSplitsEditPayload(rows).splits[0].projectId).toBe(4000n);
    const max = box.querySelector('.splits-edit-lockcheck input'); max.checked = true; max.dispatchEvent(new Event('change'));
    type(box.querySelector('[aria-label="Maximum weeks"]'), '2');
    expect(buildSplitsEditPayload(rows).error).toMatch(/Maximum weeks can't be less/);
    type(box.querySelector('[aria-label="Maximum weeks"]'), '52');
    expect(buildSplitsEditPayload(rows).splits[0].projectId).toBe(4052n);
  });

  it('reopens a stored Sticky split with its token and weeks', () => {
    const orig = { hook: DISTRIBUTOR, beneficiary: TOKEN, projectId: 4052n, percent: 1000000000, preferAddToBalance: false, lockedUntil: 0 };
    const { box, rows } = editor({ prefill: { projectId: orig.projectId, beneficiary: TOKEN, pct: 100, orig } });
    expect(box.querySelector('.create-split-subsel').value).toBe('sticky');
    expect(box.querySelector('[aria-label="Sticky token"]').value).toBe(TOKEN);
    expect(box.querySelector('[aria-label="Minimum weeks"]').value).toBe('4');
    expect(box.querySelector('[aria-label="Maximum weeks"]').value).toBe('52');
    const out = buildSplitsEditPayload(rows);
    expect(out.splits[0]).toMatchObject({ projectId: 4052n, beneficiary: TOKEN });
    expect(hookOf(out.splits[0].hook, 1)).toBe(DISTRIBUTOR);
  });

  it('keeps the group on every chain, never looking it up as a project', async () => {
    const lookups = [];
    const resolve = async (projectId) => { lookups.push(projectId); return { byChain: { 1: projectId, 8453: 8000 } }; };
    const sticky = { hook: DISTRIBUTOR, beneficiary: TOKEN, projectId: 4052n, percent: 1 };
    const project = { hook: '0x0000000000000000000000000000000000000000', beneficiary: TOKEN, projectId: 4052n, percent: 1 };
    const out = await resolveSplitsEditByChain([sticky, project], CHAINS, 1, resolve);
    expect(out[8453].map((split) => split.projectId)).toEqual([4052n, 8000n]);
    expect(lookups).toEqual([4052]);
    // A hook that is Sticky on one chain only: its other chain still gets the looked-up project.
    const mixed = { hook: Object.assign((chainId) => (chainId === 1 ? DISTRIBUTOR : '0x00000000000000000000000000000000000000cc'), { _chainValue: true }), beneficiary: TOKEN, projectId: 4052n, percent: 1 };
    const mixedOut = await resolveSplitsEditByChain([mixed], CHAINS, 1, resolve);
    expect(mixedOut[8453][0]).toMatchObject({ projectId: 8000n, hook: '0x00000000000000000000000000000000000000cc' });
  });

  it('refuses a maximum that is switched on but zero', () => {
    const { box, rows } = editor();
    choose(box.querySelector('select'), 'hook'); choose(box.querySelector('.create-split-subsel'), 'sticky');
    type(rows[0].pct, '100'); type(box.querySelector('[aria-label="Sticky token"]'), TOKEN);
    choose([...box.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'tenure')), 'tenure');
    type(box.querySelector('[aria-label="Minimum weeks"]'), '4');
    const max = box.querySelector('.splits-edit-lockcheck input'); max.checked = true; max.dispatchEvent(new Event('change'));
    expect(buildSplitsEditPayload(rows).error).toMatch(/Enter the maximum weeks/);
    type(box.querySelector('[aria-label="Maximum weeks"]'), '0');
    expect(buildSplitsEditPayload(rows).error).toMatch(/at least 1/);
  });

  it('does not offer Sticky where the editor did not ask for it', () => {
    const { box } = editor({ allowSticky: false });
    choose(box.querySelector('select'), 'hook');
    expect(box.querySelector('.create-split-subsel')).toBe(null);
  });
});
