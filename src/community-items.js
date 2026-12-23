/*
 * Community items: anyone adds an item to a project's shop through Croptop's publisher, in a
 * category of its own, and buys its first copy. This module owns the shared constants, campaign-
 * contribution ranking, authority rules, and buyer split review copy. Heavy reads and modals live
 * in src/community-items-ui.js so startup bundle weight stays flat.
 */

import { tierEffectivePrice } from './nft721-build.js';

/** CTPublisher, at the same address on every supported chain. */
export const CT_PUBLISHER = '0xCBc84cf9b0293EfE3Ac7Dd1beA128a404f2E6a1c';

/** The publisher's Mint(projectId, hook, token, nftBeneficiary, feeBeneficiary, posts, postValue, amount, caller) event. */
const CT_MINT_TOPIC = '0x5aaf5ac36e1f6782fd36df62c9e8e9e222d60ffbbb1e72a55615f8b5c5524c73';

/**
 * Who added a community item, from the receipt of the transaction that added it:
 * the caller the publisher logged for this collection. The transaction's own
 * sender can be a relayer.
 */
export function communityItemAuthor(logs, hook) {
  // The sixth word: after the token, the fee beneficiary, the posts' offset, the post value and the amount.
  const callers = new Set((logs || []).filter(entry =>
    String(entry.address).toLowerCase() === CT_PUBLISHER.toLowerCase() &&
    entry.topics?.[0] === CT_MINT_TOPIC &&
    entry.topics[2]?.slice(-40).toLowerCase() === String(hook).slice(2).toLowerCase()).map(entry => String(entry.data).slice(2 + 5 * 64, 2 + 6 * 64)));
  // A relayed transaction can carry several people's items for one collection: then no one is named.
  const [word] = callers;
  return callers.size === 1 && word.length === 64 && /^0{24}/.test(word) ? '0x' + word.slice(24) : undefined;
}

/** The one category every client reads as community-added items. */
export const COMMUNITY_CATEGORY = 100;

/** Boilerplate memo CTPublisher hardcodes on every terminal.pay; not a user note. */
export const CROPTOP_DEFAULT_MEMO = 'Minted from Croptop';

const SPLITS_TOTAL_PERCENT = 1_000_000_000;
const SPLITS_TOTAL = 1_000_000_000n;

/** Next free shop category id above the highest existing id, always skipping COMMUNITY_CATEGORY (100). */
export function nextShopCategoryId(existingIds) {
  let max = 0;
  for (const raw of existingIds || []) {
    const id = Number(raw);
    if (Number.isSafeInteger(id) && id > max) max = id;
  }
  const next = max + 1;
  return next === COMMUNITY_CATEGORY ? COMMUNITY_CATEGORY + 1 : next;
}

/** Paid copies sold for a tier, excluding free reserved mints. */
export function communityItemPaidCopies(tier) {
  const initial = Number(tier?.initial ?? tier?.initialSupply ?? 0);
  const remaining = Number(tier?.remaining ?? tier?.remainingSupply ?? 0);
  const reserves = Number(tier?.reservesMinted ?? 0);
  return Math.max(0, initial - remaining - reserves);
}

/**
 * Net amount a community item has contributed to the campaign, in the shop's pricing currency.
 * Matches JB721TiersHookLib per-copy rounding: discount via shared tierEffectivePrice, then
 * subtract the rounded-down poster split share from each copy.
 */
export function communityItemContribution(tier) {
  const sold = BigInt(communityItemPaidCopies(tier));
  const price = BigInt(tier?.price || 0);
  if (sold <= 0n || price <= 0n) return 0n;
  const unitPrice = tierEffectivePrice(price, tier?.discountPercent || 0);
  const split = BigInt(Math.min(SPLITS_TOTAL_PERCENT, Math.max(0, Number(tier?.splitPercent || 0))));
  const posterPerCopy = (unitPrice * split) / SPLITS_TOTAL;
  return (unitPrice - posterPerCopy) * sold;
}

/** Rank community items highest campaign contribution first, breaking ties by paid copies, then earliest tier ID. */
export function rankCommunityTiers(tiers) {
  return [...(tiers || [])].sort((a, b) => {
    const diff = communityItemContribution(b) - communityItemContribution(a);
    if (diff !== 0n) return diff > 0n ? 1 : -1;
    const soldDiff = communityItemPaidCopies(b) - communityItemPaidCopies(a);
    if (soldDiff !== 0) return soldDiff;
    return Number(a.id) - Number(b.id);
  });
}

/** The shop's own items in shop order, and the community's items ranked by campaign contribution. */
export function splitCommunityTiers(tiers) {
  const list = tiers || [];
  return {
    own: list.filter((tier) => Number(tier.category) !== COMMUNITY_CATEGORY),
    community: rankCommunityTiers(list.filter((tier) => Number(tier.category) === COMMUNITY_CATEGORY)),
  };
}

/** Posts go through when the category is open and the publisher may add items. */
export function communityOpen(status) {
  return !!status && !!status.open && !!status.publisherAllowed;
}

/**
 * Whether the viewer can open, edit or close community items. Granting the publisher permission
 * requires the hook owner or a ROOT operator (JBPermissions.setPermissionsFor), while changing
 * criteria once granted only requires ADJUST_721_TIERS. A revnet's REVOwner cannot grant post-launch.
 */
export function communitySwitchable(status, isRevnet) {
  if (!status) return false;
  return status.publisherAllowed ? !!status.viewerCanConfigure : !!status.viewerCanGrant && !isRevnet;
}

/** Suppress Croptop's hardcoded boilerplate memo while preserving real user notes. */
export function cleanCroptopMemo(memo) {
  const text = String(memo || '');
  return text.trim() === CROPTOP_DEFAULT_MEMO ? '' : text;
}

/** Buyer payment review disclosure row when selected items split a share to the poster or item recipients. */
export function communitySplitReviewRow(items, shopCreditApplied = 0n) {
  const allItems = items || [];
  const splitRows = allItems.filter((row) => Number(row?.splitPercent || 0) > 0);
  if (!splitRows.length) return null;
  const allCommunity = splitRows.every((row) => Number(row.category) === COMMUNITY_CATEGORY);
  const label = allCommunity ? 'Poster share' : 'Item split';
  const creditApplied = BigInt(shopCreditApplied || 0n) > 0n;
  const mixedCart = allItems.length > 1;
  const value = splitRows
    .map((row) => {
      const pct = +(Number(row.splitPercent || 0) / 1e7).toFixed(2);
      const dest = Number(row.category) === COMMUNITY_CATEGORY
        ? 'the item’s split recipient'
        : 'item recipients';
      const prefix = mixedCart ? `${row.name}: ` : '';
      const base = mixedCart ? 'its price' : creditApplied ? 'the item price' : 'the sale';
      const cap = creditApplied ? ' (capped at the fresh payment)' : '';
      return `${prefix}${pct}% of ${base}${cap} goes to ${dest}`;
    })
    .join('; ');
  return [label, value];
}
