import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bendystrawQuery } from '../src/bendystraw-client.js';
import { fetchActivityByTx } from '../src/discover.js';

vi.mock('../src/bendystraw-client.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, bendystrawQuery: vi.fn() };
});

const TX = '0x' + 'cd'.repeat(32);
const PAYER = '0x' + '16'.repeat(20);

describe('a shared row', () => {
  beforeEach(() => { bendystrawQuery.mockReset(); });

  it('reads the project’s events in that one transaction and merges them into one row', async () => {
    bendystrawQuery.mockImplementation((query, vars) => {
      if (query.indexOf('txHash: $txHash') === -1) return Promise.reject(new Error('offline'));
      expect(vars).toMatchObject({ projectId: 62, chainId: 8453, version: 6, txHash: TX });
      return Promise.resolve({ activityEvents: { items: [
        { id: 'a', chainId: 8453, projectId: 62, timestamp: 1, txHash: TX, from: PAYER,
          payEvent: { amount: '0', amountUsd: '0', newlyIssuedTokenCount: '0', beneficiary: PAYER, memo: 'gm', txHash: TX, timestamp: 1 } },
      ], totalCount: 1 } });
    });
    const project = { name: 'Banny Network', id: 4, chainId: 1, idByChain: { 1: 4, 8453: 62 }, chains: [] };
    const rows = await fetchActivityByTx(project, { chainId: 8453, txHash: TX });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'signal', memo: 'gm' });
  });

  it('finds nothing for a chain the project is not on', async () => {
    const rows = await fetchActivityByTx({ id: 4, chainId: 1, chains: [] }, { chainId: 10, txHash: TX });
    expect(rows).toEqual([]);
    expect(bendystrawQuery).not.toHaveBeenCalled();
  });
});
