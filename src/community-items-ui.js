/*
 * Lazy-loaded Croptop community-items reads, call builders, and modals for Juicescan.
 * Keeps startup bundle cost flat: loaded on demand when a project's Shop tab renders.
 */

import { encodeFunctionData, formatUnits, parseUnits } from 'viem';
import { getABI } from './abi-registry.js';
import { chainNameFor } from './chain.js';
import {
  connect,
  createPublicClientForChain,
  el,
  errMessage,
  executeTransaction,
  getAccount,
  getAddress,
  getEffectiveAccount,
  isSafeConnected,
  NATIVE_TOKEN,
  onEffectiveAccountChange,
  openDialog,
  ZERO_ADDRESS,
} from './component-base.js';
import { encodeIpfsUriToBytes32, pinFile, pinJson, pinMedia } from './ipfs-pin.js';
import { build721TierMetadata, mediaTypeForFile, TIER_UNLIMITED_SUPPLY } from './nft721-build.js';
import { splitHookProblem } from './split-hook-check.js';
import {
  COMMUNITY_CATEGORY,
  communityOpen,
  communitySwitchable,
  CT_PUBLISHER,
} from './community-items.js';

const FEE_DIVISOR = 20n;
const CROPTOP_PROJECT_ID = 2n;
const CLOSED_TO = '0x000000000000000000000000000000000000dEaD';
const SPLITS_TOTAL_PERCENT = 1_000_000_000;
const NATIVE_CURRENCY = 61166;
const ETH_CURRENCY = 1;
const LOCKED_FOREVER = 2 ** 48 - 1;
const PERM_ROOT = 1;
const PERM_ADJUST_721_TIERS = 24;
const DECIMAL_INPUT = /^(?:\d+\.?\d*|\.\d+)$/;
const SHOP_MEDIA_ACCEPT = 'image/*,video/*,audio/*,application/pdf,text/*,.md,.markdown';
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
// The SDK's item limits, which juicebox.money and revnet.money also use.
const SHOP_ITEM_NAME_MAX = 200;
const SHOP_ITEM_DESCRIPTION_MAX = 20000;

function mediaAllowed(file) {
  const type = mediaTypeForFile(file);
  return (
    type.startsWith('image/') ||
    type.startsWith('video/') ||
    type.startsWith('audio/') ||
    type === 'application/pdf' ||
    type.startsWith('text/')
  );
}

function mediaEmoji(type) {
  if ((type || '').startsWith('video/')) return '🎬';
  if ((type || '').startsWith('audio/')) return '🎵';
  return '📄';
}

const HOOK_READ_ABI = [
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'STORE', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'PRICES', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];

const STORE_READ_ABI = [
  {
    type: 'function',
    name: 'isTierRemoved',
    stateMutability: 'view',
    inputs: [{ name: 'hook', type: 'address' }, { name: 'tierId', type: 'uint256' }],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'tierOf',
    stateMutability: 'view',
    inputs: [{ name: 'hook', type: 'address' }, { name: 'id', type: 'uint256' }, { name: 'includeResolvedUri', type: 'bool' }],
    outputs: [{
      type: 'tuple',
      components: [
        { name: 'id', type: 'uint32' },
        { name: 'price', type: 'uint104' },
        { name: 'remainingSupply', type: 'uint32' },
        { name: 'initialSupply', type: 'uint32' },
        { name: 'votingUnits', type: 'uint104' },
        { name: 'reserveFrequency', type: 'uint16' },
        { name: 'reserveBeneficiary', type: 'address' },
        { name: 'encodedIpfsUri', type: 'bytes32' },
        { name: 'category', type: 'uint24' },
        { name: 'discountPercent', type: 'uint8' },
        { name: 'flags', type: 'tuple', components: [
          { name: 'allowOwnerMint', type: 'bool' },
          { name: 'transfersPausable', type: 'bool' },
          { name: 'cantBeRemoved', type: 'bool' },
          { name: 'cantIncreaseDiscountPercent', type: 'bool' },
          { name: 'cantBuyWithCredits', type: 'bool' },
        ] },
        { name: 'splitPercent', type: 'uint32' },
        { name: 'resolvedUri', type: 'string' },
      ],
    }],
  },
];

const DIRECTORY_READ_ABI = [
  {
    type: 'function',
    name: 'primaryTerminalOf',
    stateMutability: 'view',
    inputs: [{ name: 'projectId', type: 'uint256' }, { name: 'token', type: 'address' }],
    outputs: [{ type: 'address' }],
  },
];

const TERMINAL_READ_ABI = [
  {
    type: 'function',
    name: 'accountingContextForTokenOf',
    stateMutability: 'view',
    inputs: [{ name: 'projectId', type: 'uint256' }, { name: 'token', type: 'address' }],
    outputs: [{
      type: 'tuple',
      components: [
        { name: 'token', type: 'address' },
        { name: 'decimals', type: 'uint8' },
        { name: 'currency', type: 'uint32' },
      ],
    }],
  },
];

const PRICES_READ_ABI = [
  {
    type: 'function',
    name: 'pricePerUnitOf',
    stateMutability: 'view',
    inputs: [
      { name: 'projectId', type: 'uint256' },
      { name: 'pricingCurrency', type: 'uint256' },
      { name: 'unitCurrency', type: 'uint256' },
      { name: 'decimals', type: 'uint256' },
    ],
    outputs: [{ type: 'uint256' }],
  },
];

const PERMISSIONS_ABI = [
  {
    type: 'function',
    name: 'hasPermissions',
    stateMutability: 'view',
    inputs: [
      { name: 'operator', type: 'address' },
      { name: 'account', type: 'address' },
      { name: 'projectId', type: 'uint256' },
      { name: 'permissionIds', type: 'uint256[]' },
      { name: 'includeRoot', type: 'bool' },
      { name: 'includeWildcardProjectId', type: 'bool' },
    ],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'permissionsOf',
    stateMutability: 'view',
    inputs: [
      { name: 'operator', type: 'address' },
      { name: 'account', type: 'address' },
      { name: 'projectId', type: 'uint256' },
    ],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'setPermissionsFor',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'account', type: 'address' },
      {
        name: 'permissionsData',
        type: 'tuple',
        components: [
          { name: 'operator', type: 'address' },
          { name: 'projectId', type: 'uint64' },
          { name: 'permissionIds', type: 'uint8[]' },
        ],
      },
    ],
    outputs: [],
  },
];

function sameAddress(a, b) {
  return !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
}

function publisherAddress(chainId) {
  return getAddress('CTPublisher', chainId) || CT_PUBLISHER;
}

function publisherAbi(chainId) {
  return getABI('CTPublisher', chainId);
}

function ceilDiv(a, b) {
  return (a + b - 1n) / b;
}

function scaleUnits(amount, fromDecimals, toDecimals) {
  if (fromDecimals === toDecimals) return amount;
  if (fromDecimals < toDecimals) return amount * 10n ** BigInt(toDecimals - fromDecimals);
  return ceilDiv(amount, 10n ** BigInt(fromDecimals - toDecimals));
}

export function exactCommunityUnits(value, decimals) {
  const trimmed = String(value || '').trim();
  if (!DECIMAL_INPUT.test(trimmed)) throw new Error('Invalid amount.');
  const frac = trimmed.split('.')[1];
  if (frac && frac.length > decimals) throw new Error('Too many decimal places.');
  return parseUnits(trimmed, decimals);
}

export function decodePermissionBitmap(bitmap) {
  const raw = BigInt(bitmap || 0);
  const ids = [];
  for (let bit = 1; bit < 256; bit++) {
    if ((raw >> BigInt(bit)) & 1n) ids.push(bit);
  }
  return ids;
}

export function exactEth(wei) {
  return `${formatUnits(BigInt(wei || 0), 18)} ETH`;
}

export function postPaymentSummary(quote) {
  const margin = quote.value - quote.price - quote.fee;
  const parts = [`first copy ${exactEth(quote.price)}`, `Croptop fee ${exactEth(quote.fee)}`];
  if (margin > 0n) parts.push(`price buffer ${exactEth(margin)}`);
  return `${exactEth(quote.value)} (${parts.join(', ')})`;
}

export function communityItemsScope(chainId, projectId) {
  return `juicescan:community-items:${chainId}:${projectId}`;
}

export async function readCommunityStatus(client, { chainId, projectId, hook, viewer }) {
  const publisher = publisherAddress(chainId);
  const permissionsAddr = getAddress('JBPermissions', chainId);
  const pid = BigInt(projectId);
  const [owner, allowance] = await Promise.all([
    client.readContract({ address: hook, abi: HOOK_READ_ABI, functionName: 'owner' }),
    client.readContract({
      address: publisher,
      abi: publisherAbi(chainId),
      functionName: 'allowanceFor',
      args: [hook, BigInt(COMMUNITY_CATEGORY)],
    }),
  ]);
  const [minimumPrice, minimumTotalSupply, maximumTotalSupply, maximumSplitPercent, allowedAddresses] = allowance;
  const holds = (operator, permissionId) =>
    client.readContract({
      address: permissionsAddr,
      abi: PERMISSIONS_ABI,
      functionName: 'hasPermissions',
      args: [operator, owner, pid, [BigInt(permissionId)], true, true],
    });
  const isOwner = !!viewer && sameAddress(viewer, owner);
  const [publisherAllowed, viewerCanConfigure, viewerCanGrant] = await Promise.all([
    holds(publisher, PERM_ADJUST_721_TIERS),
    !viewer ? false : isOwner ? true : holds(viewer, PERM_ADJUST_721_TIERS),
    !viewer ? false : isOwner ? true : holds(viewer, PERM_ROOT),
  ]);
  return {
    owner,
    publisherAllowed: !!publisherAllowed,
    configured: BigInt(minimumTotalSupply) > 0n,
    open: BigInt(minimumTotalSupply) > 0n && (allowedAddresses || []).length === 0,
    minimumPrice: BigInt(minimumPrice),
    minimumTotalSupply: Number(minimumTotalSupply),
    maximumTotalSupply: Number(maximumTotalSupply),
    maximumSplitPercent: Number(maximumSplitPercent),
    viewerCanConfigure: !!viewerCanConfigure,
    viewerCanGrant: !!viewerCanGrant,
  };
}

/** Active tier an identical post already made, or 0n when removed or URI-edited. */
export async function readPostedTierId(client, chainId, hook, encodedIpfsUri) {
  const publisher = publisherAddress(chainId);
  const tierId = BigInt(await client.readContract({
    address: publisher,
    abi: publisherAbi(chainId),
    functionName: 'tierIdForEncodedIpfsUriOf',
    args: [hook, encodedIpfsUri],
  }));
  if (tierId === 0n) return 0n;
  const store = await client.readContract({ address: hook, abi: HOOK_READ_ABI, functionName: 'STORE' });
  const [removed, tier] = await Promise.all([
    client.readContract({ address: store, abi: STORE_READ_ABI, functionName: 'isTierRemoved', args: [hook, tierId] }),
    client.readContract({ address: store, abi: STORE_READ_ABI, functionName: 'tierOf', args: [hook, tierId, false] }),
  ]);
  if (removed || !tier || Number(tier.id) === 0 || String(tier.encodedIpfsUri || '').toLowerCase() !== String(encodedIpfsUri).toLowerCase()) {
    return 0n;
  }
  return tierId;
}

export async function quotePost(client, { chainId, projectId, hook, price, pricing, preventOverspending }) {
  const pid = BigInt(projectId);
  const directory = getAddress('JBDirectory', chainId);
  const terminal = await client.readContract({
    address: directory,
    abi: DIRECTORY_READ_ABI,
    functionName: 'primaryTerminalOf',
    args: [pid, NATIVE_TOKEN],
  });
  if (sameAddress(terminal, ZERO_ADDRESS)) throw new Error('This project does not accept ETH here.');
  const context = await client.readContract({
    address: terminal,
    abi: TERMINAL_READ_ABI,
    functionName: 'accountingContextForTokenOf',
    args: [pid, NATIVE_TOKEN],
  });
  if (!sameAddress(context.token, NATIVE_TOKEN) || Number(context.currency) === 0) {
    throw new Error('This project does not accept ETH here.');
  }

  let converted;
  let feed = false;
  const ctxCurrency = Number(context.currency);
  const pricingCurrency = Number(pricing.currency);
  const ethPair =
    (ctxCurrency === ETH_CURRENCY || ctxCurrency === NATIVE_CURRENCY) &&
    (pricingCurrency === ETH_CURRENCY || pricingCurrency === NATIVE_CURRENCY);
  if (ctxCurrency === pricingCurrency || ethPair) {
    converted = scaleUnits(BigInt(price), Number(pricing.decimals), Number(context.decimals));
  } else {
    const prices = await client.readContract({ address: hook, abi: HOOK_READ_ABI, functionName: 'PRICES' });
    const ratio = BigInt(await client.readContract({
      address: prices,
      abi: PRICES_READ_ABI,
      functionName: 'pricePerUnitOf',
      args: [pid, BigInt(ctxCurrency), BigInt(pricingCurrency), BigInt(context.decimals)],
    }));
    if (ratio === 0n) throw new Error('This project has no price feed for ETH.');
    converted = ceilDiv(BigInt(price) * ratio, 10n ** BigInt(pricing.decimals));
    feed = true;
  }
  const fee = pid === CROPTOP_PROJECT_ID ? 0n : converted / FEE_DIVISOR;
  const margin = feed && !preventOverspending ? ceilDiv(converted, 100n) : 0n;
  return { price: converted, fee, value: converted + fee + margin };
}

export function buildPostItemRequest({
  chainId,
  hook,
  poster,
  encodedIpfsUri,
  price,
  supply,
  splitPct,
  splitPercent: explicitSplitPercent,
  splits: explicitSplits,
  value,
}) {
  const p = BigInt(price);
  if (p <= 0n || p >= 1n << 104n) throw new Error('Enter a price.');
  if (!Number.isSafeInteger(supply) || supply < 1 || supply >= 1_000_000_000) {
    throw new Error('Enter how many can be sold.');
  }
  let splitPercent;
  let splits;
  if (explicitSplits !== undefined || explicitSplitPercent !== undefined) {
    splitPercent = Number(explicitSplitPercent || 0);
    if (!Number.isSafeInteger(splitPercent) || splitPercent < 0 || splitPercent > SPLITS_TOTAL_PERCENT) {
      throw new Error('Enter splits between 0 and 100%.');
    }
    splits = splitPercent > 0 ? (explicitSplits || []) : [];
    if (splitPercent > 0) {
      if (!splits.length) throw new Error('Add at least one split recipient.');
      const shareSum = splits.reduce((sum, row) => sum + Number(row.percent || 0), 0);
      if (splits.some((row) => !Number.isSafeInteger(Number(row.percent)) || Number(row.percent) <= 0) || shareSum !== SPLITS_TOTAL_PERCENT) {
        throw new Error('Split shares must add up to 100% of the split.');
      }
    }
  } else {
    const pctValue = splitPct != null ? splitPct : 0;
    if (!(pctValue >= 0 && pctValue <= 100)) throw new Error('Enter a share between 0 and 100%.');
    splitPercent = Math.round(pctValue * 1e7);
    splits = splitPercent > 0
      ? [{
        percent: SPLITS_TOTAL_PERCENT,
        projectId: 0n,
        beneficiary: poster,
        preferAddToBalance: false,
        lockedUntil: LOCKED_FOREVER,
        hook: ZERO_ADDRESS,
      }]
      : [];
  }
  const posts = [{
    encodedIpfsUri,
    totalSupply: supply,
    price: p,
    category: COMMUNITY_CATEGORY,
    splitPercent,
    splits,
  }];
  return {
    chainId: Number(chainId),
    address: publisherAddress(chainId),
    abi: publisherAbi(chainId),
    functionName: 'mintFrom',
    args: [hook, posts, NATIVE_TOKEN, BigInt(value), poster, poster, '0x'],
    value: BigInt(value),
  };
}

export function buildCommunityCriteriaRequest({
  chainId,
  hook,
  open,
  minimumPrice,
  maximumSplitPct,
  minimumTotalSupply = 1,
  maximumTotalSupply = 0,
}) {
  const minP = BigInt(minimumPrice);
  if (minP < 0n || minP >= 1n << 104n) throw new Error('Enter a minimum price.');
  if (!(maximumSplitPct >= 0 && maximumSplitPct <= 100)) {
    throw new Error('Enter a share between 0 and 100%.');
  }
  const minSupply = Math.max(1, Number(minimumTotalSupply || 1));
  const maxSupply = Number(maximumTotalSupply || 0) > 0 && Number(maximumTotalSupply) >= minSupply
    ? Number(maximumTotalSupply)
    : 0;
  return {
    chainId: Number(chainId),
    address: publisherAddress(chainId),
    abi: publisherAbi(chainId),
    functionName: 'configurePostingCriteriaFor',
    args: [[{
      hook,
      category: COMMUNITY_CATEGORY,
      minimumPrice: minP,
      minimumTotalSupply: minSupply,
      maximumTotalSupply: maxSupply,
      maximumSplitPercent: Math.round(maximumSplitPct * 1e7),
      allowedAddresses: open ? [] : [CLOSED_TO],
    }]],
  };
}

export async function buildPublisherGrantRequest(client, { chainId, owner, projectId }) {
  const permissionsAddr = getAddress('JBPermissions', chainId);
  const publisher = publisherAddress(chainId);
  const bitmap = await client.readContract({
    address: permissionsAddr,
    abi: PERMISSIONS_ABI,
    functionName: 'permissionsOf',
    args: [publisher, owner, BigInt(projectId)],
  });
  const permissionIds = [...new Set([...decodePermissionBitmap(bitmap), PERM_ADJUST_721_TIERS])].sort((a, b) => a - b);
  return {
    chainId: Number(chainId),
    address: permissionsAddr,
    abi: PERMISSIONS_ABI,
    functionName: 'setPermissionsFor',
    args: [owner, { operator: publisher, projectId: BigInt(projectId), permissionIds }],
    expectedBitmap: BigInt(bitmap),
  };
}

function pctLabel(percent) {
  return `${+(Number(percent || 0) / 1e7).toFixed(6)}%`;
}

function shortAddr(addr) {
  const s = String(addr || '');
  return s.length > 12 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s;
}

function describeEncodedSplit(split, splitPercent) {
  const share = pctLabel(Math.round((Number(splitPercent) * Number(split.percent)) / 1e9));
  if (split.hook && !sameAddress(split.hook, ZERO_ADDRESS)) {
    return `${share} to hook ${shortAddr(split.hook)}`;
  }
  if (BigInt(split.projectId || 0n) > 0n) {
    return `${share} to project #${split.projectId}${split.preferAddToBalance ? ' (add to balance)' : ''}`;
  }
  return `${share} to ${shortAddr(split.beneficiary)}`;
}

function summarizeEncodedSplits(entries, splitPercent) {
  if (!entries.length || splitPercent <= 0) return 'None';
  const first = entries[0].splits || [];
  if (!first.length) return 'None';
  const pctText = pctLabel(splitPercent);
  if (first.length > 2) return `${pctText} across ${first.length} recipients`;
  const serialize = (list) => list.map((s) => `${s.percent}:${s.projectId}:${String(s.beneficiary).toLowerCase()}:${String(s.hook).toLowerCase()}:${!!s.preferAddToBalance}`).join('|');
  const sameAcrossChains = entries.every((entry) => serialize(entry.splits || []) === serialize(first));
  if (sameAcrossChains || entries.length === 1) {
    return `${pctText} (${first.map((s) => describeEncodedSplit(s, splitPercent)).join(', ')})`;
  }
  return `${pctText} (${entries.map((entry) => `${entry.target.name}: ${(entry.splits || []).map((s) => describeEncodedSplit(s, splitPercent)).join(', ')}`).join('; ')})`;
}

function runTx(opts) {
  return new Promise((resolve, reject) => {
    executeTransaction(Object.assign({}, opts, {
      onSuccess(msg, meta) { resolve({ status: 'done', msg, meta }); },
      onProposed(msg, meta) { resolve({ status: 'proposed', msg, meta }); },
      onError(msg, meta) {
        const err = new Error(typeof msg === 'string' ? msg : errMessage(msg, 'Transaction failed.'));
        err.meta = meta;
        reject(err);
      },
    }));
  });
}

export function combineCommunityRules(statuses) {
  let minimumPrice = 0n;
  let minimumTotalSupply = 1;
  let maximumTotalSupply = 0;
  let maximumSplitPercent = SPLITS_TOTAL_PERCENT;
  for (const status of statuses || []) {
    if (status.minimumPrice > minimumPrice) minimumPrice = status.minimumPrice;
    const minSupply = Math.max(1, Number(status.minimumTotalSupply || 1));
    if (minSupply > minimumTotalSupply) minimumTotalSupply = minSupply;
    const maxS = Number(status.maximumTotalSupply || 0);
    if (maxS > 0) {
      maximumTotalSupply = maximumTotalSupply === 0 ? maxS : Math.min(maximumTotalSupply, maxS);
    }
    const maxSplit = Number(status.maximumSplitPercent || 0);
    if (maxSplit < maximumSplitPercent) maximumSplitPercent = maxSplit;
  }
  if (!statuses || !statuses.length) maximumSplitPercent = 0;
  return {
    minimumPrice,
    minimumTotalSupply,
    maximumTotalSupply,
    maximumSplitPercent,
    supplyConflict: maximumTotalSupply > 0 && minimumTotalSupply > maximumTotalSupply,
  };
}

export function openPostCommunityItemModal({
  project,
  projectId: explicitProjectId,
  shop,
  status,
  formatShopPrice,
  onRefresh,
  linkedChains = [],
  loadChainShop = null,
  runMultichain = null,
  runAuth = null,
  loadPendingRelayr = null,
  hasPendingDirect = null,
  splitTools = null,
}) {
  const chainId = Number(project.chainId);
  const projectId = BigInt(explicitProjectId != null ? explicitProjectId : project.projectId);
  const pricing = shop.pricing;
  const preventOverspending = !!(shop.configFlags && shop.configFlags.preventOverspending);
  const clientForChain = (cid) => createPublicClientForChain(Number(cid));
  const safeConnected = isSafeConnected();
  const projectPostScope = `juicescan:community-post:${chainId}:${projectId.toString()}`;
  const currentTarget = {
    chainId,
    projectId,
    name: chainNameFor(chainId),
    shop,
    hook: shop.hook,
    pricing,
    preventOverspending,
    status,
  };
  let availableTargets = [currentTarget];
  let selectedChainIds = new Set([chainId]);
  const allLinkedChains = [];
  const seenLinked = new Set([chainId]);
  allLinkedChains.push({ chainId, projectId, name: chainNameFor(chainId) });
  for (const peer of linkedChains || []) {
    const cid = Number(peer && peer.id);
    if (!cid || seenLinked.has(cid)) continue;
    seenLinked.add(cid);
    allLinkedChains.push({
      chainId: cid,
      projectId: BigInt(peer.projectId != null ? peer.projectId : projectId),
      name: peer.name || chainNameFor(cid),
    });
  }
  const unavailableReasons = new Map();
  let checkingPeers = !safeConnected && allLinkedChains.length > 1 && typeof loadChainShop === 'function';
  const chosenTargets = () => availableTargets.filter((t) => selectedChainIds.has(t.chainId));
  const activeRules = () => combineCommunityRules((chosenTargets().length ? chosenTargets() : [currentTarget]).map((t) => t.status));

  const initialRules = activeRules();
  const body = el('div', 'community-modal-body');
  const subtitle = el('p', 'community-modal-sub');
  subtitle.textContent = 'Set the price and how each sale is split. You must buy the first copy.';
  body.appendChild(subtitle);

  // Pending Relayr recovery banner (blocks new/edited posts until pending bundle settles or clears).
  const pendingBanner = el('div', 'modal-status pending');
  pendingBanner.style.display = 'none';
  const pendingText = el('div');
  const resumeBtn = el('button', 'create-btn');
  resumeBtn.type = 'button';
  resumeBtn.textContent = 'Resume';
  resumeBtn.style.marginTop = '8px';
  pendingBanner.append(pendingText, resumeBtn);
  body.appendChild(pendingBanner);

  // Framed item card matching native Add item UX.
  const card = el('div', 'community-item-card');
  const topRow = el('div', 'community-item-top');

  // Media upload column (left)
  let chosenFile = null;
  let previewUrl = null;
  const mediaCol = el('div', 'community-media-col');
  const mediaBox = el('div', 'community-media-box');
  const mediaPlaceholder = el('span', 'community-media-placeholder');
  mediaPlaceholder.textContent = '🖼️';
  const picPreview = document.createElement('img');
  picPreview.className = 'community-pic-preview'; picPreview.alt = ''; picPreview.style.display = 'none';
  const fileTile = el('span', 'community-media-file'); fileTile.style.display = 'none';
  const fileEmoji = el('span', 'community-media-emoji');
  const fileName = el('span', 'community-media-name');
  fileTile.append(fileEmoji, fileName);
  mediaBox.append(mediaPlaceholder, picPreview, fileTile);

  const mediaLabel = el('label', 'create-btn secondary community-media-btn');
  const mediaBtnText = el('span'); mediaBtnText.textContent = 'Upload media';
  const picInput = document.createElement('input');
  picInput.type = 'file'; picInput.accept = SHOP_MEDIA_ACCEPT; picInput.className = 'community-media-input';
  mediaLabel.append(mediaBtnText, picInput);
  mediaCol.append(mediaBox, mediaLabel);

  // Fields column (right): Name + Price / Supply / Your share
  const fieldsCol = el('div', 'community-item-fields');
  const nameInput = document.createElement('input');
  nameInput.type = 'text'; nameInput.maxLength = SHOP_ITEM_NAME_MAX; nameInput.placeholder = 'Item name';
  nameInput.setAttribute('aria-label', 'Item name');
  nameInput.className = 'field create-input';

  const priceField = el('label', 'community-field');
  const priceLbl = el('span', 'community-field-label'); priceLbl.textContent = `Price (${pricing.symbol})`;
  const priceInput = document.createElement('input');
  priceInput.inputMode = 'decimal'; priceInput.className = 'field create-input';
  priceField.append(priceLbl, priceInput);

  const supplyWrap = el('div', 'community-field');
  const limitedLabel = document.createElement('label');
  limitedLabel.className = 'community-field-label';
  limitedLabel.style.cssText = 'display:inline-flex;align-items:center;gap:8px;cursor:pointer;margin-top:4px;';
  const limitedCheck = document.createElement('input');
  limitedCheck.type = 'checkbox';
  const initialUnlimitedAllowed = initialRules.maximumTotalSupply === 0 || initialRules.maximumTotalSupply >= TIER_UNLIMITED_SUPPLY;
  limitedCheck.checked = !initialUnlimitedAllowed;
  const limitedText = document.createElement('span');
  limitedText.textContent = 'Limited supply';
  limitedLabel.append(limitedCheck, limitedText);

  const supplyCapLbl = el('span', 'community-field-label');
  supplyCapLbl.style.display = 'none';

  const supplyInput = document.createElement('input');
  supplyInput.type = 'text';
  supplyInput.inputMode = 'numeric';
  supplyInput.maxLength = 10;
  supplyInput.placeholder = '100';
  supplyInput.setAttribute('aria-label', 'Quantity');
  supplyInput.className = 'field create-input';
  supplyInput.value = String(
    initialRules.maximumTotalSupply > 0 && initialRules.maximumTotalSupply < TIER_UNLIMITED_SUPPLY
      ? Math.max(initialRules.minimumTotalSupply, Math.min(100, initialRules.maximumTotalSupply))
      : Math.max(100, initialRules.minimumTotalSupply),
  );
  supplyWrap.append(limitedLabel, supplyCapLbl, supplyInput);

  fieldsCol.append(nameInput, priceField, supplyWrap);
  topRow.append(mediaCol, fieldsCol);

  const descInput = document.createElement('textarea');
  descInput.rows = 2; descInput.maxLength = SHOP_ITEM_DESCRIPTION_MAX; descInput.placeholder = 'Short description (optional)';
  descInput.setAttribute('aria-label', 'Short description (optional)');
  descInput.className = 'field create-input';

  // Full-fidelity Split sales router (reuses Juicescan's addSplitRecipientRow).
  const splitsBox = el('div', 'community-chains-box');
  const splitsHead = el('div', 'community-chains-head');
  const splitsLbl = el('span', 'community-field-label'); splitsLbl.textContent = 'Split sales';
  const splitsSelfBtn = el('button', 'community-chains-all'); splitsSelfBtn.type = 'button'; splitsSelfBtn.textContent = 'Route to myself';
  const splitsTotalEl = el('span', 'community-splits-total');
  splitsHead.append(splitsLbl, splitsSelfBtn, splitsTotalEl);
  const splitsSub = el('p', 'community-modal-hint');
  const splitsRowsBox = el('div', 'splits-edit-rows');
  const splitRows = [];
  const addSplitBtn = el('button', 'operator-cta splits-edit-add'); addSplitBtn.type = 'button'; addSplitBtn.textContent = '+ Add a recipient';
  const splitsCreditNote = el('p', 'create-banner');
  splitsCreditNote.textContent = 'Splits apply to new payments. Shop credit purchases may bring in no new payment to divide.';
  splitsCreditNote.style.display = 'none';
  splitsBox.append(splitsHead, splitsSub, splitsRowsBox, addSplitBtn, splitsCreditNote);

  const hint = el('p', 'community-modal-hint');
  card.append(topRow, descInput, splitsBox, hint);
  body.appendChild(card);

  const chainOptList = allLinkedChains.map((c) => ({ id: c.chainId, name: c.name }));
  function addCommunitySplitRow(prefill) {
    if (!splitTools || typeof splitTools.addRow !== 'function') return;
    splitTools.addRow(splitsRowsBox, splitRows, {
      chains: chainOptList,
      chainId,
      projectId: Number(projectId),
      projectSymbol: project.tokenSymbol,
      allowProjectBalanceMode: true,
      allowCaller: false,
      allowLpHook: false,
      allowSticky: false,
      prefill,
      onChange: () => { clearStatus(); refreshRuleUi(); },
    });
    clearStatus();
    refreshRuleUi();
  }
  addSplitBtn.addEventListener('click', (e) => {
    e.preventDefault();
    if (busy) return;
    addCommunitySplitRow();
  });
  splitsSelfBtn.addEventListener('click', (e) => {
    e.preventDefault();
    const acct = getAccount();
    if (busy || !acct) return;
    const maxS = Number(activeRules().maximumSplitPercent || 0) / 1e7;
    addCommunitySplitRow({ pct: String(Math.min(10, maxS)), beneficiary: acct });
  });

  // Bottom "Add on" chain selector (always visible so open/closed chains are clear).
  const chainsBox = el('div', 'community-chains-box');
  const chainsHead = el('div', 'community-chains-head');
  const chainsLbl = el('span', 'community-field-label'); chainsLbl.textContent = 'Add on';
  const chainsAllBtn = el('button', 'community-chains-all'); chainsAllBtn.type = 'button';
  chainsAllBtn.style.display = 'none';
  chainsHead.append(chainsLbl, chainsAllBtn);
  const chainsPills = el('div', 'community-chain-pills');
  chainsPills.setAttribute('role', 'group');
  chainsPills.setAttribute('aria-label', 'Chains to add item on');
  const chainsNote = el('p', 'community-modal-hint');
  const chainsStatus = el('p', 'community-modal-hint');
  chainsBox.append(chainsHead, chainsPills, chainsNote, chainsStatus);
  body.appendChild(chainsBox);

  // Create persistent chain pill buttons once so toggling or async peer discovery preserves keyboard focus.
  const chainButtons = new Map();
  allLinkedChains.forEach((entry) => {
    const pill = el('button', 'community-chain-pill');
    pill.type = 'button';
    pill.textContent = entry.name;
    pill.addEventListener('click', () => {
      const isOpen = !safeConnected
        ? availableTargets.some((t) => t.chainId === entry.chainId)
        : entry.chainId === chainId;
      if (!isOpen || busy || currentPendingRelayr()) return;
      if (selectedChainIds.has(entry.chainId)) {
        if (selectedChainIds.size > 1) selectedChainIds.delete(entry.chainId);
      } else {
        selectedChainIds.add(entry.chainId);
      }
      clearStatus();
      refreshRuleUi();
    });
    chainsPills.appendChild(pill);
    chainButtons.set(entry.chainId, pill);
  });

  const statusBox = el('div', 'modal-status'); statusBox.style.display = 'none';
  body.appendChild(statusBox);

  const foot = el('div', 'community-modal-foot');
  const cancelBtn = el('button', 'create-btn secondary'); cancelBtn.textContent = 'Cancel';
  const submitBtn = el('button', 'create-btn'); submitBtn.textContent = getAccount() ? 'Review' : 'Connect wallet';
  foot.append(cancelBtn, submitBtn);
  body.appendChild(foot);

  let busy = false;
  let closed = false;
  let pinnedDigest = null;
  let pinnedKey = '';

  function currentPendingRelayr() {
    if (typeof loadPendingRelayr !== 'function') return null;
    try { return loadPendingRelayr(projectPostScope) || null; } catch (_) { return null; }
  }
  function currentPendingDirect(acct) {
    if (!acct || typeof hasPendingDirect !== 'function') return false;
    try { return !!hasPendingDirect(projectPostScope, acct); } catch (_) { return false; }
  }

  function refreshRuleUi() {
    const pendingSession = currentPendingRelayr();
    const pendingDirect = currentPendingDirect(getAccount());
    const hasPending = !!pendingSession || pendingDirect;
    if (hasPending) {
      const chainNames = pendingSession && Array.isArray(pendingSession.chains) && pendingSession.chains.length
        ? pendingSession.chains.map((c) => c.name || chainNameFor(c.id)).join(', ')
        : 'multiple chains';
      pendingText.textContent = pendingSession
        ? `A previous multi-chain item submission is pending on ${chainNames}. Resume or clear it before adding another item.`
        : 'A previous multi-chain item submission has unsettled direct transactions. Re-submit the original selection to finish verifying it.';
      resumeBtn.style.display = pendingSession ? '' : 'none';
      resumeBtn.disabled = busy;
      pendingBanner.style.display = '';
      submitBtn.disabled = busy || !!pendingSession;
    } else {
      pendingBanner.style.display = 'none';
      submitBtn.disabled = busy;
    }
    const picked = chosenTargets();
    const rules = activeRules();
    const maxShare = Number(rules.maximumSplitPercent || 0) / 1e7;
    const unlimitedAllowed = rules.maximumTotalSupply === 0 || rules.maximumTotalSupply >= TIER_UNLIMITED_SUPPLY;
    if (!unlimitedAllowed) limitedCheck.checked = true;
    limitedLabel.style.display = unlimitedAllowed ? 'inline-flex' : 'none';
    limitedText.textContent = picked.length > 1 ? 'Limited supply (on each chain)' : 'Limited supply';
    limitedCheck.disabled = busy || !!pendingSession;
    supplyCapLbl.style.display = unlimitedAllowed ? 'none' : '';
    if (!unlimitedAllowed) supplyCapLbl.textContent = `Limited supply (up to ${rules.maximumTotalSupply.toLocaleString()})`;
    supplyInput.style.display = limitedCheck.checked || !unlimitedAllowed ? '' : 'none';
    supplyInput.disabled = busy || !!pendingSession;
    priceInput.placeholder = rules.minimumPrice > 1n ? formatUnits(rules.minimumPrice, pricing.decimals) : '0.01';
    const hasSplitTools = !!(splitTools && typeof splitTools.addRow === 'function');
    splitsBox.style.display = hasSplitTools ? '' : 'none';
    if (hasSplitTools) {
      const splitTotal = splitRows.reduce((sum, rec) => {
        const val = parseFloat(rec.pct && rec.pct.value);
        return Number.isFinite(val) && val > 0 ? sum + val : sum;
      }, 0);
      splitsSub.textContent = maxShare > 0
        ? `Route up to ${pctLabel(rules.maximumSplitPercent)} of each sale to accounts, Juicebox projects, or hooks.`
        : 'This shop does not allow sale splits on community items.';
      const showSelf = splitRows.length === 0 && !!getAccount() && maxShare > 0;
      splitsSelfBtn.style.display = showSelf ? '' : 'none';
      splitsSelfBtn.disabled = busy || !!pendingSession;
      if (splitRows.length > 0) {
        splitsTotalEl.style.display = '';
        splitsTotalEl.textContent = `${+splitTotal.toFixed(2)}% of ${pctLabel(rules.maximumSplitPercent)} max`;
        splitsTotalEl.classList.toggle('over', splitTotal > maxShare + 1e-9);
      } else {
        splitsTotalEl.style.display = 'none';
      }
      addSplitBtn.style.display = maxShare > 0 ? '' : 'none';
      addSplitBtn.disabled = busy || !!pendingSession;
      splitsRowsBox.querySelectorAll('input, select, button').forEach((ctrl) => {
        ctrl.disabled = busy || !!pendingSession;
      });
      splitsCreditNote.style.display = splitRows.length > 0 ? '' : 'none';
    }
    const allCroptopSelf = (picked.length ? picked : [currentTarget]).every((t) => t.projectId === CROPTOP_PROJECT_ID);
    hint.textContent = allCroptopSelf ? '' : 'Croptop adds a 5% fee.';
    hint.style.display = allCroptopSelf ? 'none' : '';
    picInput.disabled = busy;
    mediaLabel.classList.toggle('disabled', busy);
    if (!safeConnected && availableTargets.length > 1) {
      chainsAllBtn.style.display = '';
      const allSelected = availableTargets.every((t) => selectedChainIds.has(t.chainId));
      chainsAllBtn.textContent = allSelected ? `Only ${chainNameFor(chainId)}` : 'All open chains';
      chainsAllBtn.disabled = busy || !!pendingSession;
    } else {
      chainsAllBtn.style.display = 'none';
    }
    allLinkedChains.forEach((entry) => {
      const pill = chainButtons.get(entry.chainId);
      if (!pill) return;
      const isOpen = !safeConnected
        ? availableTargets.some((t) => t.chainId === entry.chainId)
        : entry.chainId === chainId;
      const active = isOpen && selectedChainIds.has(entry.chainId);
      const reason = unavailableReasons.get(entry.chainId);
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
      pill.disabled = !isOpen || busy || !!pendingSession;
      pill.title = isOpen
        ? ''
        : safeConnected
          ? 'Safe wallets add items one chain at a time.'
          : checkingPeers
            ? `Checking ${entry.name}…`
            : reason === 'closed'
              ? `Community items are not open on ${entry.name}.`
              : reason === 'no-shop'
                ? `No compatible shop on ${entry.name}.`
                : reason === 'incompatible'
                  ? `${entry.name} uses a different shop currency.`
                  : `Couldn’t read the shop on ${entry.name}.`;
    });
    if (!safeConnected && availableTargets.length > 1) {
      chainsNote.style.display = '';
      chainsNote.textContent = picked.length > 1
        ? 'You must buy the first copy on each chain you choose. Multi-chain items bundle into one payment when supported.'
        : 'You must buy the first copy on each chain you choose.';
    } else {
      chainsNote.style.display = 'none';
      chainsNote.textContent = '';
    }
    const statusParts = [];
    if (safeConnected && allLinkedChains.length > 1) {
      statusParts.push('Safe wallets add items one chain at a time.');
    }
    if (checkingPeers) {
      statusParts.push('Checking other chains…');
    } else {
      const closedNames = allLinkedChains.filter((c) => unavailableReasons.get(c.chainId) === 'closed').map((c) => c.name);
      const noShopNames = allLinkedChains.filter((c) => unavailableReasons.get(c.chainId) === 'no-shop').map((c) => c.name);
      const incompatibleNames = allLinkedChains.filter((c) => unavailableReasons.get(c.chainId) === 'incompatible').map((c) => c.name);
      const unreadableNames = allLinkedChains.filter((c) => unavailableReasons.get(c.chainId) === 'unavailable').map((c) => c.name);
      if (closedNames.length) statusParts.push(`Community items are not open on ${closedNames.join(', ')}.`);
      if (noShopNames.length) statusParts.push(`No compatible shop on ${noShopNames.join(', ')}.`);
      if (incompatibleNames.length) statusParts.push(`Different shop currency on ${incompatibleNames.join(', ')}.`);
      if (unreadableNames.length) statusParts.push(`Couldn’t read the shop on ${unreadableNames.join(', ')}.`);
    }
    chainsStatus.textContent = statusParts.join(' ');
    chainsStatus.style.display = statusParts.length ? '' : 'none';
  }

  chainsAllBtn.addEventListener('click', () => {
    if (busy || availableTargets.length < 2) return;
    const allSelected = availableTargets.every((t) => selectedChainIds.has(t.chainId));
    selectedChainIds = new Set(allSelected ? [chainId] : availableTargets.map((t) => t.chainId));
    clearStatus();
    refreshRuleUi();
  });

  const modal = openDialog('Add an item', {
    canClose: () => !busy,
    onClose: () => {
      closed = true;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
  });
  modal.panel.appendChild(body);
  refreshRuleUi();

  // Discover eligible open peer chains without delaying initial modal open (EOA wallets only).
  if (!safeConnected && allLinkedChains.length > 1 && typeof loadChainShop === 'function') {
    const peerChains = allLinkedChains.filter((c) => c.chainId !== chainId);
    Promise.all(peerChains.map(async (peer) => {
      try {
        const peerShop = await loadChainShop(peer.chainId);
        if (!peerShop || !peerShop.hook || !peerShop.purchasable || !peerShop.pricing) {
          return { kind: 'unavailable', chainId: peer.chainId, reason: 'no-shop' };
        }
        if (peerShop.pricing.currency !== pricing.currency || peerShop.pricing.decimals !== pricing.decimals) {
          return { kind: 'unavailable', chainId: peer.chainId, reason: 'incompatible' };
        }
        const peerStatus = await readCommunityStatus(clientForChain(peer.chainId), {
          chainId: peer.chainId,
          projectId: peer.projectId,
          hook: peerShop.hook,
        });
        if (!communityOpen(peerStatus)) {
          return { kind: 'unavailable', chainId: peer.chainId, reason: 'closed' };
        }
        return {
          kind: 'target',
          target: {
            chainId: peer.chainId,
            projectId: peer.projectId,
            name: peer.name,
            shop: peerShop,
            hook: peerShop.hook,
            pricing: peerShop.pricing,
            preventOverspending: !!(peerShop.configFlags && peerShop.configFlags.preventOverspending),
            status: peerStatus,
          },
        };
      } catch (_) {
        return { kind: 'unavailable', chainId: peer.chainId, reason: 'unavailable' };
      }
    })).then((resolved) => {
      if (closed) return;
      checkingPeers = false;
      unavailableReasons.clear();
      const extras = [];
      for (const item of resolved) {
        if (item.kind === 'target') extras.push(item.target);
        else unavailableReasons.set(item.chainId, item.reason);
      }
      availableTargets = [currentTarget, ...extras];
      refreshRuleUi();
    }).catch(() => {
      if (closed) return;
      checkingPeers = false;
      refreshRuleUi();
    });
  }

  function setError(msg) {
    statusBox.className = 'modal-status error';
    statusBox.textContent = msg;
    statusBox.style.display = '';
  }
  function setPending(msg, level) {
    statusBox.className = level === 'error' ? 'modal-status error' : level === 'success' ? 'modal-status ok' : 'modal-status pending';
    statusBox.textContent = msg;
    statusBox.style.display = '';
  }
  setPending.element = statusBox;
  function clearStatus() { statusBox.style.display = 'none'; statusBox.textContent = ''; }

  resumeBtn.addEventListener('click', async () => {
    if (busy || typeof runMultichain !== 'function') return;
    let account = getAccount();
    if (!account) {
      try { await connect(); account = getAccount(); } catch (e) { setError(errMessage(e, 'Connect a wallet to continue.')); return; }
      if (!account) return;
    }
    if (!currentPendingRelayr()) { refreshRuleUi(); return; }
    busy = true;
    submitBtn.disabled = true; cancelBtn.disabled = true; resumeBtn.disabled = true;
    clearStatus();
    try {
      await runMultichain([], account, () => { throw new Error('Saved request missing.'); }, 1_000_000n, setPending, {
        pendingScope: projectPostScope,
      });
      busy = false;
      if (onRefresh) await onRefresh();
      modal.close();
    } catch (error) {
      busy = false;
      cancelBtn.disabled = false;
      refreshRuleUi();
      setError(errMessage(error, 'Could not resume the pending submission.'));
    }
  });

  function renderMediaState() {
    if (previewUrl) {
      picPreview.src = previewUrl;
      picPreview.style.display = '';
      mediaPlaceholder.style.display = 'none';
      fileTile.style.display = 'none';
      mediaBox.classList.add('has-media');
      mediaBtnText.textContent = 'Change media';
    } else if (chosenFile) {
      picPreview.style.display = 'none';
      picPreview.removeAttribute('src');
      mediaPlaceholder.style.display = 'none';
      fileEmoji.textContent = mediaEmoji(mediaTypeForFile(chosenFile));
      fileName.textContent = chosenFile.name || 'file';
      fileTile.style.display = '';
      mediaBox.classList.add('has-media');
      mediaBtnText.textContent = 'Change media';
    } else {
      picPreview.style.display = 'none';
      picPreview.removeAttribute('src');
      fileTile.style.display = 'none';
      mediaPlaceholder.style.display = '';
      mediaBox.classList.remove('has-media');
      mediaBtnText.textContent = 'Upload media';
    }
  }

  picInput.addEventListener('change', () => {
    const pickedFile = picInput.files && picInput.files[0] ? picInput.files[0] : null;
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
    pinnedDigest = null;
    if (!pickedFile) {
      chosenFile = null;
      renderMediaState();
      clearStatus();
      return;
    }
    if (pickedFile.size === 0) {
      picInput.value = '';
      chosenFile = null;
      renderMediaState();
      setError('This file is empty. Choose another file.');
      return;
    }
    if (!mediaAllowed(pickedFile)) {
      picInput.value = '';
      chosenFile = null;
      renderMediaState();
      setError('Choose an image, video, audio, PDF, or text file.');
      return;
    }
    if (pickedFile.size > MAX_MEDIA_BYTES) {
      picInput.value = '';
      chosenFile = null;
      renderMediaState();
      setError('Media must be 25 MB or smaller.');
      return;
    }
    chosenFile = pickedFile;
    if (mediaTypeForFile(chosenFile).startsWith('image/')) {
      previewUrl = URL.createObjectURL(chosenFile);
    }
    renderMediaState();
    clearStatus();
  });
  [nameInput, descInput, priceInput, supplyInput].forEach((input) => {
    input.addEventListener('input', () => clearStatus());
  });
  limitedCheck.addEventListener('change', () => {
    clearStatus();
    refreshRuleUi();
  });
  cancelBtn.addEventListener('click', () => { if (!busy) modal.close(); });

  submitBtn.addEventListener('click', async () => {
    if (busy) return;
    let account = getAccount();
    if (!account) {
      try { await connect(); account = getAccount(); } catch (e) { setError(errMessage(e, 'Connect a wallet to continue.')); return; }
      if (!account) return;
      submitBtn.textContent = 'Review';
    }
    clearStatus();
    if (currentPendingRelayr()) {
      refreshRuleUi();
      setError('Resume or clear the pending multi-chain submission before adding another item.');
      return;
    }
    const picked = chosenTargets();
    if (picked.length !== selectedChainIds.size || !picked.length) {
      setError('A selected chain is no longer open. Choose your chains again.');
      return;
    }
    const rules = activeRules();
    if (rules.supplyConflict) {
      setError('The selected chains have incompatible supply rules. Choose a smaller set of chains.');
      return;
    }
    const minSupply = rules.minimumTotalSupply;
    const maxSupply = rules.maximumTotalSupply;
    const maxShare = Number(rules.maximumSplitPercent || 0) / 1e7;
    // Strict visual form order: Media -> Name -> Price -> Supply -> Split sales.
    if (!chosenFile) { setError('Choose media.'); return; }
    const itemName = nameInput.value.trim();
    if (!itemName) { setError('Name the item.'); return; }
    let parsedPrice;
    try { parsedPrice = exactCommunityUnits(priceInput.value, pricing.decimals); }
    catch (e) { setError(e.message === 'Too many decimal places.' ? `Price can have at most ${pricing.decimals} decimals.` : 'Enter a price.'); return; }
    if (parsedPrice <= 0n || parsedPrice >= 1n << 104n) { setError('Enter a price.'); return; }
    if (parsedPrice < rules.minimumPrice) {
      setError(`The price must be at least ${formatShopPrice(shop, rules.minimumPrice, chainId)}.`);
      return;
    }
    const unlimitedAllowed = maxSupply === 0 || maxSupply >= TIER_UNLIMITED_SUPPLY;
    const isUnlimited = unlimitedAllowed && !limitedCheck.checked;
    let count;
    if (isUnlimited) {
      count = TIER_UNLIMITED_SUPPLY;
    } else {
      const rawSupply = supplyInput.value.trim();
      if (!/^\d+$/.test(rawSupply)) {
        setError('Enter a whole number for supply.');
        return;
      }
      count = Number(rawSupply);
      if (!Number.isSafeInteger(count) || count < 1 || count >= TIER_UNLIMITED_SUPPLY) {
        setError(`Limited supply must be between 1 and ${(TIER_UNLIMITED_SUPPLY - 1).toLocaleString()}.`);
        return;
      }
    }
    if (count < minSupply) { setError(`Supply must be at least ${minSupply}.`); return; }
    if (maxSupply > 0 && count > maxSupply) { setError(`Supply can be at most ${maxSupply}.`); return; }

    // Parse and validate split rows.
    const activeSplitRows = splitRows.filter((rec) => !(rec.isEmpty && rec.isEmpty()));
    if (activeSplitRows.length > 0 && maxShare === 0) {
      setError('This shop does not allow sale splits on community items. Remove the split rows to continue.');
      return;
    }
    const splitDefs = [];
    let splitTotalPct = 0;
    const pickedChainIds = picked.map((t) => t.chainId);
    const materialize = (splitTools && splitTools.materialize) || ((val) => (typeof val === 'function' ? val(chainId) : val));
    const isZeroish = (splitTools && splitTools.isZeroish) || ((a) => !a || /^0x0{40}$/i.test(a));
    for (let si = 0; si < activeSplitRows.length; si++) {
      const rec = activeSplitRows[si];
      const sp = parseFloat(rec.pct && rec.pct.value);
      if (!(sp > 0)) { setError(`Split ${si + 1}: enter a percentage above 0.`); return; }
      let parsedSplit;
      let hookVal = ZERO_ADDRESS;
      try {
        parsedSplit = rec.parse(pickedChainIds);
        if (rec.type === 'hook') hookVal = rec.hookAddr(pickedChainIds);
      } catch (e) {
        setError(`Split ${si + 1}: ${errMessage(e, 'finish this split recipient.')}`);
        return;
      }
      splitTotalPct += sp;
      for (let ci = 0; ci < picked.length; ci++) {
        const cid = picked[ci].chainId;
        let benef;
        let hk;
        try {
          benef = materialize(parsedSplit.beneficiary, cid);
          if (rec.type === 'hook') hk = materialize(hookVal, cid);
        } catch (e) {
          setError(`Split ${si + 1}: ${errMessage(e, `finish this split recipient on ${picked[ci].name}.`)}`);
          return;
        }
        const isHook = rec.type === 'hook';
        if (!/^0x[0-9a-fA-F]{40}$/.test(String(benef || '')) || (!isHook && !parsedSplit.preferAddToBalance && isZeroish(benef))) {
          setError(`Split ${si + 1}: enter a valid beneficiary on ${picked[ci].name}.`);
          return;
        }
        if (isHook && (!/^0x[0-9a-fA-F]{40}$/.test(String(hk || '')) || isZeroish(hk))) {
          setError(`Split ${si + 1}: enter a valid split hook on ${picked[ci].name}.`);
          return;
        }
      }
      splitDefs.push({
        pct: sp,
        type: rec.type,
        projectId: BigInt(parsedSplit.projectId || 0n),
        beneficiary: parsedSplit.beneficiary,
        preferAddToBalance: !!parsedSplit.preferAddToBalance,
        hook: rec.type === 'hook' ? hookVal : null,
      });
    }
    const splitPercent = Math.round((splitTotalPct / 100) * 1e9);
    if (splitDefs.length > 0 && splitPercent < 1) {
      setError('Sale split total is too small to encode.');
      return;
    }
    if (splitTotalPct > maxShare + 1e-9 || splitPercent > rules.maximumSplitPercent) {
      setError(`Sale splits can be up to ${pctLabel(rules.maximumSplitPercent)}.`);
      return;
    }
    let relativeShares = [];
    if (splitDefs.length) {
      try {
        relativeShares = splitTools.shares(splitDefs, splitTotalPct);
        if (relativeShares.some((s) => !(s > 0))) {
          setError('One split share is too small to encode. Increase it or remove it.');
          return;
        }
      } catch (e) {
        setError(errMessage(e, 'Check your split percentages.'));
        return;
      }
    }

    if (picked.length === 1 && currentPendingDirect(account)) {
      refreshRuleUi();
      setError('A multi-chain submission has unsettled direct transactions. Resume that selection first.');
      return;
    }

    busy = true;
    submitBtn.disabled = true; cancelBtn.disabled = true; refreshRuleUi();
    try {
      // Resolve cross-chain project IDs (for both project splits and custom hooks carrying a project ID),
      // verify destination ETH terminals for project splits, and verify custom split hooks on every selected chain.
      for (let di = 0; di < splitDefs.length; di++) {
        const def = splitDefs[di];
        if ((def.type === 'project' || (def.type === 'hook' && picked.length > 1)) && def.projectId > 0n) {
          if (def.type === 'project') {
            setPending(`Resolving project #${def.projectId}…`);
            const info = await splitTools.resolveProject(def.projectId.toString(), chainId);
            if (!info) throw new Error(`Couldn’t find project #${def.projectId}.`);
            for (let ci = 0; ci < picked.length; ci++) {
              const scid = picked[ci].chainId;
              if (!info.byChain || !info.byChain[scid]) {
                throw new Error(
                  (info.chainsUnverified ? `Couldn’t verify project #${def.projectId} on ` : `Project #${def.projectId} isn’t on `) + picked[ci].name + '.',
                );
              }
            }
            def.byChain = info.byChain;
          } else {
            // Custom hook with optional project ID on multi-chain: resolve if found, else fail explicitly when peers differ.
            const info = await splitTools.resolveProject(def.projectId.toString(), chainId);
            if (info && info.byChain) {
              for (let ci = 0; ci < picked.length; ci++) {
                const scid = picked[ci].chainId;
                if (!info.byChain[scid]) {
                  throw new Error(`Project #${def.projectId} for this hook isn’t on ${picked[ci].name}.`);
                }
              }
              def.byChain = info.byChain;
            }
          }
        }
      }
      for (let ci = 0; ci < picked.length; ci++) {
        const target = picked[ci];
        const hooksOnChain = splitDefs.filter((d) => d.hook).map((d) => materialize(d.hook, target.chainId));
        if (hooksOnChain.length) {
          const hookProblem = await splitHookProblem(hooksOnChain, [{ id: target.chainId, name: target.name }], clientForChain);
          if (hookProblem) throw new Error(hookProblem);
        }
        const projectIdsOnChain = [...new Set(
          splitDefs
            .filter((d) => d.type === 'project' && d.projectId > 0n)
            .map((d) => BigInt(d.byChain[target.chainId])),
        )];
        if (projectIdsOnChain.length) {
          const directory = getAddress('JBDirectory', target.chainId);
          const targetClient = clientForChain(target.chainId);
          for (const pid of projectIdsOnChain) {
            const terminal = await targetClient.readContract({
              address: directory,
              abi: DIRECTORY_READ_ABI,
              functionName: 'primaryTerminalOf',
              args: [pid, NATIVE_TOKEN],
            });
            if (sameAddress(terminal, ZERO_ADDRESS)) {
              throw new Error(`No ETH terminal for project #${pid} on ${target.name}. Choose a project that accepts ETH on each selected chain.`);
            }
          }
        }
      }
      function splitsForChain(cid) {
        if (!splitDefs.length) return [];
        return splitDefs.map((d, i) => {
          if (d.type === 'hook') {
            return {
              percent: relativeShares[i],
              projectId: d.byChain && d.byChain[cid] ? BigInt(d.byChain[cid]) : d.projectId,
              beneficiary: materialize(d.beneficiary, cid),
              preferAddToBalance: false,
              lockedUntil: LOCKED_FOREVER,
              hook: splitTools.requireHook(materialize(d.hook, cid)),
            };
          }
          return {
            percent: relativeShares[i],
            projectId: d.type === 'project' ? BigInt(d.byChain[cid]) : 0n,
            beneficiary: materialize(d.beneficiary, cid),
            preferAddToBalance: !!d.preferAddToBalance,
            lockedUntil: LOCKED_FOREVER,
            hook: ZERO_ADDRESS,
          };
        });
      }

      setPending('Checking shop rules and pricing…');
      const entries = await Promise.all(picked.map(async (target) => {
        const liveClient = clientForChain(target.chainId);
        const live = await readCommunityStatus(liveClient, {
          chainId: target.chainId, projectId: target.projectId, hook: target.hook,
        });
        if (!communityOpen(live)) throw new Error(`The shop on ${target.name} no longer takes community items.`);
        const liveMinSupply = Math.max(1, live.minimumTotalSupply || 1);
        if (
          parsedPrice < live.minimumPrice ||
          count < liveMinSupply ||
          (live.maximumTotalSupply > 0 && count > live.maximumTotalSupply) ||
          splitPercent > live.maximumSplitPercent
        ) {
          throw new Error(`The shop on ${target.name} changed its rules for community items.`);
        }
        const quote = await quotePost(liveClient, {
          chainId: target.chainId,
          projectId: target.projectId,
          hook: target.hook,
          price: parsedPrice,
          pricing: target.pricing,
          preventOverspending: target.preventOverspending,
        });
        return { target, quote, splits: splitsForChain(target.chainId) };
      }));
      const splitSummary = summarizeEncodedSplits(entries, splitPercent);

      const metaKey = `${chosenFile.name}:${chosenFile.size}:${chosenFile.lastModified}:${itemName}:${descInput.value.trim()}`;
      if (!pinnedDigest || pinnedKey !== metaKey) {
        setPending('Uploading media…');
        const resolvedType = mediaTypeForFile(chosenFile);
        const isImage = resolvedType.startsWith('image/');
        const mediaUri = isImage
          ? await pinFile(chosenFile, chosenFile.name || 'community-item')
          : await pinMedia(chosenFile, chosenFile.name || 'community-item');
        const metaUri = await pinJson(build721TierMetadata({
          name: itemName,
          description: descInput.value.trim() || undefined,
          mediaUri,
          mediaType: resolvedType,
          categoryName: 'Community added',
        }), `${itemName}-community-item`);
        pinnedDigest = encodeIpfsUriToBytes32(metaUri);
        pinnedKey = metaKey;
      }

      const resumingDirect = entries.length > 1 && currentPendingDirect(account);
      if (!resumingDirect) {
        await Promise.all(entries.map(async ({ target }) => {
          if (await readPostedTierId(clientForChain(target.chainId), target.chainId, target.hook, pinnedDigest)) {
            throw new Error(entries.length > 1
              ? `This exact item is already in the shop on ${target.name}. Change its name or media.`
              : 'This exact item is already in the shop. Change its name or media.');
          }
        }));
      }

      const currentAccount = getAccount();
      if (!currentAccount || currentAccount.toLowerCase() !== account.toLowerCase()) {
        throw new Error('The connected wallet changed. Review again.');
      }

      async function reverifyEntry(entry) {
        const liveAccount = getAccount();
        if (!liveAccount || liveAccount.toLowerCase() !== account.toLowerCase()) {
          throw new Error('The connected wallet changed. Review again.');
        }
        const liveClient = clientForChain(entry.target.chainId);
        const recheck = await readCommunityStatus(liveClient, {
          chainId: entry.target.chainId, projectId: entry.target.projectId, hook: entry.target.hook,
        });
        if (!communityOpen(recheck)) throw new Error(`The shop on ${entry.target.name} no longer takes community items.`);
        const liveMinSupply = Math.max(1, recheck.minimumTotalSupply || 1);
        if (
          parsedPrice < recheck.minimumPrice ||
          count < liveMinSupply ||
          (recheck.maximumTotalSupply > 0 && count > recheck.maximumTotalSupply) ||
          splitPercent > recheck.maximumSplitPercent
        ) {
          throw new Error(`The shop on ${entry.target.name} changed its rules for community items. Review again.`);
        }
        if (await readPostedTierId(liveClient, entry.target.chainId, entry.target.hook, pinnedDigest)) {
          throw new Error(`This exact item is already in the shop on ${entry.target.name}. Change its name or media.`);
        }
        const liveQuote = await quotePost(liveClient, {
          chainId: entry.target.chainId,
          projectId: entry.target.projectId,
          hook: entry.target.hook,
          price: parsedPrice,
          pricing: entry.target.pricing,
          preventOverspending: entry.target.preventOverspending,
        });
        if (entry.target.preventOverspending
          ? liveQuote.value !== entry.quote.value
          : liveQuote.price + liveQuote.fee > entry.quote.value) {
          throw new Error(`The ETH price moved on ${entry.target.name}. Review again.`);
        }
      }

      if (entries.length === 1 || typeof runMultichain !== 'function') {
        const [{ target, quote, splits: entrySplits }] = entries;
        const request = buildPostItemRequest({
          chainId: target.chainId,
          hook: target.hook,
          poster: account,
          encodedIpfsUri: pinnedDigest,
          price: parsedPrice,
          supply: count,
          splitPercent,
          splits: entrySplits,
          value: quote.value,
        });

        clearStatus();
        const result = await runTx({
          chainId: target.chainId,
          address: request.address,
          abi: request.abi,
          functionName: request.functionName,
          args: request.args,
          value: request.value,
          contractName: 'CTPublisher',
          label: `Add ${itemName} and buy the first copy`,
          holdScope: `juicescan:community-post:${target.chainId}:${target.hook.toLowerCase()}:${pinnedDigest.toLowerCase()}`,
          confirmTitle: `Review your item on ${target.name}`,
          confirmText: 'Confirm & add',
          confirmDescription: 'Your item is added to this shop and its first copy is yours. The project can remove items.',
          confirmSteps: ['Add the item and buy its first copy'],
          confirmSummary: {
            action: `Add ${itemName}`,
            rows: [
              ['Item', itemName],
              ['Price', formatShopPrice(target.shop, parsedPrice, target.chainId)],
              ['Supply', count >= TIER_UNLIMITED_SUPPLY ? 'Unlimited' : String(count)],
              ['Sale splits', splitSummary],
              ['You pay', postPaymentSummary(quote)],
            ],
          },
          reverify: () => reverifyEntry({ target, quote }),
          onStatus: (m) => setPending(m),
        });

        busy = false;
        if (result.status === 'done' && onRefresh) await onRefresh();
        modal.close();
        return;
      }

      // Multi-chain posting via Juicescan's regular Relayr omnichain pipeline.
      const byChain = new Map();
      let totalEth = 0n;
      entries.forEach((entry) => {
        totalEth += entry.quote.value;
        const request = buildPostItemRequest({
          chainId: entry.target.chainId,
          hook: entry.target.hook,
          poster: account,
          encodedIpfsUri: pinnedDigest,
          price: parsedPrice,
          supply: count,
          splitPercent,
          splits: entry.splits,
          value: entry.quote.value,
        });
        byChain.set(entry.target.chainId, {
          to: request.address,
          data: encodeFunctionData({ abi: request.abi, functionName: request.functionName, args: request.args }),
          value: request.value,
          contract: 'CTPublisher',
          abi: request.abi,
          functionName: request.functionName,
          args: request.args,
          step: `Add ${itemName}`,
        });
      });

      clearStatus();
      const relayGasLimit = 1_000_000n + BigInt(splitDefs.length) * 35_000n > 3_000_000n
        ? 3_000_000n
        : 1_000_000n + BigInt(splitDefs.length) * 35_000n;
      await runMultichain(
        entries.map(({ target }) => ({ id: target.chainId, name: target.name })),
        account,
        (cid) => byChain.get(Number(cid)),
        relayGasLimit,
        setPending,
        {
          label: `Add ${itemName} on ${entries.length} chains`,
          title: `Review your item on ${entries.length} chains`,
          pendingScope: projectPostScope,
          summary: {
            action: `Add ${itemName}`,
            rows: [
              ['Item', itemName],
              ['Price', formatShopPrice(shop, parsedPrice, chainId)],
              ['Supply', count >= TIER_UNLIMITED_SUPPLY ? 'Unlimited' : String(count)],
              ['Sale splits', splitSummary],
              ...entries.map(({ target, quote }) => [`${target.name} first copy`, postPaymentSummary(quote)]),
              ['Total (before network fee)', `${exactEth(totalEth)} (buy first copy on each chain)`],
            ],
          },
          reverify: async (targetCid) => {
            if (targetCid != null) {
              const found = entries.find((e) => e.target.chainId === Number(targetCid));
              if (found) await reverifyEntry(found);
              return;
            }
            await Promise.all(entries.map(reverifyEntry));
          },
        },
      );

      busy = false;
      if (onRefresh) await onRefresh();
      modal.close();
    } catch (error) {
      busy = false;
      submitBtn.disabled = false; cancelBtn.disabled = false; refreshRuleUi();
      setError(errMessage(error, 'Could not add this item.'));
    }
  });
}

export function openCommunitySettingsModal({
  project,
  projectId: explicitProjectId,
  shop,
  status,
  formatShopPrice,
  onRefresh,
  linkedChains = [],
  loadChainShop = null,
  runAuth = null,
  loadPendingRelayr = null,
  hasPendingDirect = null,
}) {
  const chainId = Number(project.chainId);
  const projectId = BigInt(explicitProjectId != null ? explicitProjectId : project.projectId);
  const isRevnet = !!project.isRevnet;
  const pricing = shop.pricing;
  const clientForChain = (cid) => createPublicClientForChain(Number(cid));
  const client = () => clientForChain(chainId);
  const currentTarget = {
    chainId,
    projectId,
    name: chainNameFor(chainId),
    shop,
    hook: shop.hook,
    pricing,
    status,
  };
  const allLinkedChains = [];
  const seenLinked = new Set();
  for (const entry of [{ id: chainId, name: chainNameFor(chainId), projectId }, ...(linkedChains || [])]) {
    const cid = Number(entry.id != null ? entry.id : entry.chainId);
    if (!cid || seenLinked.has(cid)) continue;
    seenLinked.add(cid);
    allLinkedChains.push({
      chainId: cid,
      projectId: BigInt(entry.projectId != null ? entry.projectId : projectId),
      name: entry.name || chainNameFor(cid),
    });
  }
  const safeConnected = isSafeConnected();
  const hasPeers = !safeConnected && allLinkedChains.length > 1 && typeof loadChainShop === 'function' && typeof runAuth === 'function';
  const showChainSection = allLinkedChains.length > 1 && typeof loadChainShop === 'function' && typeof runAuth === 'function';
  let availableTargets = [currentTarget];
  const unavailableReasons = new Map();
  let checkingPeers = hasPeers;
  let selectedChainIds = new Set([chainId]);
  let touchedChains = false;
  const settingsScope = `community-settings:${chainId}:${projectId.toString()}`;

  function chosenTargets() {
    return availableTargets.filter((t) => selectedChainIds.has(t.chainId));
  }

  // A fresh read: a project that replaced its shop must not have the retired one updated.
  async function assertActiveShop(target) {
    if (typeof loadChainShop !== 'function') return;
    const fresh = await loadChainShop(target.chainId, true);
    if (!fresh || !sameAddress(fresh.hook, target.hook)) {
      throw new Error(`The shop on ${target.name} changed. Reopen settings to review again.`);
    }
  }

  const body = el('div', 'community-modal-body');
  const subtitle = el('p', 'community-modal-sub');
  subtitle.textContent = 'Anyone can add an item to your shop and keep up to this share of each sale. You can remove any item at any time.';
  body.appendChild(subtitle);

  const pendingBanner = el('div', 'community-pending-banner');
  pendingBanner.style.display = 'none';
  const pendingText = el('span', 'community-pending-text');
  const resumeBtn = el('button', 'operator-cta community-pending-btn');
  resumeBtn.type = 'button';
  resumeBtn.textContent = 'Resume';
  pendingBanner.append(pendingText, resumeBtn);
  body.appendChild(pendingBanner);

  const minField = el('label', 'community-field');
  const minLbl = el('span', 'community-field-label'); minLbl.textContent = `Minimum price (${pricing.symbol}, optional)`;
  const minInput = document.createElement('input');
  minInput.inputMode = 'decimal'; minInput.placeholder = 'Any'; minInput.className = 'field create-input';
  minInput.value = status.minimumPrice > 0n ? formatUnits(status.minimumPrice, pricing.decimals) : '';
  minField.append(minLbl, minInput);
  body.appendChild(minField);

  const shareField = el('label', 'community-field');
  const shareLbl = el('span', 'community-field-label'); shareLbl.textContent = 'Maximum poster share (%)';
  const shareInput = document.createElement('input');
  shareInput.inputMode = 'decimal'; shareInput.className = 'field create-input';
  shareInput.value = status.configured ? String(status.maximumSplitPercent / 1e7) : '50';
  const shareHint = el('span', 'community-modal-hint');
  shareHint.textContent = `The rest of each sale goes to this ${isRevnet ? 'revnet' : 'project'}.`;
  shareField.append(shareLbl, shareInput, shareHint);
  body.appendChild(shareField);

  const chainsBox = el('div', 'community-chains-box');
  const chainsHead = el('div', 'community-chains-head');
  const chainsLbl = el('span', 'community-field-label'); chainsLbl.textContent = 'Apply on';
  const chainsAllBtn = el('button', 'community-chains-all'); chainsAllBtn.type = 'button';
  chainsAllBtn.style.display = 'none';
  chainsHead.append(chainsLbl, chainsAllBtn);
  const chainsPills = el('div', 'community-chain-pills');
  chainsPills.setAttribute('role', 'group');
  chainsPills.setAttribute('aria-label', 'Chains to update community items on');
  const chainsStatus = el('p', 'community-modal-hint');
  chainsBox.append(chainsHead, chainsPills, chainsStatus);
  if (showChainSection) body.appendChild(chainsBox);

  const chainButtons = new Map();
  if (showChainSection) {
    allLinkedChains.forEach((entry) => {
      const pill = el('button', 'community-chain-pill');
      pill.type = 'button';
      pill.textContent = entry.name;
      pill.addEventListener('click', () => {
        const manageable = !safeConnected
          ? availableTargets.some((t) => t.chainId === entry.chainId)
          : entry.chainId === chainId;
        if (!manageable || busy || findPendingRelayrScope()) return;
        touchedChains = true;
        if (selectedChainIds.has(entry.chainId)) {
          if (selectedChainIds.size > 1) selectedChainIds.delete(entry.chainId);
        } else {
          selectedChainIds.add(entry.chainId);
        }
        clearStatus();
        refreshSettingsUi();
      });
      chainsPills.appendChild(pill);
      chainButtons.set(entry.chainId, pill);
    });
  }

  const statusBox = el('div', 'modal-status'); statusBox.style.display = 'none';
  body.appendChild(statusBox);

  const foot = el('div', 'community-modal-foot');
  const offBtn = el('button', 'create-btn danger-link'); offBtn.textContent = 'Turn off';
  foot.appendChild(offBtn);
  const rightBtns = el('div', 'community-modal-foot-right');
  const cancelBtn = el('button', 'create-btn secondary'); cancelBtn.textContent = 'Cancel';
  const saveBtn = el('button', 'create-btn');
  rightBtns.append(cancelBtn, saveBtn);
  foot.appendChild(rightBtns);
  body.appendChild(foot);

  let busy = false;
  let closed = false;
  const modal = openDialog(communityOpen(status) ? 'Community item settings' : 'Turn on community items', {
    canClose: () => !busy,
    onClose: () => { closed = true; },
  });
  modal.panel.appendChild(body);

  function setError(msg) { statusBox.className = 'modal-status error'; statusBox.textContent = msg; statusBox.style.display = ''; }
  function setPending(msg, level) {
    statusBox.className = level === 'error' ? 'modal-status error' : level === 'success' ? 'modal-status ok' : 'modal-status pending';
    statusBox.textContent = msg;
    statusBox.style.display = '';
  }
  setPending.element = statusBox;
  function clearStatus() { statusBox.style.display = 'none'; statusBox.textContent = ''; }

  // An update started from a linked chain's page is saved under that chain's scope.
  const settingsScopes = allLinkedChains.map((c) => `community-settings:${c.chainId}:${c.projectId.toString()}`);
  const pendingRelayrScopes = settingsScopes.flatMap((sc) => [
    `${sc}:grant`,
    `${sc}:criteria:open`,
    `${sc}:criteria:close`,
  ]);
  // The scope an unfinished direct batch of this step is saved under, so a retry continues it.
  function pendingDirectScope(suffix, acct) {
    if (!acct || typeof hasPendingDirect !== 'function') return null;
    for (const sc of settingsScopes) {
      try { if (hasPendingDirect(sc + suffix, acct)) return sc + suffix; } catch (_) {}
    }
    return null;
  }
  function findPendingRelayrScope() {
    if (typeof loadPendingRelayr !== 'function') return null;
    for (const sc of pendingRelayrScopes) {
      try { if (loadPendingRelayr(sc)) return sc; } catch (_) {}
    }
    return null;
  }
  function hasPendingDirectSettings() {
    const acct = getAccount();
    if (!acct || typeof hasPendingDirect !== 'function') return false;
    for (const sc of pendingRelayrScopes) {
      try { if (hasPendingDirect(sc, acct)) return true; } catch (_) {}
    }
    return false;
  }

  function refreshSettingsUi() {
    const picked = chosenTargets();
    const openSelected = picked.filter((t) => communityOpen(t.status));
    const closedSelected = picked.filter((t) => !communityOpen(t.status));
    const anyOpen = openSelected.length > 0;
    const allOpen = picked.length > 0 && openSelected.length === picked.length;
    const pendingRelayr = findPendingRelayrScope();
    const pendingDirect = hasPendingDirectSettings();
    pendingBanner.style.display = pendingRelayr || pendingDirect ? '' : 'none';
    if (pendingRelayr) {
      pendingText.textContent = 'A previous multi-chain community settings update is pending. Resume or clear it before starting another.';
      resumeBtn.style.display = '';
      resumeBtn.disabled = busy;
    } else if (pendingDirect) {
      pendingText.textContent = 'A previous multi-chain community settings update has unsettled direct transactions.';
      resumeBtn.style.display = 'none';
    }
    offBtn.style.display = anyOpen && !pendingRelayr ? '' : 'none';
    offBtn.disabled = busy || !!pendingRelayr;
    saveBtn.disabled = busy || !!pendingRelayr;
    saveBtn.textContent = allOpen
      ? 'Save'
      : anyOpen
        ? 'Save and turn on'
        : 'Turn on';
    if (!showChainSection) return;
    if (!safeConnected && availableTargets.length > 1) {
      chainsAllBtn.style.display = '';
      const allSel = availableTargets.every((t) => selectedChainIds.has(t.chainId));
      chainsAllBtn.textContent = allSel ? `Only ${chainNameFor(chainId)}` : 'All chains';
      chainsAllBtn.disabled = busy || !!pendingRelayr;
    } else {
      chainsAllBtn.style.display = 'none';
    }
    allLinkedChains.forEach((entry) => {
      const pill = chainButtons.get(entry.chainId);
      if (!pill) return;
      const target = availableTargets.find((t) => t.chainId === entry.chainId);
      const manageable = !safeConnected ? !!target : entry.chainId === chainId;
      const active = manageable && selectedChainIds.has(entry.chainId);
      const reason = unavailableReasons.get(entry.chainId);
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
      pill.disabled = !manageable || busy || !!pendingRelayr;
      pill.title = manageable
        ? communityOpen(target.status)
          ? `Community items are open on ${entry.name}.`
          : `Community items are not open yet on ${entry.name}.`
        : safeConnected
          ? 'Safe wallets update one chain at a time.'
          : checkingPeers
            ? `Checking ${entry.name}…`
            : reason === 'no-shop'
              ? `No compatible shop on ${entry.name}.`
              : reason === 'incompatible'
                ? `${entry.name} uses a different shop currency.`
                : reason === 'different-owner'
                  ? `Different shop owner on ${entry.name}.`
                  : reason === 'revnet-locked'
                    ? `Community items cannot be turned on for ${entry.name}.`
                    : reason === 'no-permission'
                      ? `This wallet cannot manage community items on ${entry.name}.`
                      : `Couldn’t read the shop on ${entry.name}.`;
    });
    const parts = [];
    if (safeConnected) {
      parts.push('Safe wallets update one chain at a time.');
    }
    if (checkingPeers) {
      parts.push('Checking other chains…');
    } else {
      if (closedSelected.length && openSelected.length) {
        parts.push(`Not open yet on ${closedSelected.map((t) => t.name).join(', ')}.`);
      }
      const byReason = (r) => allLinkedChains.filter((c) => unavailableReasons.get(c.chainId) === r).map((c) => c.name);
      const diffOwner = byReason('different-owner');
      const noPerm = byReason('no-permission');
      const revLocked = byReason('revnet-locked');
      const noShop = byReason('no-shop');
      const incompat = byReason('incompatible');
      const unread = byReason('unavailable');
      if (diffOwner.length) parts.push(`Different shop owner on ${diffOwner.join(', ')}.`);
      if (noPerm.length) parts.push(`This wallet cannot manage community items on ${noPerm.join(', ')}.`);
      if (revLocked.length) parts.push(`Community items cannot be turned on for ${revLocked.join(', ')}.`);
      if (noShop.length) parts.push(`No compatible shop on ${noShop.join(', ')}.`);
      if (incompat.length) parts.push(`Different shop currency on ${incompat.join(', ')}.`);
      if (unread.length) parts.push(`Couldn’t read the shop on ${unread.join(', ')}.`);
    }
    chainsStatus.textContent = parts.join(' ');
    chainsStatus.style.display = parts.length ? '' : 'none';
  }

  chainsAllBtn.addEventListener('click', () => {
    if (busy || availableTargets.length < 2) return;
    touchedChains = true;
    const allSel = availableTargets.every((t) => selectedChainIds.has(t.chainId));
    selectedChainIds = new Set(allSel ? [chainId] : availableTargets.map((t) => t.chainId));
    clearStatus();
    refreshSettingsUi();
  });

  refreshSettingsUi();

  if (hasPeers) {
    const viewer = getEffectiveAccount();
    const peerChains = allLinkedChains.filter((c) => c.chainId !== chainId);
    Promise.all(peerChains.map(async (peer) => {
      try {
        const peerShop = await loadChainShop(peer.chainId);
        if (!peerShop || !peerShop.hook || !peerShop.pricing) {
          return { kind: 'unavailable', chainId: peer.chainId, reason: 'no-shop' };
        }
        if (peerShop.pricing.currency !== pricing.currency || peerShop.pricing.decimals !== pricing.decimals) {
          return { kind: 'unavailable', chainId: peer.chainId, reason: 'incompatible' };
        }
        const peerStatus = await readCommunityStatus(clientForChain(peer.chainId), {
          chainId: peer.chainId,
          projectId: peer.projectId,
          hook: peerShop.hook,
          viewer,
        });
        if (peerStatus.owner.toLowerCase() !== status.owner.toLowerCase()) {
          return { kind: 'unavailable', chainId: peer.chainId, reason: 'different-owner' };
        }
        if (!communitySwitchable(peerStatus, isRevnet)) {
          return {
            kind: 'unavailable',
            chainId: peer.chainId,
            reason: !peerStatus.publisherAllowed && isRevnet ? 'revnet-locked' : 'no-permission',
          };
        }
        return {
          kind: 'target',
          target: {
            chainId: peer.chainId,
            projectId: peer.projectId,
            name: peer.name,
            shop: peerShop,
            hook: peerShop.hook,
            pricing: peerShop.pricing,
            status: peerStatus,
          },
        };
      } catch (_) {
        return { kind: 'unavailable', chainId: peer.chainId, reason: 'unavailable' };
      }
    })).then((resolved) => {
      if (closed) return;
      checkingPeers = false;
      unavailableReasons.clear();
      const extras = [];
      for (const item of resolved) {
        if (item.kind === 'target') extras.push(item.target);
        else unavailableReasons.set(item.chainId, item.reason);
      }
      availableTargets = [currentTarget, ...extras];
      if (!touchedChains) {
        selectedChainIds = new Set(availableTargets.map((t) => t.chainId));
      }
      refreshSettingsUi();
    }).catch(() => {
      if (closed) return;
      checkingPeers = false;
      refreshSettingsUi();
    });
  }

  cancelBtn.addEventListener('click', () => { if (!busy) modal.close(); });

  resumeBtn.addEventListener('click', async () => {
    if (busy || typeof runAuth !== 'function') return;
    const pendingSc = findPendingRelayrScope();
    if (!pendingSc) { refreshSettingsUi(); return; }
    let account = getAccount();
    if (!account) {
      try { await connect(); account = getAccount(); } catch (e) { setError(errMessage(e, 'Connect a wallet to continue.')); return; }
      if (!account) return;
    }
    busy = true;
    cancelBtn.disabled = true;
    refreshSettingsUi();
    clearStatus();
    try {
      // The saved request's chains and permission let a delegated operator resume what it started.
      const savedSession = loadPendingRelayr(pendingSc);
      const savedIds = new Set((savedSession && Array.isArray(savedSession.chains) ? savedSession.chains : [])
        .map((c) => Number(c && typeof c === 'object' ? (c.id != null ? c.id : c.chainId) : c)));
      const resumeChains = allLinkedChains.filter((c) => savedIds.has(c.chainId)).map((c) => ({ id: c.chainId, name: c.name }));
      const res = await runAuth(
        project,
        resumeChains,
        status.owner,
        () => { throw new Error('Saved request missing.'); },
        {
          label: 'Resume community settings', title: 'Resume community settings', gas: 300_000n, pendingScope: pendingSc,
          permissionId: resumeChains.length ? (pendingSc.endsWith(':grant') ? 1n : 24n) : undefined,
        },
        setPending,
      );
      busy = false;
      cancelBtn.disabled = false;
      if (res && res.relayr) {
        if (onRefresh) await onRefresh();
        modal.close();
        return;
      }
      refreshSettingsUi();
    } catch (error) {
      busy = false;
      cancelBtn.disabled = false;
      refreshSettingsUi();
      setError(errMessage(error, 'Could not resume the pending update.'));
    }
  });

  async function submit(turnOn) {
    if (busy) return;
    if (findPendingRelayrScope()) {
      refreshSettingsUi();
      setError('Resume or clear the pending multi-chain update before starting another.');
      return;
    }
    let account = getAccount();
    if (!account) {
      try { await connect(); account = getAccount(); } catch (e) { setError(errMessage(e, 'Connect a wallet to continue.')); return; }
      if (!account) return;
    }
    clearStatus();

    // A partly sent direct batch only continues with the chains it was built for, so a retry reuses them.
    const criteriaSuffix = `:criteria:${turnOn ? 'open' : 'close'}`;
    const pendingGrantScope = turnOn ? pendingDirectScope(':grant', account) : null;
    const pendingCriteriaScope = pendingDirectScope(criteriaSuffix, account);
    const runBase = pendingGrantScope
      ? pendingGrantScope.slice(0, -':grant'.length)
      : pendingCriteriaScope ? pendingCriteriaScope.slice(0, -criteriaSuffix.length) : settingsScope;
    const rowsKey = `juicescan:${runBase}:${turnOn ? 'open' : 'close'}:rows:${account.toLowerCase()}`;
    let savedRows = null;
    if (pendingGrantScope || pendingCriteriaScope) {
      try { savedRows = JSON.parse(localStorage.getItem(rowsKey)); } catch (_) {}
      if (!savedRows || !Array.isArray(savedRows.active) || !Array.isArray(savedRows.grants)) savedRows = null;
    }
    const picked = chosenTargets();
    let activeTargets = turnOn ? picked : picked.filter((t) => communityOpen(t.status));
    if (savedRows) {
      activeTargets = savedRows.active.map((id) => availableTargets.find((t) => t.chainId === id));
      if (activeTargets.some((t) => !t)) {
        setError('An earlier update is unfinished on a chain this wallet cannot manage right now. Reconnect its wallet, then try again.');
        return;
      }
    }
    if (!activeTargets.length) {
      setError(turnOn ? 'Select at least one chain.' : 'None of the selected chains have community items open.');
      return;
    }

    let minimumPrice = 0n;
    const shareValue = Number(shareInput.value);
    if (turnOn) {
      try { minimumPrice = minInput.value.trim() ? exactCommunityUnits(minInput.value, pricing.decimals) : 0n; }
      catch (e) { setError(e.message === 'Too many decimal places.' ? `Minimum price can have at most ${pricing.decimals} decimals.` : 'Enter a minimum price.'); return; }
      if (minimumPrice < 0n) { setError('Enter a minimum price.'); return; }
      if (!(shareValue >= 0 && shareValue <= 100)) { setError('Enter a share between 0 and 100%.'); return; }
    }

    busy = true;
    saveBtn.disabled = true; cancelBtn.disabled = true; offBtn.disabled = true;
    refreshSettingsUi();
    try {
      // One call on the active chain keeps the single-chain reviewed flow. A wallet that also has to grant
      // Croptop access goes below: both calls run as one relayed bundle with one network payment.
      const ownStatus = activeTargets[0].status || {};
      const twoCallWallet = turnOn && !isSafeConnected() && !ownStatus.publisherAllowed
        && String(ownStatus.owner || '').toLowerCase() === account.toLowerCase();
      if (!savedRows && !twoCallWallet && activeTargets.length === 1 && activeTargets[0].chainId === chainId) {
        await assertActiveShop(currentTarget);
        const live = await readCommunityStatus(client(), { chainId, projectId, hook: shop.hook, viewer: account });
        const needGrant = turnOn && !live.publisherAllowed;
        if (needGrant && (isRevnet || !live.viewerCanGrant)) {
          throw new Error(isRevnet
            ? 'This revnet was launched without community items, so they cannot be turned on.'
            : 'Connect the project owner’s wallet or a root operator to turn this on.');
        }
        if (!needGrant && !live.viewerCanConfigure) {
          throw new Error('This wallet does not have permission to change community item settings.');
        }

        const steps = [];
        if (needGrant) steps.push('Let Croptop add items to this shop');
        steps.push(turnOn ? 'Open community items' : 'Close community items');
        const scope = communityItemsScope(chainId, projectId);
        const safeStepsIntro = isSafeConnected() && steps.length > 1
          ? 'Your Safe will propose the permission grant first. Execute it in Safe, then return here to save the community item settings.'
          : undefined;

        let session = null;
        if (needGrant) {
          const grantReq = await buildPublisherGrantRequest(client(), { chainId, owner: live.owner, projectId });
          const grantResult = await runTx({
            chainId,
            address: grantReq.address,
            abi: grantReq.abi,
            functionName: grantReq.functionName,
            args: grantReq.args,
            value: 0n,
            contractName: 'JBPermissions',
            label: steps[0],
            holdScope: `${scope}:grant:${grantReq.expectedBitmap.toString()}`,
            confirmTitle: 'Turn on community items',
            confirmText: 'Continue',
            confirmDescription: 'Lets Croptop add items to this shop before opening the community category.',
            confirmSteps: steps,
            confirmStepIndex: 0,
            confirmStepsIntro: safeStepsIntro,
            keepConfirmOpen: !isSafeConnected(),
            confirmSummary: {
              action: 'Grant Croptop shop permission',
              rows: [
                ['Permission', 'Adjust shop items (ADJUST_721_TIERS)'],
                ['Operator', 'CTPublisher (Croptop)'],
                ['On chain', chainNameFor(chainId)],
              ],
            },
            reverify: async () => {
              const liveAccount = getAccount();
              if (!liveAccount || liveAccount.toLowerCase() !== account.toLowerCase()) {
                throw new Error('The connected wallet changed. Review again.');
              }
              await assertActiveShop(currentTarget);
              const liveBitmap = await client().readContract({
                address: grantReq.address,
                abi: grantReq.abi,
                functionName: 'permissionsOf',
                args: [publisherAddress(chainId), live.owner, projectId],
              });
              if (BigInt(liveBitmap) !== grantReq.expectedBitmap) {
                throw new Error('Croptop permissions changed while reviewing. Review again.');
              }
            },
            onStatus: (m) => setPending(m),
          });
          if (grantResult.status === 'proposed') {
            busy = false;
            cancelBtn.disabled = false;
            refreshSettingsUi();
            setPending('Permission grant proposed to your Safe. Execute that proposal in Safe, then return here to finish turning on community items.');
            return;
          }
          session = grantResult.meta && grantResult.meta.confirmSession ? grantResult.meta.confirmSession : null;
        }

        const criteriaReq = buildCommunityCriteriaRequest({
          chainId,
          hook: shop.hook,
          open: turnOn,
          minimumPrice: turnOn ? minimumPrice : live.minimumPrice,
          maximumSplitPct: turnOn ? shareValue : live.maximumSplitPercent / 1e7,
          minimumTotalSupply: live.minimumTotalSupply || 1,
          maximumTotalSupply: live.maximumTotalSupply,
        });
        const criteriaTag = turnOn
          ? `open:${minimumPrice.toString()}:${Math.round(shareValue * 1e7)}:${live.minimumTotalSupply || 1}:${live.maximumTotalSupply || 0}`
          : 'close';

        const criteriaResult = await runTx({
          chainId,
          address: criteriaReq.address,
          abi: criteriaReq.abi,
          functionName: criteriaReq.functionName,
          args: criteriaReq.args,
          value: 0n,
          contractName: 'CTPublisher',
          label: steps[steps.length - 1],
          holdScope: `${scope}:criteria:${criteriaTag}`,
          confirmSession: session,
          confirmTitle: turnOn ? 'Turn on community items' : 'Turn off community items',
          confirmText: turnOn ? 'Confirm & save' : 'Confirm & turn off',
          confirmDescription: turnOn
            ? 'Opens the community category with these rules.'
            : 'Closes the community category to new items. Items already added stay in the shop.',
          confirmSteps: steps,
          confirmStepIndex: steps.length - 1,
          confirmStepsIntro: safeStepsIntro,
          confirmSummary: {
            action: turnOn ? 'Open community items' : 'Close community items',
            rows: turnOn
              ? [
                ['Who can add items', 'Anyone'],
                ['Minimum price', minimumPrice > 0n ? formatShopPrice(shop, minimumPrice, chainId) : 'None'],
                ['Max poster share', `${shareValue}%`],
              ]
              : [['Who can add items', 'Nobody (existing items stay for sale)']],
          },
          reverify: async () => {
            const liveAccount = getAccount();
            if (!liveAccount || liveAccount.toLowerCase() !== account.toLowerCase()) {
              throw new Error('The connected wallet changed. Review again.');
            }
            await assertActiveShop(currentTarget);
          },
          onStatus: (m) => setPending(m),
        });

        busy = false;
        if (criteriaResult.status === 'proposed') {
          cancelBtn.disabled = false;
          refreshSettingsUi();
          setPending('Proposed to your Safe.');
          return;
        }
        if (criteriaResult.status === 'done' && onRefresh) await onRefresh();
        modal.close();
        return;
      }

      // Multi-chain or non-active-chain update via Juicescan's regular authority omnichain runner.
      if (typeof runAuth !== 'function') {
        throw new Error('Multi-chain community settings are unavailable on this page.');
      }
      setPending('Checking permissions across selected chains…');
      const liveRows = await Promise.all(activeTargets.map(async (target) => {
        await assertActiveShop(target);
        const live = await readCommunityStatus(clientForChain(target.chainId), {
          chainId: target.chainId,
          projectId: target.projectId,
          hook: target.hook,
          viewer: account,
        });
        if (turnOn && !live.publisherAllowed && (isRevnet || !live.viewerCanGrant)) {
          throw new Error(`This wallet cannot grant Croptop access on ${target.name}.`);
        }
        if (!live.viewerCanConfigure) {
          throw new Error(`This wallet cannot manage community items on ${target.name}.`);
        }
        const grantReq = turnOn && (savedRows ? savedRows.grants.includes(target.chainId) : !live.publisherAllowed)
          ? await buildPublisherGrantRequest(clientForChain(target.chainId), {
            chainId: target.chainId,
            owner: live.owner,
            projectId: target.projectId,
          })
          : null;
        return { target, live, grantReq };
      }));

      const authorityAddr = liveRows[0].live.owner;
      if (liveRows.some((row) => row.live.owner.toLowerCase() !== authorityAddr.toLowerCase())) {
        throw new Error('The selected shops have different owners. Update each owner’s chains separately.');
      }
      const grantRows = liveRows.filter((row) => !!row.grantReq);
      // The owner's own wallet sends each chain's grant and settings together: one bundle, one network payment.
      // A Safe and an operator keep the two separate runs, and an unfinished run resumes the way it was saved.
      const combine = savedRows ? savedRows.combined === true
        : grantRows.length > 0 && !isSafeConnected() && authorityAddr.toLowerCase() === account.toLowerCase();
      if (!savedRows) {
        try {
          localStorage.setItem(rowsKey, JSON.stringify({
            active: liveRows.map((row) => row.target.chainId),
            grants: grantRows.map((row) => row.target.chainId),
            combined: combine,
          }));
        } catch (_) {}
      }
      const totalSteps = grantRows.length ? ['Let Croptop add items to this shop', turnOn ? 'Open community items' : 'Close community items'] : [turnOn ? 'Open community items' : 'Close community items'];

      const describeSafeOutcome = (res, prefix) => {
        if (!res || res.cancelled || (!res.completed && !(res.queued && res.queued.length))) {
          return null;
        }
        const skipped = Array.isArray(res.skipped) && res.skipped.length
          ? ` (skipped: ${res.skipped.join(', ')})`
          : '';
        return `${prefix}${skipped}`;
      };

      const grantByChain = new Map();
      let reverifyGrant = null;
      if (grantRows.length) {
        const grantRowsByChain = new Map();
        grantRows.forEach(({ target, live, grantReq }) => {
          grantRowsByChain.set(target.chainId, { target, live, grantReq });
          grantByChain.set(target.chainId, {
            to: grantReq.address,
            data: encodeFunctionData({ abi: grantReq.abi, functionName: grantReq.functionName, args: grantReq.args }),
            value: 0n,
            contract: 'JBPermissions',
            abi: grantReq.abi,
            functionName: grantReq.functionName,
            args: grantReq.args,
            step: `Let Croptop add items on ${target.name}`,
          });
        });
        reverifyGrant = async (targetCid) => {
          const liveAccount = getAccount();
          if (!liveAccount || liveAccount.toLowerCase() !== account.toLowerCase()) {
            throw new Error('The connected wallet changed. Review again.');
          }
          const checkRows = targetCid != null ? [grantRowsByChain.get(Number(targetCid))].filter(Boolean) : grantRows;
          await Promise.all(checkRows.map(async ({ target, live, grantReq }) => {
            await assertActiveShop(target);
            const c = clientForChain(target.chainId);
            const [freshStatus, liveBitmap] = await Promise.all([
              readCommunityStatus(c, { chainId: target.chainId, projectId: target.projectId, hook: target.hook, viewer: account }),
              c.readContract({
                address: grantReq.address,
                abi: grantReq.abi,
                functionName: 'permissionsOf',
                args: [publisherAddress(target.chainId), live.owner, target.projectId],
              }),
            ]);
            if (freshStatus.owner.toLowerCase() !== live.owner.toLowerCase()) {
              throw new Error(`The shop on ${target.name} changed owners. Review again.`);
            }
            // Sent with its settings call, the grant has landed by the time that call is checked.
            if (!(combine && freshStatus.publisherAllowed) && BigInt(liveBitmap) !== grantReq.expectedBitmap) {
              throw new Error(`Croptop permissions changed on ${target.name} while reviewing. Review again.`);
            }
          }));
        };
        const grantRes = combine ? { relayr: true } : await runAuth(
          project,
          grantRows.map(({ target }) => ({ id: target.chainId, name: target.name })),
          authorityAddr,
          (cid) => grantByChain.get(Number(cid)),
          {
            label: 'Grant Croptop shop permission',
            title: 'Grant Croptop shop permission',
            gas: 300_000n,
            permissionId: 1n,
            pendingScope: `${runBase}:grant`,
            steps: totalSteps,
            stepIndex: 0,
            reverify: reverifyGrant,
            summary: {
              action: 'Grant Croptop shop permission',
              rows: [
                ['Permission', 'Adjust shop items (ADJUST_721_TIERS)'],
                ['Operator', 'CTPublisher (Croptop)'],
                ['Chains', grantRows.map(({ target }) => target.name).join(', ')],
              ],
            },
          },
          setPending,
        );
        if (!grantRes) {
          busy = false;
          cancelBtn.disabled = false;
          refreshSettingsUi();
          return;
        }
        if (!grantRes.relayr) {
          busy = false;
          cancelBtn.disabled = false;
          refreshSettingsUi();
          const note = describeSafeOutcome(
            grantRes,
            'Permission grants proposed to your Safe. Execute them, then return here to finish turning on community items.',
          );
          if (note) setPending(note);
          return;
        }
      }

      const criteriaByChain = new Map();
      const liveRowsByChain = new Map();
      liveRows.forEach(({ target, live }) => {
        liveRowsByChain.set(target.chainId, { target, live });
        const req = buildCommunityCriteriaRequest({
          chainId: target.chainId,
          hook: target.hook,
          open: turnOn,
          minimumPrice: turnOn ? minimumPrice : live.minimumPrice,
          maximumSplitPct: turnOn ? shareValue : live.maximumSplitPercent / 1e7,
          minimumTotalSupply: live.minimumTotalSupply || 1,
          maximumTotalSupply: live.maximumTotalSupply,
        });
        criteriaByChain.set(target.chainId, {
          to: req.address,
          data: encodeFunctionData({ abi: req.abi, functionName: req.functionName, args: req.args }),
          value: 0n,
          contract: 'CTPublisher',
          abi: req.abi,
          functionName: req.functionName,
          args: req.args,
          step: turnOn ? `Open community items on ${target.name}` : `Close community items on ${target.name}`,
        });
      });

      const reverifyCriteria = async (targetCid) => {
        const liveAccount = getAccount();
        if (!liveAccount || liveAccount.toLowerCase() !== account.toLowerCase()) {
          throw new Error('The connected wallet changed. Review again.');
        }
        const checkRows = targetCid != null ? [liveRowsByChain.get(Number(targetCid))].filter(Boolean) : liveRows;
        await Promise.all(checkRows.map(async ({ target, live }) => {
          await assertActiveShop(target);
          const freshStatus = await readCommunityStatus(clientForChain(target.chainId), {
            chainId: target.chainId,
            projectId: target.projectId,
            hook: target.hook,
            viewer: account,
          });
          if (freshStatus.owner.toLowerCase() !== live.owner.toLowerCase()) {
            throw new Error(`The shop on ${target.name} changed owners. Review again.`);
          }
          if (!freshStatus.viewerCanConfigure) {
            throw new Error(`This wallet cannot manage community items on ${target.name}.`);
          }
          // The call rewrites the supply bounds it was built with.
          if (freshStatus.minimumTotalSupply !== live.minimumTotalSupply || freshStatus.maximumTotalSupply !== live.maximumTotalSupply) {
            throw new Error(`The shop supply rules changed on ${target.name}. Review again.`);
          }
          if (turnOn && !freshStatus.publisherAllowed && !(combine && grantByChain.has(target.chainId))) {
            throw new Error(`Croptop does not have permission on ${target.name}. Review again.`);
          }
        }));
      };

      const criteriaRes = await runAuth(
        project,
        liveRows.map(({ target }) => ({ id: target.chainId, name: target.name })),
        authorityAddr,
        (cid) => (combine && grantByChain.has(Number(cid))
          ? [grantByChain.get(Number(cid)), criteriaByChain.get(Number(cid))]
          : criteriaByChain.get(Number(cid))),
        {
          label: turnOn ? 'Open community items' : 'Close community items',
          title: turnOn ? 'Turn on community items' : 'Turn off community items',
          gas: 300_000n,
          permissionId: combine ? 1n : 24n,
          pendingScope: `${runBase}${criteriaSuffix}`,
          ...(combine ? {} : { steps: totalSteps, stepIndex: totalSteps.length - 1 }),
          reverify: combine ? async (cid) => { await reverifyGrant(cid); await reverifyCriteria(cid); } : reverifyCriteria,
          summary: {
            action: turnOn ? 'Open community items' : 'Close community items',
            rows: turnOn
              ? [
                ['Chains', liveRows.map(({ target }) => target.name).join(', ')],
                ['Who can add items', 'Anyone'],
                ['Minimum price', minimumPrice > 0n ? formatShopPrice(shop, minimumPrice, chainId) : 'None'],
                ['Max poster share', `${shareValue}%`],
              ]
              : [
                ['Chains', liveRows.map(({ target }) => target.name).join(', ')],
                ['Who can add items', 'Nobody (existing items stay for sale)'],
              ],
          },
        },
        setPending,
      );
      busy = false;
      if (!criteriaRes) {
        cancelBtn.disabled = false;
        refreshSettingsUi();
        return;
      }
      if (!criteriaRes.relayr) {
        cancelBtn.disabled = false;
        refreshSettingsUi();
        const note = describeSafeOutcome(criteriaRes, 'Proposed to your Safe.');
        if (note) setPending(note);
        return;
      }
      try { localStorage.removeItem(rowsKey); } catch (_) {}
      if (onRefresh) await onRefresh();
      modal.close();
    } catch (error) {
      busy = false;
      cancelBtn.disabled = false;
      refreshSettingsUi();
      setError(errMessage(error, 'Could not update community items.'));
    }
  }

  saveBtn.addEventListener('click', () => { void submit(true); });
  offBtn.addEventListener('click', () => { void submit(false); });
}

/** Mounts and keeps the "Community added" section synchronized with onchain status and account changes. */
export function mountCommunityShopSection({
  container,
  project,
  projectId: explicitProjectId,
  shop,
  communityTiers,
  renderTier,
  formatShopPrice,
  onRefresh,
  linkedChains = [],
  loadChainShop = null,
  runMultichain = null,
  runAuth = null,
  loadPendingRelayr = null,
  hasPendingDirect = null,
  splitTools = null,
}) {
  const section = el('div', 'shop-cat-group shop-community-section');
  section.setAttribute('aria-label', 'Community items');
  container.appendChild(section);

  let seq = 0;
  async function loadAndRender() {
    const mySeq = ++seq;
    const chainId = Number(project.chainId);
    const projectId = BigInt(explicitProjectId != null ? explicitProjectId : project.projectId);
    const viewer = getEffectiveAccount();
    let status = null;
    try {
      status = await readCommunityStatus(createPublicClientForChain(chainId), {
        chainId,
        projectId,
        hook: shop.hook,
        viewer,
      });
    } catch (_) {
      status = null;
    }
    if (!section.isConnected || mySeq !== seq) return;
    const open = communityOpen(status);
    const postable = open && !!shop.purchasable;
    const switchable = communitySwitchable(status, !!project.isRevnet);
    section.innerHTML = '';
    if (!communityTiers.length && !postable && !switchable) {
      section.style.display = 'none';
      return;
    }
    section.style.display = '';
    const head = el('div', 'shop-community-head');
    const title = el('div', 'shop-cat-heading');
    title.textContent = 'Community added';
    head.appendChild(title);
    const actions = el('div', 'shop-community-actions');
    if (postable && status) {
      const addBtn = el('button', 'operator-cta shop-head-add');
      addBtn.textContent = '+ Add an item';
      addBtn.addEventListener('click', (e) => {
        e.preventDefault();
        openPostCommunityItemModal({
          project,
          projectId,
          shop,
          status,
          formatShopPrice,
          onRefresh,
          linkedChains,
          loadChainShop,
          runMultichain,
          loadPendingRelayr,
          hasPendingDirect,
          splitTools,
        });
      });
      actions.appendChild(addBtn);
    }
    if (switchable && status) {
      const setBtn = el('button', 'operator-cta shop-head-add');
      setBtn.textContent = open ? 'Settings' : 'Turn on';
      setBtn.addEventListener('click', (e) => {
        e.preventDefault();
        openCommunitySettingsModal({
          project,
          projectId,
          shop,
          status,
          formatShopPrice,
          onRefresh,
          linkedChains,
          loadChainShop,
          runAuth,
          loadPendingRelayr,
          hasPendingDirect,
        });
      });
      actions.appendChild(setBtn);
    }
    head.appendChild(actions);
    section.appendChild(head);

    if (communityTiers.length) {
      const grid = el('div', 'shop-grid');
      communityTiers.forEach((tier, index) => {
        grid.appendChild(renderTier(tier, index));
      });
      section.appendChild(grid);
    } else {
      const empty = el('p', 'shop-community-empty');
      empty.textContent = postable ? 'Anyone can add an item here.' : 'Let anyone add items to this shop.';
      section.appendChild(empty);
    }
  }

  void loadAndRender();
  const unsubscribeAccount = onEffectiveAccountChange(() => {
    if (!section.isConnected) {
      if (typeof unsubscribeAccount === 'function') unsubscribeAccount();
      return;
    }
    void loadAndRender();
  });
  return section;
}
