// src/project-pay-receipt.js
// What a confirmed project payment's own receipt proves, read from its logs alone: no RPC, no indexer.
//
// The terminal emits Pay BEFORE it calls any pay hook, then HookAfterRecordPay AFTER each hook returns. So
// Pay.newlyIssuedTokenCount is only the terminal's direct issuance, and the logs between two of those records
// are one hook's window. An event counts only when its emitter is authenticated: the chain's canonical
// contracts from the registry, the reviewed shop collection, or the reviewed project token.

import { decodeEventLog, erc20Abi, isAddressEqual, isHash, isHex, toEventSelector, zeroAddress } from 'viem';
import { getABI, getAddress, generationAddresses, generationNames } from './abi-registry.js';
import { getChainTokens } from './chain.js';
import { NATIVE_TOKEN } from './safe-batch.js';

const TRANSFER = erc20Abi.filter((item) => item.type === 'event' && item.name === 'Transfer');
// Every contract a reviewed payment may be sent to instead of the terminal itself.
const FORWARDERS = ['JBRouterTerminalRegistry', 'JBRouterTerminalGateway', 'JBRouterTerminal'];

// isAddressEqual throws on a malformed address, which the entry point turns into "not proven".
const same = (a, b) => isAddressEqual(a, b);
const within = (addresses, address) => addresses.some((known) => same(known, address));
const sameHex = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const eventsOf = (contract, chainId, ...names) =>
  getABI(contract, chainId).filter((item) => item.type === 'event' && names.includes(item.name));

function fail(reason) { throw new Error(reason); }

// The strictly decoded event when the log's first topic is one of `abi`, else null. A log that carries the
// topic but not the shape throws.
function decode(abi, log) {
  const topic = String(log.topics[0]).toLowerCase();
  const item = abi.find((candidate) => toEventSelector(candidate) === topic);
  return item ? decodeEventLog({ abi: [item], data: log.data, topics: log.topics, strict: true }) : null;
}

const transfersOf = (logs, token) =>
  logs.filter((log) => same(log.address, token)).map((log) => decode(TRANSFER, log)).filter(Boolean).map((event) => event.args);

// The receipt's logs in order, refused when any was removed or belongs to another transaction or block.
function intactLogs(receipt, hash) {
  const firstWithBlock = receipt.logs.find((log) => log.blockHash != null);
  const blockHash = receipt.blockHash != null ? receipt.blockHash : firstWithBlock && firstWithBlock.blockHash;
  let lastIndex = -1;
  for (const log of receipt.logs) {
    if (log.removed) fail('A log was removed.');
    if (log.transactionHash != null && !sameHex(log.transactionHash, hash)) fail('A log is from another transaction.');
    if (log.blockHash != null && !sameHex(log.blockHash, blockHash)) fail('A log is from another block.');
    if (log.logIndex != null) {
      if (!(Number(log.logIndex) > lastIndex)) fail('The logs are out of order.');
      lastIndex = Number(log.logIndex);
    }
  }
  return receipt.logs;
}

// The input asset the wallet actually paid, or null. Pay.amount is in the units the terminal received, so it
// names the input only for a direct payment; a routed payment's input is proven by the token's own Transfer.
function paidAmount(logs, paid, reviewed, routed, chainId) {
  const amount = BigInt(reviewed.amount);
  // A routed native payment is often partly refunded, and the refund leaves no log.
  if (same(reviewed.token, NATIVE_TOKEN)) return !routed && paid.amount === amount ? amount : null;
  // An arbitrary token can tax its sender or report a Transfer unrelated to the balance it debited.
  if (!getChainTokens(chainId).some((asset) => same(reviewed.token, asset.address))) return null;
  const transfers = transfersOf(logs, reviewed.token);
  const sent = transfers.filter((transfer) => same(transfer.from, reviewed.payer));
  if (sent.length !== 1 || !same(sent[0].to, reviewed.terminal) || sent[0].value !== amount || (!routed && paid.amount !== amount)) return null;
  const incoming = transfers.filter((transfer) => same(transfer.to, reviewed.payer));
  if (!incoming.length) return amount;
  if (!routed || incoming.length !== 1 || (reviewed.projectToken && same(reviewed.projectToken, reviewed.token)
      && same(reviewed.payer, reviewed.beneficiary))) return null;
  const refund = incoming[0];
  // A partial fill can return the unspent input from the reviewed router path. An unrelated incoming
  // transfer cannot establish a refund. The ERC-20 debit and refund must occur in that order.
  if (!(same(refund.from, reviewed.terminal) || same(refund.from, paid.payer)) || transfers.indexOf(refund) <= transfers.indexOf(sent[0])
      || refund.value === 0n || refund.value >= amount) return null;
  return amount - refund.value;
}

// Items minted and credits changed by the reviewed collection inside its own authenticated window. The hook's
// Mint event is one paid item; its ERC-721 Transfer, reserved mints and owner mints are other events or callers.
function shopOutcome(window, chainId, terminal, beneficiary) {
  const abi = eventsOf('JB721TiersHook', chainId, 'Mint', 'AddPayCredits', 'UsePayCredits');
  const tokenIds = new Set();
  const tiers = new Map();
  let credit = 0n;
  for (const log of window.logs) {
    const event = same(log.address, window.hook) ? decode(abi, log) : null;
    if (!event || !same(event.args.caller, terminal)) continue;
    const args = event.args;
    if (!same(event.eventName === 'Mint' ? args.beneficiary : args.account, beneficiary)) continue;
    if (event.eventName === 'Mint') {
      if (args.tierId < 1n || args.tierId > 65535n) fail('Minted tier ID outside the supported range.');
      if (tokenIds.has(args.tokenId)) fail('An item was minted twice.');
      tokenIds.add(args.tokenId);
      tiers.set(Number(args.tierId), (tiers.get(Number(args.tierId)) || 0) + 1);
    } else {
      // `amount` is the change; newTotalCredits is the balance and is never added.
      credit += event.eventName === 'AddPayCredits' ? args.amount : -args.amount;
    }
  }
  return { tiers: Array.from(tiers, ([id, qty]) => ({ id, qty })), credit: credit > 0n ? credit : 0n };
}

// Project tokens the beneficiary received in total: the terminal's direct issuance plus what an executed
// buyback delivered inside its window. Null when the logs cannot settle it.
function tokenCount(logs, paid, buyback, chainId, projectId, projectToken) {
  const beneficiary = paid.beneficiary;
  let total = paid.newlyIssuedTokenCount;
  if (buyback) {
    const swapAbi = eventsOf(buyback.buyback, chainId, 'Swap');
    const mintAbi = eventsOf('JBController', chainId, 'MintTokens');
    const storeAbi = eventsOf('JBTokens', chainId, 'Mint');
    const controllers = generationAddresses('JBController', chainId);
    const stores = generationAddresses('JBTokens', chainId);
    let swaps = 0, swapped = 0n, mints = 0, minted = 0n, stored = 0n;
    for (const log of buyback.logs) {
      if (same(log.address, buyback.hook)) {
        // Swap.amountReceived is never added: it is reminted through the controller or sent as existing tokens.
        const swap = decode(swapAbi, log);
        if (swap && swap.args.projectId === projectId && same(swap.args.caller, buyback.terminal)) { swaps++; swapped += swap.args.amountReceived; }
      } else if (within(controllers, log.address)) {
        const mint = decode(mintAbi, log);
        if (mint && same(mint.args.caller, buyback.hook) && mint.args.projectId === projectId && same(mint.args.beneficiary, beneficiary)) {
          mints++;
          minted += mint.args.beneficiaryTokenCount; // after the reserved percent
        }
      } else if (within(stores, log.address)) {
        const mint = decode(storeAbi, log);
        if (mint && mint.args.projectId === projectId && same(mint.args.holder, beneficiary)) stored += mint.args.count;
      }
    }
    // A payer who skips the reserved split is sent the swapped tokens as they are.
    const sends = projectToken
      ? transfersOf(buyback.logs, projectToken).filter((transfer) => same(transfer.from, buyback.hook) && same(transfer.to, beneficiary))
      : [];
    // Every mint to the beneficiary in the window must be the one counted (an unrecognized controller is not).
    if (swaps > 1 || mints > 1 || sends.length > 1 || stored !== minted) return null;
    total += minted;
    // Without the token's identity a swap's delivery cannot be told from a counterfeit Transfer.
    if (swapped > 0n && !projectToken) return null;
    if (sends.length) total += sends[0].value;
  }
  if (projectToken) {
    // A project with an ERC-20 mints every issued token to the holder, so the beneficiary's net must agree.
    let net = 0n;
    for (const transfer of transfersOf(logs, projectToken)) {
      if (same(transfer.to, beneficiary)) net += transfer.value;
      if (same(transfer.from, beneficiary)) net -= transfer.value;
    }
    if (net !== total) return null;
  }
  return total;
}

function prove(receipt, reviewed) {
  const chainId = Number(reviewed.chainId);
  const projectId = BigInt(reviewed.projectId);
  const terminals = generationAddresses('JBMultiTerminal', chainId);
  const forwarders = FORWARDERS.flatMap((name) => generationAddresses(name, chainId));
  const routed = within(forwarders, reviewed.terminal);

  if (receipt.status !== 'success' || !Array.isArray(receipt.logs)) return null;
  if (receipt.chainId != null && Number(receipt.chainId) !== chainId) return null;
  if (!isHash(reviewed.hash) || !sameHex(receipt.transactionHash, reviewed.hash) || !isHex(reviewed.metadata)) return null;
  if (!same(receipt.from, reviewed.payer) || !same(receipt.to, reviewed.terminal)) return null;
  if (!routed && !within(terminals, reviewed.terminal)) return null;
  const logs = intactLogs(receipt, reviewed.hash);

  // Every Pay and hook record the canonical terminals emitted, in receipt order.
  const terminalAbi = eventsOf('JBMultiTerminal', chainId, 'Pay', 'HookAfterRecordPay');
  const records = logs
    .map((log, at) => ({ log, at, event: within(terminals, log.address) ? decode(terminalAbi, log) : null }))
    .filter((record) => record.event);
  const pays = records.filter((record) => record.event.eventName === 'Pay' && record.event.args.projectId === projectId);
  // A direct payment is paid and called by the wallet at the reviewed terminal. A routed one reaches a
  // canonical terminal from a known registry, gateway or router, which is then both payer and caller.
  const matches = pays.filter(({ log, event: { args } }) =>
    same(args.beneficiary, reviewed.beneficiary) && sameHex(args.metadata, reviewed.metadata) && same(args.payer, args.caller)
    && (routed ? within(forwarders, args.caller) : same(args.caller, reviewed.payer) && same(log.address, reviewed.terminal)));
  if (!matches.length) return null;

  const pay = matches[0];
  const paid = pay.event.args;
  const proven = { paidAmount: null, tokenCount: null, tiers: [], credit: 0n, beneficiary: paid.beneficiary };
  if (matches.length > 1) return proven; // identical legs: the payment happened, its details cannot be split
  proven.paidAmount = paidAmount(logs, paid, reviewed, routed, chainId);
  if (pays.length > 1) return proven; // another leg paid this project: outcomes cannot be told apart

  // With one payment to this project, each of its hook records must restate that payment exactly.
  const windows = [];
  let opened = pay.at, otherPayment = false, delivered;
  for (const { log, at, event } of records) {
    if (at <= pay.at) {
      if (event.eventName === 'HookAfterRecordPay' && event.args.context.projectId === projectId) fail('Hook completion precedes its payment.');
      continue;
    }
    if (event.eventName !== 'HookAfterRecordPay' || event.args.context.projectId !== projectId) {
      otherPayment = true;
      continue;
    }
    // The outer hook can make another payment before its own completion is logged. Its flat log window
    // can then include mints and credits from that nested call, even from the same hook and terminal.
    if (otherPayment) return proven;
    const hooked = event.args.context;
    const ours = at > pay.at && same(log.address, pay.log.address) && same(event.args.caller, paid.caller)
      && same(hooked.payer, paid.payer) && same(hooked.beneficiary, paid.beneficiary)
      && hooked.rulesetId === paid.rulesetId && hooked.amount.value === paid.amount
      && hooked.newlyIssuedTokenCount === paid.newlyIssuedTokenCount && sameHex(hooked.payerMetadata, paid.metadata)
      && (routed || same(hooked.amount.token, reviewed.token));
    if (!ours) fail('A pay hook record conflicts with the payment.');
    const { token, decimals, value } = hooked.amount;
    if (delivered && (!same(delivered.token, token) || delivered.decimals !== Number(decimals))) return proven;
    delivered = { amount: value, token, decimals: Number(decimals) };
    const hook = event.args.hook;
    const buyback = generationNames('JBBuybackHook').find((name) => {
      const address = getAddress(name, chainId);
      return address && same(address, hook);
    });
    windows.push({ hook, buyback, terminal: pay.log.address, logs: logs.slice(opened + 1, at) });
    opened = at;
  }

  // The terminal's context records what it accepted and in which asset even when the input was routed.
  if (proven.paidAmount == null && delivered) proven.delivered = delivered;
  const shops = windows.filter((window) => reviewed.shopHook && same(window.hook, reviewed.shopHook));
  const buybacks = windows.filter((window) => window.buyback);
  if (shops.length === 1) Object.assign(proven, shopOutcome(shops[0], chainId, pay.log.address, paid.beneficiary));
  // An unrecognized hook, or a second buyback, may have issued tokens these logs cannot attribute.
  if (shops.length + buybacks.length === windows.length && buybacks.length <= 1) {
    const projectToken = reviewed.projectToken && !same(reviewed.projectToken, zeroAddress) ? reviewed.projectToken : null;
    proven.tokenCount = tokenCount(logs, paid, buybacks[0], chainId, projectId, projectToken);
  }
  return proven;
}

/**
 * What the receipt of a reviewed project payment proves, or null when it does not prove that payment.
 * @param {object} receipt - A successful receipt with from, to, transactionHash and its logs in order
 * @param {object} context - Reviewed {chainId, hash, projectId, payer, beneficiary, terminal, token, amount,
 *   metadata, shopHook, projectToken?}; `terminal` is the address the transaction was sent to
 * @returns {{paidAmount: bigint|null, tokenCount: bigint|null, tiers: {id: number, qty: number}[], credit: bigint,
 *   beneficiary: string, delivered?: {amount: bigint, token: string, decimals: number}}|null} Null amounts and empty lists are details the logs leave unproven
 */
export function confirmedProjectPayment(receipt, context) {
  // Malformed input, a malformed relevant log and conflicting evidence all fail closed.
  try { return prove(receipt, context); } catch (_) { return null; }
}
