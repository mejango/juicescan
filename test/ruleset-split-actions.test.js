import { expect, it, vi } from 'vitest';
import { renderEditsCard, renderRulesetsFundsSection } from '../src/discover.js';

vi.mock('../src/component-base.js', async original => ({
  ...await original(),
  createPublicClientForChain: () => ({
    readContract: async ({ functionName }) => {
      if (functionName === 'splitsOf') return [];
      throw new Error('Unavailable in this fixture');
    },
  }),
}));

it.each([0, 1, 10000])('uses the current reserved rate (%i) for both entry points with an empty split group', async reservedPercent => {
  const project = {
    chainId: 1, id: 13, owner: '0x1111111111111111111111111111111111111111',
    ruleset: { id: 1n, cycleNumber: 1, start: 1, duration: 0, weight: 1n },
    metadata: { reservedPercent },
    reservedSplits: [],
  };
  const owner = renderEditsCard(project);
  const rules = renderRulesetsFundsSection(project);
  await vi.waitFor(() => expect(rules.querySelector('.splits-empty-note')?.textContent).toContain('No reserved recipients'));
  const footer = rules.querySelector('.splits-empty-note').parentElement.nextElementSibling;
  expect(footer.matches('.rf-split-edit')).toBe(reservedPercent > 0);
  expect([...owner.querySelectorAll('button')].some(button => button.textContent === 'Edit reserved splits')).toBe(reservedPercent > 0);
  expect([...rules.querySelectorAll('.rf-section')].find(el => el.textContent === 'EXTENSION')
    .parentElement.textContent).toMatch(/Cash outs use total surplus.*Use data hook for payments.*Use data hook for cash outs.*Data hook/s);
});
