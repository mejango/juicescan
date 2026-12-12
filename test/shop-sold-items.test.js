import { expect, it } from 'vitest';
import { soldItems } from '../src/discover.js';

const buy = (tierId, beneficiary) => ({ tierId, beneficiary, _chainId: 1 });

it('groups sales by item, best sellers first, each with its buyers and how many they bought', () => {
  const rows = soldItems(
    [buy(2, '0xA'), buy(1, '0xB'), buy(1, '0xb'), buy(1, '0xC'), buy(2, '0xD'), buy(3, '0xE')],
    { 1: 'Believe In Something', 2: 'Reporting For Duty', 3: 'Relax' },
  );
  expect(rows.map((row) => [row.label, row.sold, row.buyers.map((b) => [b.address.toLowerCase(), b.count])])).toEqual([
    ['Believe In Something', 3, [['0xb', 2], ['0xc', 1]]],
    ['Reporting For Duty', 2, [['0xa', 1], ['0xd', 1]]],
    ['Relax', 1, [['0xe', 1]]],
  ]);
});
