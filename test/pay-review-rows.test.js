// The pay review reads in plain rows, and shows the project's payment notice before the payer agrees.
import { describe, it, expect } from 'vitest';
import { renderFriendlySummary } from '../src/component-base.js';
import { payReviewRows, renderPayReviewItems, renderPayReviewNotice, payNoticeView, renderPayNoticeNote, PAYMENTS_PAUSED_MESSAGE } from '../src/discover.js';

const base = { amount: '1 ETH', chain: 'Base', minimum: '990 TKN', beneficiary: '0x' + '11'.repeat(20), memo: '' };
describe('pay review rows', () => {
  it('lists Send, On, the minimum and the beneficiary for a payment', () => {
    expect(payReviewRows(base)).toEqual([['Send', '1 ETH'], ['On', 'Base'], ['You get at least', '990 TKN'], ['Beneficiary', base.beneficiary]]);
  });
  it('shows the note, and the project notice in its own box instead of a row', () => {
    const rows = payReviewRows({ ...base, memo: ' gm ', notice: ' Refunds are not offered. ' });
    expect(rows).toContainEqual(['Note', 'gm']);
    expect(rows.map(r => r[0])).not.toContain('Project notice');
    const box = renderPayReviewNotice(' Refunds are not offered. ');
    expect(box.querySelector('figcaption').textContent).toBe('Project notice');
    expect(box.querySelector('blockquote').textContent).toBe('Refunds are not offered.');
    expect(renderPayReviewNotice('  ')).toBeNull();
  });
  it('repeats a failed market quote in the review', () => {
    expect(payReviewRows({ ...base, quoteFailed: true }).map(r => r[0])).toContain('Quote');
  });
  it('add to balance has no minimum or beneficiary', () => {
    const rows = payReviewRows({ ...base, addBalance: true, lands: '≈ 1 USDC after swap' });
    expect(rows.map(r => r[0])).toEqual(['Send', 'On', 'Lands']);
  });
  it('draws each bought item beside its artwork under what the payer gets, with no row of its own', () => {
    const items = [{ id: 3, qty: 2, name: 'Astronaut Head', image: 'https://example.com/a.png' }, { id: 4, qty: 1, name: 'Hat' }];
    const rows = payReviewRows({ ...base, items: '2 Astronaut Head, 1 Hat', itemsView: () => renderPayReviewItems(items) });
    expect(rows.map(r => r[0])).toEqual(['Send', 'On', 'You get at least', 'Beneficiary']);
    expect(rows[2][1]).toBe('990 TKN');
    const value = renderFriendlySummary({ rows: [rows[2]] }).querySelector('.tx-decoded-argval');
    expect(value.firstChild.firstChild.textContent).toBe('990 TKN');
    const lines = value.querySelectorAll('.pay-review-item');
    expect(Array.from(lines, l => l.textContent)).toEqual(['2 Astronaut Head', '#41 Hat']);
    expect(lines[0].querySelector('img')).not.toBeNull();
    expect(lines[1].querySelector('img')).toBeNull();
  });
  it('keeps an Items row when no tokens are issued', () => {
    expect(payReviewRows({ ...base, addBalance: true, items: '1 Hat' })).toContainEqual(['Items', '1 Hat']);
  });
  it('words a pause the same as juicebox.money', () => {
    expect(PAYMENTS_PAUSED_MESSAGE).toBe('Payments are paused under the current rules.');
  });
});

describe('the payment notice a payer is shown', () => {
  it('is the paid chain’s own, with the chains that read differently listed in display order', () => {
    const notices = { 10: 'Optimism terms', 1: 'Terms', 8453: 'Terms', 42161: '' };
    expect(payNoticeView(8453, notices)).toEqual({
      notice: 'Terms', failed: false,
      others: [{ chainId: 42161, notice: '' }, { chainId: 10, notice: 'Optimism terms' }],
    });
    expect(payNoticeView(10, notices).notice).toBe('Optimism terms');
  });

  it('says a failed read failed, and never lists an unread chain as different', () => {
    expect(payNoticeView(1, { 1: null, 10: 'Terms' })).toEqual({ notice: '', failed: true, others: [] });
    expect(payNoticeView(1, { 10: 'Terms' }).failed).toBe(true);
    expect(payNoticeView(10, { 1: null, 10: 'Terms' })).toEqual({ notice: 'Terms', failed: false, others: [] });
  });

  it('draws a toggle for other versions, and a retry that shows the notice once it loads', async () => {
    const differs = renderPayNoticeNote(payNoticeView(1, { 1: 'Terms', 10: 'Other terms' }), () => Promise.reject());
    expect(differs.querySelector('summary').textContent).toMatch(/^The notice differs on /);
    expect(differs.querySelector('.pay-notice-text').textContent).toBe('Other terms');

    const failed = renderPayNoticeNote(payNoticeView(1, { 1: null }), () => Promise.resolve({ ...payNoticeView(1, { 1: 'Terms' }), retried: true }));
    expect(failed.textContent).toContain('could not be loaded');
    failed.querySelector('button').click();
    await Promise.resolve(); await Promise.resolve();
    expect(failed.textContent).toBe('Project notice: Terms');

    expect(renderPayNoticeNote(payNoticeView(1, { 1: 'Terms', 10: 'Terms' }), () => Promise.reject()).textContent).toBe('');
  });
});
