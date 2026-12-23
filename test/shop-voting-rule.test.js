import { beforeEach, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, zeroAddress, zeroHash } from 'viem';
import { getABI } from '../src/abi-registry.js';
import { renderShopSection } from '../src/discover.js';

const runtime = vi.hoisted(() => ({ query: vi.fn(), receipt: vi.fn() }));
vi.mock('../src/bendystraw-client.js', async original => ({ ...await original(), bendystrawQuery: runtime.query }));
vi.mock('../src/component-base.js', async original => ({
  ...await original(),
  createPublicClientForChain: () => ({ getTransactionReceipt: runtime.receipt, readContract: async () => { throw new Error('Unavailable'); } }),
}));

const hook = '0x' + '11'.repeat(20);
const hash = '0x' + '22'.repeat(32);
const event = getABI('JB721TiersHook', 8453).find(e => e.type === 'event' && e.name === 'AddTier');
function addedTier({ custom, price, tierId = 5n, address = hook }) {
  const flags = { allowOwnerMint: false, useReserveBeneficiaryAsDefault: false, transfersPausable: false, useVotingUnits: custom,
    cantBeRemoved: false, cantIncreaseDiscountPercent: false, cantBuyWithCredits: false };
  const config = { price, initialSupply: 50, votingUnits: custom ? Number(price) : 0, reserveFrequency: 0, reserveBeneficiary: zeroAddress,
    encodedIpfsUri: zeroHash, category: 1, discountPercent: 0, flags, splitPercent: 0, splits: [] };
  return { address, topics: encodeEventTopics({ abi: [event], eventName: 'AddTier', args: { tierId } }),
    data: encodeAbiParameters(event.inputs.filter(input => !input.indexed), [config, zeroAddress]) };
}
async function openItem(price, votes) {
  const tier = { id: 5, price, votingUnits: votes, remaining: 50, initial: 50, category: 1, discountPercent: 0, flags: {},
    indexedMetadata: { metadata: { name: 'Work Station' } } };
  const project = { id: 4, chainId: 8453, idByChain: { 8453: 4 } };
  document.body.append(renderShopSection(project, { hook, chainId: 8453, pricing: { currency: 1, decimals: 18, symbol: 'ETH' }, tiers: [tier] }));
  await vi.waitFor(() => expect(document.querySelector('.shop-tier-name')).toBeTruthy());
  document.querySelector('.shop-tier-name').click();
  const row = [...document.querySelectorAll('.tier-detail-fact')].find(node => node.firstChild.textContent === 'Voting units');
  return row.lastChild;
}
beforeEach(() => {
  document.body.replaceChildren();
  runtime.query.mockReset().mockResolvedValue({ addNftTierEvents: { items: [{ txHash: hash }] } });
  runtime.receipt.mockReset();
});
it.each([
  ['inherited', 10n ** 16n, false, 5n, hook, 'Same as price'],
  ['equally valued custom', 1000n, true, 5n, hook, '1000'],
  ['explicit zero', 0n, true, 5n, hook, '0'],
  ['another tier', 1000n, false, 6n, hook, '1000'],
  ['another collection', 1000n, false, 5n, zeroAddress, '1000'],
])('shows the %s rule from the matching onchain creation event', async (_, price, custom, tierId, address, expected) => {
  runtime.receipt.mockResolvedValue({ status: 'success', transactionHash: hash, logs: [addedTier({ custom, price, tierId, address })] });
  const label = await openItem(price, price);
  await vi.waitFor(() => expect(runtime.receipt).toHaveBeenCalledWith({ hash }));
  expect(runtime.query).toHaveBeenCalledWith(expect.stringContaining('addNftTierEvents'), { chainId: 8453, projectId: 4, version: 6, hook, tierId: 5 });
  await vi.waitFor(() => expect(label.textContent).toBe(expected));
});
it('retains the known numeric count when provenance is unavailable and leaves a missing count unknown', async () => {
  runtime.receipt.mockRejectedValue(new Error('Unavailable'));
  expect((await openItem(1000n, 1000n)).textContent).toBe('1000');
  await vi.waitFor(() => expect(runtime.receipt).toHaveBeenCalledWith({ hash }));
  document.body.replaceChildren();
  expect((await openItem(1000n, undefined)).textContent).toBe('Unknown');
});

const mint = getABI('CTPublisher', 8453).find(e => e.type === 'event' && e.name === 'Mint');
const author = '0x823b92d6a4b2aed4b15675c7917c9f922ea8adad';
const relayer = '0x' + '75'.repeat(20);
// Encoded with the publisher's own ABI, so the reader's topic and word offset are checked against it.
function published(caller, collection = hook) {
  return { address: '0xCBc84cf9b0293EfE3Ac7Dd1beA128a404f2E6a1c',
    topics: encodeEventTopics({ abi: [mint], eventName: 'Mint', args: { projectId: 4n, hook: collection, nftBeneficiary: caller } }),
    data: encodeAbiParameters(mint.inputs.filter(input => !input.indexed), [zeroAddress, caller, [], 1n, 2n, caller]) };
}
async function openCommunityItem(logs) {
  runtime.receipt.mockResolvedValue({ status: 'success', transactionHash: hash, from: relayer, logs });
  const tier = { id: 5, price: 1000n, votingUnits: 0n, remaining: 50, initial: 50, category: 100, discountPercent: 0, flags: {},
    indexedMetadata: { metadata: { name: 'Poster' } } };
  document.body.append(renderShopSection({ id: 4, chainId: 8453, idByChain: { 8453: 4 } },
    { hook, chainId: 8453, pricing: { currency: 1, decimals: 18, symbol: 'ETH' }, tiers: [tier] }));
  await vi.waitFor(() => expect(document.querySelector('.shop-tier-name')).toBeTruthy());
  document.querySelector('.shop-tier-name').click();
  await vi.waitFor(() => expect(runtime.receipt).toHaveBeenCalledWith({ hash }));
  await new Promise(resolve => setTimeout(resolve));
  return [...document.querySelectorAll('.tier-detail-fact')].find(node => node.firstChild.textContent === 'Author');
}
it("names a community item's author from the publisher's log, after Item ID, in the wider item dialog", async () => {
  const row = await openCommunityItem([published(author)]);
  expect(row.querySelector('a').href.toLowerCase()).toContain(author);
  expect(row.previousSibling.firstChild.textContent).toBe('Item ID');
  expect(document.querySelector('dialog').classList.contains('modal-dialog-item')).toBe(true);
});
it.each([
  ['another collection published', [published(author, zeroAddress)]],
  ['two people published in one transaction', [published(author), published(relayer)]],
  ['the item was not published', []],
])('names no author when %s', async (_, logs) => {
  expect(await openCommunityItem(logs)).toBeUndefined();
});
