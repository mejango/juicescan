import { describe, expect, it } from 'vitest';
import { activityQuery, parseActivityLink } from '../src/juicescan-share.js';
import { activityRowProject, activityShareText, renderActivityRow } from '../src/discover.js';

const TX = '0x800fdd1fc97642daecbe56280bb18ea551fb96a5596945b561db47eb19ba5527';
const project = { name: 'Banny Network', id: 4, chainId: 8453, tokenSymbol: 'BAN' };

describe('activity links', () => {
  it('round-trips a row link and refuses anything else', () => {
    const query = activityQuery(8453, TX.toUpperCase().replace('0X', '0x'));
    expect(query).toBe('activity=8453:' + TX);
    expect(parseActivityLink(new URLSearchParams(query))).toEqual({ chainId: 8453, txHash: TX });
    for (const bad of ['', '8453', '0:' + TX, '8453:' + TX.slice(0, -1), '8453:' + TX + 'x', 'x:' + TX]) {
      expect(parseActivityLink(new URLSearchParams({ activity: bad }))).toBeNull();
    }
  });
});

describe('activity share text', () => {
  it('leads a purchase with the bought item and what was paid', () => {
    const row = { type: 'pay', direction: 'in', baseAmount: '0.01 ETH', action: 'paid into BAN',
      actionParts: ['paid into BAN', { text: 'minted item #2', nft: { tierId: 2 } }, { text: 'minted item #3', nft: { tierId: 3 } }] };
    expect(activityShareText(row, 'payer.eth', 'Hat')).toMatchObject({ lead: 'Bought', name: 'Hat and 1 more', title: 'Bought Hat and 1 more', by: 'By payer.eth for 0.01 ETH' });
    expect(activityShareText(row, 'payer.eth').title).toBe('Bought Item 2 and 1 more');
  });

  it('titles anything else as its title slot reads', () => {
    expect(activityShareText({ type: 'pay', direction: 'in', baseAmount: '0.01 ETH' }, 'payer.eth')).toMatchObject({ lead: '', name: '0.01 ETH in', title: '0.01 ETH in', by: 'By payer.eth' });
    expect(activityShareText({ type: 'signal', tag: 'signaled support' }, 'fan.eth')).toMatchObject({ title: 'Signaled support', by: 'By fan.eth' });
    expect(activityShareText({ type: 'deploy_erc20', action: 'deployed the BAN token' }).title).toBe('Deployed the BAN token');
  });

  it('offers a share link only on the project page', () => {
    const row = { type: 'pay', direction: 'in', baseAmount: '0.01 ETH', chainId: 8453, txHash: TX, timestamp: 1, account: '0x' + '1'.repeat(40), action: 'paid into BAN', pay: {} };
    expect(renderActivityRow(row, project).querySelector('.activity-share')).toBeNull();
    const share = renderActivityRow(row, project, { share: true }).querySelector('.activity-share');
    expect(share.getAttribute('aria-label')).toBe('Share 0.01 ETH in');
    expect(share.querySelector('svg')).not.toBeNull();
  });

  it('resolves peer-chain activity rows against that chain and its linked project ID', () => {
    const multi = { ...project, idByChain: { 8453: 4, 1: 13 } };
    expect(activityRowProject({ chainId: 1 }, multi)).toMatchObject({ chainId: 1, id: 13 });
    expect(activityRowProject({ chainId: 8453 }, multi)).toBe(multi);
    expect(activityRowProject({ chainId: 10 }, multi)).toBeNull();
  });
});
