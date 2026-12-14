import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeFunctionData } from 'viem';
import { getABI } from '../src/abi-registry.js';
import { NATIVE_TOKEN, ZERO_ADDRESS } from '../src/component-base.js';
import {
  COMMUNITY_CATEGORY,
  CROPTOP_DEFAULT_MEMO,
  CT_PUBLISHER,
  cleanCroptopMemo,
  communityItemContribution,
  communityItemPaidCopies,
  communityOpen,
  communitySplitReviewRow,
  communitySwitchable,
  nextShopCategoryId,
  rankCommunityTiers,
  splitCommunityTiers,
} from '../src/community-items.js';
import {
  buildCommunityCriteriaRequest,
  buildPostItemRequest,
  buildPublisherGrantRequest,
  combineCommunityRules,
  communityItemsScope,
  decodePermissionBitmap,
  exactCommunityUnits,
  openCommunitySettingsModal,
  openPostCommunityItemModal,
  postPaymentSummary,
  quotePost,
  readCommunityStatus,
  readPostedTierId,
} from '../src/community-items-ui.js';
import { addSplitRecipientRow, payReviewRows, simulateRelayedCalls, tierSplitShares } from '../src/discover.js';

const hook = '0x1111111111111111111111111111111111111111';
const poster = '0x2222222222222222222222222222222222222222';
const owner = '0x3333333333333333333333333333333333333333';
const terminal = '0x4444444444444444444444444444444444444444';
const prices = '0x5555555555555555555555555555555555555555';
const uri = `0x${'ab'.repeat(32)}`;

function quoteClient(ratio = 0n) {
  return {
    readContract: async ({ functionName }) => {
      if (functionName === 'primaryTerminalOf') return terminal;
      if (functionName === 'accountingContextForTokenOf') {
        return { token: NATIVE_TOKEN, decimals: 18, currency: 61166 };
      }
      if (functionName === 'PRICES') return prices;
      if (functionName === 'pricePerUnitOf') return ratio;
      throw new Error(`unexpected read ${functionName}`);
    },
  };
}

describe('Juicescan community items', () => {
  it('keeps own items in order and ranks community items by net campaign contribution', () => {
    const own1 = { id: 1, category: 0, price: 10n ** 16n, initial: 10, remaining: 9, splitPercent: 0 };
    const own2 = { id: 3, category: 4, price: 10n ** 16n, initial: 10, remaining: 10, splitPercent: 0 };
    const highGrossHighSplit = { id: 2, category: COMMUNITY_CATEGORY, price: 10n ** 17n, initial: 20, remaining: 10, splitPercent: 500_000_000 };
    const topSoldOut = { id: 4, category: COMMUNITY_CATEGORY, price: 10n ** 17n, initial: 8, remaining: 0, splitPercent: 0 };
    const discounted = { id: 5, category: COMMUNITY_CATEGORY, price: 10n ** 17n, initial: 10, remaining: 5, splitPercent: 0, discountPercent: 100 };
    const reservedTie = { id: 6, category: COMMUNITY_CATEGORY, price: 10n ** 17n, initial: 10, remaining: 4, splitPercent: 500_000_000, reservesMinted: 1 };
    const moreCopiesTie = { id: 7, category: COMMUNITY_CATEGORY, price: 25n * 10n ** 15n, initial: 20, remaining: 10, splitPercent: 0 };

    expect(communityItemPaidCopies(reservedTie)).toBe(5);
    expect(communityItemContribution(topSoldOut)).toBe(8n * 10n ** 17n);
    expect(communityItemContribution(highGrossHighSplit)).toBe(5n * 10n ** 17n);
    expect(communityItemContribution(discounted)).toBe(25n * 10n ** 16n);
    // Matches JB721TiersHookLib per-copy discount and split rounding.
    expect(communityItemContribution({ id: 8, category: COMMUNITY_CATEGORY, price: 3n, initial: 1, remaining: 0, splitPercent: 0, discountPercent: 100 })).toBe(2n);
    expect(communityItemContribution({ id: 9, category: COMMUNITY_CATEGORY, price: 1n, initial: 2, remaining: 0, splitPercent: 500_000_000 })).toBe(2n);

    const split = splitCommunityTiers([own1, highGrossHighSplit, own2, topSoldOut, discounted, reservedTie, moreCopiesTie]);
    expect(split.own.map((t) => t.id)).toEqual([1, 3]);
    expect(split.community.map((t) => t.id)).toEqual([4, 2, 7, 5, 6]);
    expect(rankCommunityTiers([reservedTie, discounted, moreCopiesTie]).map((t) => t.id)).toEqual([7, 5, 6]);
  });

  it('validates exact decimals, quotes ETH/USD shops, and formats exact review breakdowns', async () => {
    expect(exactCommunityUnits('0.005', 18)).toBe(5n * 10n ** 15n);
    expect(() => exactCommunityUnits('0.004', 2)).toThrow('Too many decimal places.');

    const ethQuote = await quotePost(quoteClient(), {
      chainId: 1, projectId: 13n, hook, price: 5n * 10n ** 15n, pricing: { currency: 1, decimals: 18 }, preventOverspending: false,
    });
    expect(ethQuote).toEqual({
      price: 5n * 10n ** 15n,
      fee: 25n * 10n ** 13n,
      value: 525n * 10n ** 13n,
    });
    expect(postPaymentSummary(ethQuote)).toBe('0.00525 ETH (first copy 0.005 ETH, Croptop fee 0.00025 ETH)');

    // Project #2 (Croptop itself) pays zero Croptop fee.
    const selfQuote = await quotePost(quoteClient(), {
      chainId: 1, projectId: 2n, hook, price: 5n * 10n ** 15n, pricing: { currency: 1, decimals: 18 }, preventOverspending: false,
    });
    expect(selfQuote.fee).toBe(0n);

    // USD-priced shop adds 1% margin unless preventOverspending is true.
    const usdArgs = { chainId: 8453, projectId: 8n, hook, price: 2n * 10n ** 18n, pricing: { currency: 2, decimals: 18 } };
    const buffered = await quotePost(quoteClient(5n * 10n ** 14n), { ...usdArgs, preventOverspending: false });
    expect(buffered.value).toBe(10n ** 15n + 5n * 10n ** 13n + 10n ** 13n);
    const exact = await quotePost(quoteClient(5n * 10n ** 14n), { ...usdArgs, preventOverspending: true });
    expect(exact.value).toBe(10n ** 15n + 5n * 10n ** 13n);
  });

  it('round-trips mintFrom, configurePostingCriteriaFor, and setPermissionsFor through contract ABIs', async () => {
    expect(communityItemsScope(1, 13n)).toBe('juicescan:community-items:1:13');

    const postReq = buildPostItemRequest({
      chainId: 1, hook, poster, encodedIpfsUri: uri, price: 5n * 10n ** 15n, supply: 5, splitPct: 25, value: 525n * 10n ** 13n,
    });
    expect(postReq.address.toLowerCase()).toBe(CT_PUBLISHER.toLowerCase());
    const decodedPost = decodeFunctionData({ abi: getABI('CTPublisher', 1), data: encodeFunctionData(postReq) });
    expect(decodedPost.functionName).toBe('mintFrom');
    expect(decodedPost.args[1][0]).toMatchObject({
      encodedIpfsUri: uri,
      totalSupply: 5,
      price: 5n * 10n ** 15n,
      category: COMMUNITY_CATEGORY,
      splitPercent: 250_000_000,
    });
    expect(decodedPost.args[1][0].splits).toEqual([{
      percent: 1_000_000_000,
      projectId: 0n,
      beneficiary: poster,
      preferAddToBalance: false,
      lockedUntil: 2 ** 48 - 1,
      hook: ZERO_ADDRESS,
    }]);

    const openReq = buildCommunityCriteriaRequest({
      chainId: 1, hook, open: true, minimumPrice: 0n, maximumSplitPct: 50, minimumTotalSupply: 2, maximumTotalSupply: 100,
    });
    const decodedOpen = decodeFunctionData({ abi: getABI('CTPublisher', 1), data: encodeFunctionData(openReq) });
    expect(decodedOpen.functionName).toBe('configurePostingCriteriaFor');
    expect(decodedOpen.args[0][0]).toMatchObject({
      hook, category: COMMUNITY_CATEGORY, minimumPrice: 0n, minimumTotalSupply: 2, maximumTotalSupply: 100, maximumSplitPercent: 500_000_000, allowedAddresses: [],
    });

    const closedReq = buildCommunityCriteriaRequest({ chainId: 1, hook, open: false, minimumPrice: 7n, maximumSplitPct: 0 });
    expect(closedReq.args[0][0].allowedAddresses).toEqual(['0x000000000000000000000000000000000000dEaD']);

    const existingBitmap = 1n << 26n; // MINT_721
    const permClient = {
      readContract: async ({ functionName }) => {
        if (functionName === 'permissionsOf') return existingBitmap;
        throw new Error(`unexpected ${functionName}`);
      },
    };
    const grantReq = await buildPublisherGrantRequest(permClient, { chainId: 1, owner, projectId: 13n });
    expect(decodePermissionBitmap(existingBitmap)).toEqual([26]);
    expect(grantReq.expectedBitmap).toBe(existingBitmap);
    const decodedGrant = decodeFunctionData({ abi: getABI('JBPermissions', 1), data: encodeFunctionData(grantReq) });
    expect(decodedGrant.functionName).toBe('setPermissionsFor');
    expect(decodedGrant.args[0].toLowerCase()).toBe(owner.toLowerCase());
    expect(decodedGrant.args[1].operator.toLowerCase()).toBe(CT_PUBLISHER.toLowerCase());
    expect(decodedGrant.args[1].projectId).toBe(13n);
    expect(decodedGrant.args[1].permissionIds).toEqual([24, 26]);
  });

  it('enforces JBPermissions authority rules and ignores removed or URI-edited duplicate tiers', async () => {
    const operator = '0x6666666666666666666666666666666666666666';
    const store = '0x7777777777777777777777777777777777777777';
    const makeStatusClient = (publisherAllowed, operatorPerms) => ({
      readContract: async ({ functionName, args }) => {
        if (functionName === 'owner') return owner;
        if (functionName === 'allowanceFor') return [0n, 1n, 0n, 500_000_000n, []];
        if (functionName === 'hasPermissions') {
          const [who, , , ids] = args;
          if (who.toLowerCase() === CT_PUBLISHER.toLowerCase()) return publisherAllowed;
          const requested = ids.map(Number);
          return operatorPerms.includes(1) || requested.every((id) => operatorPerms.includes(id));
        }
        throw new Error(`unexpected ${functionName}`);
      },
    });

    const shopOpNoGrant = await readCommunityStatus(makeStatusClient(false, [24]), {
      chainId: 1, projectId: 13n, hook, viewer: operator,
    });
    expect(communityOpen(shopOpNoGrant)).toBe(false);
    expect(communitySwitchable(shopOpNoGrant, false)).toBe(false);

    const shopOpAfterGrant = await readCommunityStatus(makeStatusClient(true, [24]), {
      chainId: 1, projectId: 13n, hook, viewer: operator,
    });
    expect(communityOpen(shopOpAfterGrant)).toBe(true);
    expect(communitySwitchable(shopOpAfterGrant, false)).toBe(true);

    const rootOpNoGrant = await readCommunityStatus(makeStatusClient(false, [1]), {
      chainId: 1, projectId: 13n, hook, viewer: operator,
    });
    expect(communitySwitchable(rootOpNoGrant, false)).toBe(true);
    expect(communitySwitchable(rootOpNoGrant, true)).toBe(false);

    const dupClient = (tierId, removed, encodedIpfsUri) => ({
      readContract: async ({ functionName }) => {
        if (functionName === 'tierIdForEncodedIpfsUriOf') return tierId;
        if (functionName === 'STORE') return store;
        if (functionName === 'isTierRemoved') return removed;
        if (functionName === 'tierOf') return { id: Number(tierId), encodedIpfsUri };
        throw new Error(`unexpected ${functionName}`);
      },
    });
    expect(await readPostedTierId(dupClient(0n, false, uri), 1, hook, uri)).toBe(0n);
    expect(await readPostedTierId(dupClient(9n, true, uri), 1, hook, uri)).toBe(0n);
    expect(await readPostedTierId(dupClient(9n, false, `0x${'cd'.repeat(32)}`), 1, hook, uri)).toBe(0n);
    expect(await readPostedTierId(dupClient(9n, false, uri), 1, hook, uri)).toBe(9n);
  });

  it('cleans Croptop boilerplate memo and adds Poster share disclosure to payReviewRows', () => {
    expect(cleanCroptopMemo(CROPTOP_DEFAULT_MEMO)).toBe('');
    expect(cleanCroptopMemo('For the campaign!')).toBe('For the campaign!');

    const splitRow = communitySplitReviewRow([
      { name: 'Sunset Poster', category: COMMUNITY_CATEGORY, splitPercent: 250_000_000 },
    ], 0n);
    expect(splitRow).toEqual(['Poster share', '25% of the sale goes to the item’s split recipient']);

    const creditSplitRow = communitySplitReviewRow([
      { name: 'Sunset Poster', category: COMMUNITY_CATEGORY, splitPercent: 250_000_000 },
    ], 10n ** 15n);
    expect(creditSplitRow).toEqual(['Poster share', '25% of the item price (capped at the fresh payment) goes to the item’s split recipient']);

    const mixedSplitRow = communitySplitReviewRow([
      { name: 'Sunset Poster', category: COMMUNITY_CATEGORY, splitPercent: 250_000_000 },
      { name: 'Regular Tee', category: 0, splitPercent: 0 },
    ], 0n);
    expect(mixedSplitRow).toEqual(['Poster share', 'Sunset Poster: 25% of its price goes to the item’s split recipient']);

    expect(nextShopCategoryId([98, 99])).toBe(101);
    expect(nextShopCategoryId([1, 2])).toBe(3);

    const rows = payReviewRows({
      amount: '0.01 ETH',
      chain: 'Ethereum',
      addBalance: false,
      minimum: '100 SOS',
      items: '1 Sunset Poster',
      splitRow,
      beneficiary: poster,
    });
    expect(rows.find((r) => r[0] === 'Poster share')).toEqual(splitRow);
  });

  it('opens both community item modals into the dialog panel with expected copy', () => {
    const project = { chainId: 1, projectId: 13, isRevnet: false };
    const shop = { hook, pricing: { currency: 1, decimals: 18, symbol: 'ETH' }, configFlags: { preventOverspending: false } };
    const status = {
      owner,
      open: true,
      configured: true,
      publisherAllowed: true,
      minimumPrice: 5n * 10n ** 15n,
      minimumTotalSupply: 1,
      maximumTotalSupply: 100,
      maximumSplitPercent: 500_000_000,
      viewerCanGrant: true,
      viewerCanConfigure: true,
    };
    const formatShopPrice = (_s, v) => `${Number(v) / 1e18} ETH`;

    document.body.innerHTML = '';
    openPostCommunityItemModal({
      project,
      projectId: 13n,
      shop,
      status,
      formatShopPrice,
      linkedChains: [{ id: 1, name: 'Ethereum', projectId: 13 }, { id: 8453, name: 'Base', projectId: 42 }],
      splitTools: { addRow: addSplitRecipientRow, shares: tierSplitShares },
    });
    let dialog = document.querySelector('dialog.modal-dialog');
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('Set the price and how each sale is split. You must buy the first copy.');
    expect(dialog.textContent).toContain('Upload media');
    expect(dialog.textContent).toContain('Split sales');
    expect(dialog.textContent).toContain('Add on');
    expect(dialog.textContent).toContain('Ethereum');
    expect(dialog.textContent).toContain('Base');
    expect(dialog.querySelector('input[type="file"]')?.accept).toContain('video/*');
    // Adding a recipient exposes Address / Project / Hook (never Distribution caller).
    dialog.querySelector('.splits-edit-add')?.click();
    const typeOptions = [...dialog.querySelectorAll('.create-split-typesel option')].map((o) => o.value);
    expect(typeOptions).toEqual(['address', 'project', 'hook']);
    dialog.querySelector('.modal-close')?.click();

    // Explicit multi-recipient JBSplit[] (project + address) encodes cleanly through CTPublisher.mintFrom.
    const multiSplitReq = buildPostItemRequest({
      chainId: 8453,
      hook,
      poster,
      encodedIpfsUri: uri,
      price: 5n * 10n ** 15n,
      supply: 10,
      splitPercent: 400_000_000,
      splits: [
        { percent: 375_000_000, projectId: 0n, beneficiary: poster, preferAddToBalance: false, lockedUntil: 0, hook: ZERO_ADDRESS },
        { percent: 625_000_000, projectId: 77n, beneficiary: owner, preferAddToBalance: false, lockedUntil: 0, hook: ZERO_ADDRESS },
      ],
      value: 525n * 10n ** 13n,
    });
    const decodedMulti = decodeFunctionData({ abi: getABI('CTPublisher', 8453), data: encodeFunctionData(multiSplitReq) });
    expect(decodedMulti.args[1][0].splitPercent).toBe(400_000_000);
    expect(decodedMulti.args[1][0].splits).toHaveLength(2);
    expect(decodedMulti.args[1][0].splits[1]).toMatchObject({ percent: 625_000_000, projectId: 77n, beneficiary: owner });

    openCommunitySettingsModal({ project, projectId: 13n, shop, status, formatShopPrice });
    dialog = document.querySelector('dialog.modal-dialog');
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('Community item settings');
    expect(dialog.textContent).toContain('Maximum poster share (%)');
    dialog.querySelector('.modal-close')?.click();
  });

  it('combines multi-chain posting rules and simulates Relayr calls with native value override', async () => {
    expect(combineCommunityRules([
      { minimumPrice: 5n * 10n ** 15n, minimumTotalSupply: 2, maximumTotalSupply: 100, maximumSplitPercent: 500_000_000 },
      { minimumPrice: 10n ** 16n, minimumTotalSupply: 5, maximumTotalSupply: 50, maximumSplitPercent: 250_000_000 },
    ])).toEqual({
      minimumPrice: 10n ** 16n,
      minimumTotalSupply: 5,
      maximumTotalSupply: 50,
      maximumSplitPercent: 250_000_000,
      supplyConflict: false,
    });
    expect(combineCommunityRules([
      { minimumPrice: 0n, minimumTotalSupply: 20, maximumTotalSupply: 100, maximumSplitPercent: 500_000_000 },
      { minimumPrice: 0n, minimumTotalSupply: 1, maximumTotalSupply: 10, maximumSplitPercent: 500_000_000 },
    ]).supplyConflict).toBe(true);

    const seenParams = [];
    const mockClient = () => ({
      request: async ({ method, params }) => {
        expect(method).toBe('eth_call');
        seenParams.push(params);
        return '0x';
      },
    });
    await simulateRelayedCalls(
      [{ cid: 8453, name: 'Base', to: CT_PUBLISHER, data: '0x1234', value: 5_250_000_000_000_000n }],
      poster,
      1_000_000n,
      mockClient,
    );
    expect(seenParams).toHaveLength(1);
    expect(seenParams[0][0].value).toBe('0x' + (5_250_000_000_000_000n).toString(16));
    expect(seenParams[0][2][poster].balance).toBeTruthy();
  });
});
