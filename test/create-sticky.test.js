// A Sticky recipient in the launch and queue forms: a hook row on the distributor whose address is the Sticky
// token and whose project id is the holders' group.
import { describe, expect, it } from 'vitest';
import { __test, stickyRecipientsProblem } from '../src/create-flow.js';

const { appendRecipientPicker, recipientIssue, splitState } = __test;
const DISTRIBUTOR = '0x489d011dc34983eb2e219a5010806caa418cb46b';
const TOKEN = '0x1111111111111111111111111111111111111111';

function picker(rec, opts) {
  const host = document.createElement('div');
  const draw = () => { host.textContent = ''; appendRecipientPicker(host, rec, draw, Object.assign({ state: { chainIds: [1, 8453], perChain: {}, _pcOpen: {} } }, opts)); };
  draw();
  return host;
}
function choose(select, value) { select.value = value; select.dispatchEvent(new Event('change')); }
function type(input, value) { input.value = value; input.dispatchEvent(new Event('input')); }
const subSelect = (host) => host.querySelector('.create-split-subsel');
const stateWith = (projectType, reserved, payouts) => ({
  projectType, chainIds: [1], stages: [{ tokenMode: 'custom', reservedRecipients: reserved || [], payoutRecipients: payouts || [], autoIssuances: [] }],
});

describe('Sticky in the recipient picker', () => {
  it('offers Sticky beside Custom for a payout and beside Fund market for reserved tokens', () => {
    expect([...subSelect(picker({ type: 'customhook' }, { isPayout: true })).options].map((o) => o.textContent)).toEqual(['Sticky', 'Custom']);
    expect([...subSelect(picker({ type: 'lphook' }, { allowFundMarket: true, isReserved: true })).options].map((o) => o.textContent)).toEqual(['Fund market', 'Sticky', 'Custom']);
  });

  it('writes the distributor, the token and the group the fields ask for', () => {
    const rec = { type: 'customhook', hookAddress: '0x2222222222222222222222222222222222222222', address: TOKEN, projectId: 9, percent: 10 };
    const host = picker(rec, { isPayout: true });
    choose(subSelect(host), 'sticky');
    // Entering Sticky drops what the row meant as a custom hook.
    expect(rec).toMatchObject({ type: 'customhook', hookAddress: DISTRIBUTOR, address: '', projectId: 0 });
    type(host.querySelector('[aria-label="Sticky token"]'), TOKEN);
    choose(host.querySelector('[aria-label="Sticky holders"]'), 'tenure');
    expect(rec.stickyError).toBe('Enter the minimum weeks');
    type(host.querySelector('[aria-label="Minimum weeks"]'), '4');
    expect(rec).toMatchObject({ projectId: 4000, stickyError: '' });
    const max = host.querySelector('input[type="checkbox"]'); max.checked = true; max.dispatchEvent(new Event('change'));
    type(host.querySelector('[aria-label="Maximum weeks"]'), '2');
    // A refused entry keeps the last group and blocks the launch, never becomes another group.
    expect(rec.projectId).toBe(4000);
    expect(rec.stickyError).toBe('Maximum weeks can\'t be less than minimum weeks.');
    type(host.querySelector('[aria-label="Maximum weeks"]'), '52');
    expect(rec).toMatchObject({ projectId: 4052, stickyError: '' });
    expect(splitState(rec, 100000000, null, 1, null, false)).toMatchObject({ hook: DISTRIBUTOR, beneficiary: TOKEN, projectId: 4052, preferAddToBalance: false });
    // Leaving Sticky starts a clean custom hook.
    choose(subSelect(host), 'custom');
    expect(rec).toMatchObject({ type: 'customhook', hookAddress: '', address: '', projectId: 0 });
  });

  it('refuses a maximum of zero, which would otherwise send no maximum', () => {
    const rec = { type: 'customhook', hookAddress: DISTRIBUTOR, address: TOKEN, projectId: 4000, percent: 10 };
    const host = picker(rec, { isPayout: true });
    const max = host.querySelector('input[type="checkbox"]'); max.checked = true; max.dispatchEvent(new Event('change'));
    expect(rec.stickyError).toBe('Enter the maximum weeks');
    type(host.querySelector('[aria-label="Maximum weeks"]'), '0');
    expect(rec.stickyError).toBe('Maximum weeks must be at least 1.');
  });

  it('never shows weeks the row no longer holds after its type was switched', () => {
    const rec = { type: 'customhook', hookAddress: DISTRIBUTOR, address: TOKEN, projectId: 4052, percent: 10 };
    const host = picker(rec, { isPayout: true });
    type(host.querySelector('[aria-label="Minimum weeks"]'), '5');
    expect(rec.projectId).toBe(5052);
    choose(host.querySelector('.create-split-typesel'), 'project');
    expect(rec.stickyWeeks).toBeUndefined();
    // A row whose group changed behind the typed fields opens from the group it holds.
    const stale = { type: 'customhook', hookAddress: DISTRIBUTOR, address: TOKEN, projectId: 8000, stickyWeeks: { tenure: true, min: '4', max: '52', hasMax: true } };
    const reopened = picker(stale, { isPayout: true });
    expect(reopened.querySelector('[aria-label="Minimum weeks"]').value).toBe('8');
    expect(reopened.querySelector('[aria-label="Maximum weeks"]')).toBe(null);
  });

  it('offers no per-chain project ids on a distributor row left in Custom by per-chain addresses', () => {
    const state = { chainIds: [1, 8453], perChain: {}, _pcOpen: { 'p:0:0': true, 'ppid:0:0': true } };
    const keys = { state, isPayout: true, perChainKey: 'p:0:0', pidKey: 'ppid:0:0' };
    const other = picker({ type: 'customhook', hookAddress: TOKEN, address: TOKEN, projectId: 4052 }, keys);
    const fields = (host) => host.querySelectorAll('.create-split-idcol input').length;
    expect(subSelect(other).value).toBe('custom');
    const distributor = picker({ type: 'customhook', hookAddress: DISTRIBUTOR, address: TOKEN, projectId: 4052 }, keys);
    expect(subSelect(distributor).value).toBe('custom');
    // The other hook shows an id per chain; the distributor row shows the one group it sends.
    expect(fields(other)).toBeGreaterThan(1);
    expect(fields(distributor)).toBe(1);
  });

  it('opens a stored Sticky split as Sticky, with its group', () => {
    const host = picker({ type: 'customhook', hookAddress: DISTRIBUTOR, address: TOKEN, projectId: 4052, percent: 10 }, { isPayout: true });
    expect(subSelect(host).value).toBe('sticky');
    expect(host.querySelector('[aria-label="Minimum weeks"]').value).toBe('4');
    expect(host.querySelector('[aria-label="Maximum weeks"]').value).toBe('52');
  });
});

describe('Sticky launch checks', () => {
  const sticky = (extra) => Object.assign({ type: 'customhook', hookAddress: DISTRIBUTOR, address: TOKEN, projectId: 0, percent: 10 }, extra);
  it('blocks reserved tokens to Sticky holders on a new project, which has no ERC-20 at launch', () => {
    expect(recipientIssue(stateWith('project', [sticky()]))).toMatch(/only once this project has an ERC-20/);
    expect(recipientIssue(stateWith('revnet', [sticky()]))).toBe(null);
    expect(recipientIssue(stateWith('project', [], [sticky()]))).toBe(null);
  });
  it('blocks a row with no token or with refused weeks', () => {
    expect(recipientIssue(stateWith('revnet', [sticky({ address: '' })]))).toMatch(/Sticky token/);
    expect(recipientIssue(stateWith('revnet', [sticky({ stickyError: 'Enter whole weeks' })]))).toMatch(/Enter whole weeks/);
  });
  it('never encodes a row whose weeks were refused, whenever the encoder runs', () => {
    expect(() => splitState(sticky({ projectId: 4052, stickyError: 'Enter whole weeks' }), 1, null, 1, null, false)).toThrow('A split to Sticky holders is not ready: Enter whole weeks');
  });
  it('encodes the group the row shows, whatever per-chain project id its slot still holds', () => {
    expect(splitState(sticky({ projectId: 4000 }), 1, null, 1, 8000, false).projectId).toBe(4000);
    // Another hook keeps its per-chain project id.
    expect(splitState(sticky({ hookAddress: TOKEN, projectId: 4000 }), 1, null, 1, 8000, false).projectId).toBe(8000);
  });
  it('reads nothing when no row is Sticky', async () => {
    expect(await stickyRecipientsProblem(stateWith('project', [{ type: 'wallet', address: TOKEN, percent: 10 }]), [1], () => [])).toBe(null);
  });
});

describe('Distribution caller in the recipient picker', () => {
  const SENDER = 'Goes to whoever sends this distribution';
  const hint = (host) => host.querySelector('.create-split-lphint').textContent;
  it('comes last and says who can send the distribution', () => {
    const reserved = picker({ type: 'caller' }, { isReserved: true });
    expect([...reserved.querySelector('.create-split-typesel').options].map((o) => o.textContent)).toEqual(['Address', 'Project', 'Hook', 'Distribution caller']);
    expect(hint(reserved)).toBe(SENDER + ' permissionlessly');
    expect(hint(picker({ type: 'caller' }, { isPayout: true, ownerMustSendPayouts: false }))).toBe(SENDER + ' permissionlessly');
    expect(hint(picker({ type: 'caller' }, { isPayout: true, ownerMustSendPayouts: true }))).toBe(SENDER + ' with payout permission');
    // A payout whose rule is not known claims neither.
    expect(hint(picker({ type: 'caller' }, { isPayout: true }))).toBe(SENDER);
  });
  it('reads the payout rule from the stage, for percent, fixed and per-token payouts', () => {
    const { payoutRow, payoutKindRow } = __test;
    const rec = () => ({ type: 'caller', address: '', percent: 100, amountEth: '1' });
    const stage = (owner) => ({ ownerMustSendPayouts: owner, payoutRecipients: [], payoutByKind: {} });
    const kind = { key: 'eth', symbol: 'ETH' };
    [[false, SENDER + ' permissionlessly'], [true, SENDER + ' with payout permission']].forEach(([owner, text]) => {
      expect(hint(payoutRow(stage(owner), rec(), 0, 'percent', () => {}, null))).toBe(text);
      expect(hint(payoutKindRow({ mode: 'unlimited', recipients: [] }, kind, rec(), 0, () => {}, null, stage(owner)))).toBe(text);
      expect(hint(payoutKindRow({ mode: 'limited', recipients: [] }, kind, rec(), 0, () => {}, null, stage(owner)))).toBe(text);
    });
  });
});

it('requires an address when a per-chain caller override is switched to a wallet', () => {
  const rec = { type: 'caller', address: '', percent: 100 };
  const state = stateWith('project', [rec]);
  state.chainIds = [1, 8453]; state.perChain = {}; state._pcOpen = { 'r:0:0': true };
  const host = picker(rec, { isReserved: true, state, perChainKey: 'r:0:0' });
  const override = host.querySelector('select[aria-label$=" split recipient"]');
  expect(override.value).toBe('caller');
  choose(override, 'wallet');
  expect(recipientIssue(state)).toMatch(/no valid recipient address/);
  const field = override.parentNode.querySelector('input');
  type(field, TOKEN); expect(recipientIssue(state)).toBeNull();
  type(field, '0x' + '0'.repeat(40)); expect(recipientIssue(state)).toMatch(/no valid recipient address/);
  choose(override, 'caller'); expect(recipientIssue(state)).toBeNull();
});
