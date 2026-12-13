import { describe, expect, it } from 'vitest';
import { activityRowFromEvent, isProjectFeedActivityRow, noteReviewRow } from '../src/discover.js';

const fan = '0xabc0000000000000000000000000000000000abc';
const signalEvent = {
  chainId: 42161, txHash: '0xaa', timestamp: 1700000000, from: fan,
  payEvent: { amount: '0', amountUsd: '0', newlyIssuedTokenCount: '0', beneficiary: fan, memo: 'gm ipfs://QmPX5L9UmMFBYBkc2mFXA93gMsNWFQnzJJPxea9usvENcq', timestamp: 1700000000, txHash: '0xaa' },
};

describe('signals', () => {
  it('reads a payment of nothing as a signal with its note, never an amount paid', () => {
    const row = activityRowFromEvent(signalEvent, { chainId: 42161, tokenSymbol: 'REV' });
    expect(row).toMatchObject({ type: 'signal', tag: 'signaled support', action: 'signaled support', account: fan });
    expect(row.baseAmount).toBeUndefined();
    expect(row.direction).toBeUndefined();
    expect(isProjectFeedActivityRow(row)).toBe(true);
  });

  it('reviews a note by its words and picture, not the link the memo carries', () => {
    const row = noteReviewRow(signalEvent.payEvent.memo, 'blob:local');
    expect(row[0]).toBe('Note');
    expect(row[1]).toBe('gm');
    expect(row[2]().querySelector('img').getAttribute('src')).toBe('blob:local');
    expect(noteReviewRow('gm')).toEqual(['Note', 'gm']);
    expect(noteReviewRow('')).toBeNull();
  });
});
