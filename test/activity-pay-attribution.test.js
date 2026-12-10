// Who paid and who got the tokens, on a payment's activity row. The indexer's `from` is the transaction's
// sender. The caller, payout and fee markers distinguish a direct payer from the route used.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/component-base.js', async original => ({
  ...await original(),
  createPublicClientForChain: () => ({
    getEnsName: async () => null,
  }),
}));

import {
  activityRowFromEvent, mergeSameTxActivityRows, projectFeedRowsFromEvents, renderActivityRow, BENDYSTRAW_ACTIVITY_ITEM_FIELDS,
} from '../src/discover.js';
import { getAddress } from '../src/abi-registry.js';

const BASE = 8453;
const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
const RELAYER = '0x3333333333333333333333333333333333333333';
const CAROL = '0x4444444444444444444444444444444444444444';
const ROUTER = getAddress('JBRouterTerminalRegistry', BASE);
const TX = '0x' + 'ab'.repeat(32);
const ETH = '0x000000000000000000000000000000000000eeee';
const project = { chainId: BASE, tokenSymbol: 'ART', tokenAddress: '0x44c4516768e47cd97cff2561b81a74699f23f8ec', _flowToken: { symbol: 'ETH', decimals: 18 } };
const short = address => address.slice(0, 6) + '...' + address.slice(-4);

function payEvent(pay, event) {
  return {
    chainId: BASE, projectId: 7, txHash: TX, timestamp: 1, from: ALICE, ...event,
    payEvent: {
      amount: '4000000000000000', amountUsd: null, token: ETH, decimals: 18, tokenSymbol: 'ETH',
      beneficiary: ALICE, caller: ALICE, from: ALICE, newlyIssuedTokenCount: '1000000000000000000',
      memo: '', txHash: TX, timestamp: 1, ...pay,
    },
  };
}
function actorOf(event) {
  const row = renderActivityRow(activityRowFromEvent(event, project), project);
  return { row, line: row.querySelector('.activity-actor') };
}
function hrefs(line) { return [...line.querySelectorAll('a')].map(a => a.getAttribute('href')); }

describe('payment attribution on an activity row', () => {
  it('asks the indexer for the caller and the internal-payment marks', () => {
    expect(BENDYSTRAW_ACTIVITY_ITEM_FIELDS).toMatch(/payEvent \{[^}]*\bcaller feeFromProject distributionFromProjectId\b[^}]*\}/);
  });

  it('reads "Paid by Alice" when the payer got the tokens', () => {
    const { line } = actorOf(payEvent());
    expect(line.textContent).toBe('Paid by ' + short(ALICE));
    expect(hrefs(line)).toEqual(['#account/' + ALICE]);
  });

  it('reads "Paid by Alice, tokens to Bob" with a comma and a link for each', () => {
    const { line, row } = actorOf(payEvent({ beneficiary: BOB }));
    expect(line.textContent).toBe('Paid by ' + short(ALICE) + ', tokens to ' + short(BOB));
    expect(hrefs(line)).toEqual(['#account/' + ALICE, '#account/' + BOB]);
    // The transaction link is still there.
    expect(row.querySelector('.activity-side a')).not.toBeNull();
  });

  it('reads "Via Juicebox Router, tokens to Bob" for a routed payment and names no funder', () => {
    const { line } = actorOf(payEvent({ caller: ROUTER, beneficiary: BOB }));
    expect(line.textContent).toBe('Via Juicebox Router, tokens to ' + short(BOB));
    expect(line.textContent).not.toContain(short(ALICE));
    expect(hrefs(line)[0]).toContain(ROUTER);
    expect(hrefs(line)[1]).toBe('#account/' + BOB);
  });

  it('knows a router only on the chain it is deployed on', () => {
    const { line } = actorOf(payEvent({ caller: ROUTER, beneficiary: BOB }, { chainId: 999999 }));
    expect(line.textContent).toBe('Via ' + short(ROUTER) + ', tokens to ' + short(BOB));
  });

  it('identifies the immediate caller as a route when the transaction sender differs', () => {
    const { line } = actorOf(payEvent({ beneficiary: BOB, from: RELAYER }, { from: RELAYER }));
    expect(line.textContent).toBe('Via ' + short(ALICE) + ', tokens to ' + short(BOB));
    expect(line.textContent).not.toContain(short(RELAYER));
  });

  it('keeps an event from before the caller was read safe', () => {
    const { line } = actorOf(payEvent({ caller: undefined, beneficiary: BOB }));
    expect(line.textContent).toBe('Tokens to ' + short(BOB));
    const none = actorOf(payEvent({ caller: undefined, beneficiary: BOB, newlyIssuedTokenCount: '0' })).line;
    expect(none.textContent).toBe('Beneficiary ' + short(BOB));
  });

  it('does not say tokens went to anyone when none were issued', () => {
    const { line } = actorOf(payEvent({ beneficiary: BOB, newlyIssuedTokenCount: '0' }));
    expect(line.textContent).toBe('Paid by ' + short(ALICE) + ', beneficiary ' + short(BOB));
    const routed = actorOf(payEvent({ caller: ROUTER, beneficiary: BOB, newlyIssuedTokenCount: '0' })).line;
    expect(routed.textContent).toBe('Via Juicebox Router, beneficiary ' + short(BOB));
  });

  it('names the project behind a payout or fee, not the account that sent it', () => {
    const { line } = actorOf(payEvent({ beneficiary: BOB, distributionFromProjectId: 3 }));
    expect(line.textContent).toBe('Paid by project #3, tokens to ' + short(BOB));
    expect(hrefs(line)[0]).toMatch(/:3$/);
    expect(actorOf(payEvent({ feeFromProject: '5', newlyIssuedTokenCount: '0' })).line.textContent).toBe('Paid by project #5, beneficiary ' + short(ALICE));
  });

  it('renders malformed and old rows without a name', () => {
    const { line } = actorOf(payEvent({ beneficiary: 'nope', caller: '0x123', from: null, txHash: '0xtx', feeFromProject: true }, { from: null, txHash: '0xtx' }));
    expect(line.textContent).toBe('');
    const old = activityRowFromEvent(payEvent(), project);
    delete old.pay;
    expect(renderActivityRow(old, project).querySelector('.activity-actor').textContent).toBe('');
  });

  it.each([[BOB, BOB], [null, RELAYER], ['0x0000000000000000000000000000000000000000', RELAYER], [null, null]])('attributes the aggregate payout to its initiator', (caller, initiator) => {
    const from = caller || initiator ? RELAYER : null;
    const { row, line } = actorOf({ chainId: BASE, txHash: TX, timestamp: 1, from,
      sendPayoutsEvent: { caller, from, amountPaidOut: '1000000000000000000', token: ETH, decimals: 18, tokenSymbol: 'ETH' } });
    expect(row.querySelector('.activity-amount-value').textContent).toContain('1 ETH');
    if (initiator) {
      expect(line.textContent).toBe('Initiated by ' + short(initiator));
      expect(hrefs(line)).toEqual(['#account/' + initiator]);
    } else expect(line).toBeNull();
  });

  it('leaves other activity as it was', () => {
    const row = activityRowFromEvent({ chainId: BASE, txHash: TX, timestamp: 1, from: ALICE,
      addToBalanceEvent: { amount: '1', amountUsd: null, token: ETH, decimals: 18, tokenSymbol: 'ETH', from: ALICE, txHash: TX, timestamp: 1 } }, project);
    expect(row.pay).toBeUndefined();
    expect(renderActivityRow(row, project).querySelector('.activity-actor').textContent).toMatch(/^from /);
  });
});

describe('payments grouped into one row', () => {
  const tx = { chainId: BASE, projectId: 7, txHash: TX, timestamp: 1, from: ALICE };
  function swap(amount) { return { ...tx, swapEvent: { terminalTokenAmount: '1', projectTokenAmount: amount, from: ALICE, timestamp: 1, txHash: TX } }; }
  function mint(beneficiary, count) { return { ...tx, mintTokensEvent: { beneficiary, beneficiaryTokenCount: count, caller: '0xhook', from: '0xhook', txHash: TX, timestamp: 1 } }; }
  function merged(events) {
    const p = { ...project };
    return mergeSameTxActivityRows(projectFeedRowsFromEvents(events, p), p);
  }

  it('names the buyback\'s token recipient from the remint, not from a zero issuance', () => {
    const rows = merged([
      payEvent({ beneficiary: BOB, newlyIssuedTokenCount: '0' }),
      swap('100000000000000000000'), mint(BOB, '62000000000000000000'),
    ]);
    expect(rows).toHaveLength(1);
    const line = renderActivityRow(rows[0], project).querySelector('.activity-actor');
    expect(line.textContent).toBe('Paid by ' + short(ALICE) + ', tokens to ' + short(BOB));
  });

  it('names one payer for a fan-out only when every payment has it, and keeps who got what', () => {
    const rows = merged([payEvent({ beneficiary: BOB, memo: 'gm' }), payEvent({ beneficiary: CAROL, amount: '6000000000000000', memo: 'gm' })]);
    expect(rows).toHaveLength(1);
    expect(rows[0].pay.payer).toBe(ALICE);
    expect(rows[0].memo).toBe('gm');
    expect(rows[0].baseAmount).toBe('0.01 ETH');
    expect(rows[0].actionParts.map(part => part.lead)).toEqual([BOB, CAROL]);
    const element = renderActivityRow(rows[0], project);
    expect(element.querySelector('.activity-actor').textContent).toBe('Paid by ' + short(ALICE));
    expect(element.querySelectorAll('.activity-bullets li')).toHaveLength(2);
  });

  it('gives a fan-out with different payers and memos to no one', () => {
    const rows = merged([
      payEvent({ beneficiary: BOB, memo: 'from alice' }),
      payEvent({ beneficiary: CAROL, caller: ROUTER, memo: 'from someone else' }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].memo).toBe('');
    const element = renderActivityRow(rows[0], project);
    expect(element.querySelector('.activity-actor').textContent).toBe('');
    expect(element.querySelector('.activity-grouped-memo')).toBeNull();
    expect(element.querySelectorAll('.activity-bullets li')).toHaveLength(2);
  });

  it('never substitutes the sender for a missing token recipient in a fan-out', () => {
    const [row] = merged([payEvent({ beneficiary: null }), payEvent({ beneficiary: BOB })]);
    expect(row.actionParts[0]).toBe('issued 1 ART');
    expect(row.actionParts[1].lead).toBe(BOB);
  });

  it('keeps a payment memo off a creation grouped into the same transaction', () => {
    const [row] = merged([payEvent({ beneficiary: BOB, memo: 'Words from a payer' }),
      { ...tx, projectCreateEvent: { from: CAROL, txHash: TX, timestamp: 1 } }]);
    expect(row.type).toBe('create');
    expect(row.memo).toBe('');
  });

  it('keeps the common intermediary on a routed fan-out', () => {
    const rows = merged([
      payEvent({ beneficiary: BOB, caller: CAROL }),
      payEvent({ beneficiary: ALICE, caller: CAROL, amount: '6000000000000000' }),
    ]);
    expect(renderActivityRow(rows[0], project).querySelector('.activity-actor').textContent).toBe('Via ' + short(CAROL));
  });
});
