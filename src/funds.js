// src/funds.js
// Whether a wallet holds the ETH an action needs, read from its balance. A node's own "insufficient funds"
// answer is no evidence: the Center gateway reports every failed call as "RPC request failed". A balance that
// cannot be read is unknown, never zero, so it refuses nothing.
// `clientOf(chainId)` is the caller's public client for a chain.
// The rules and lines mirror @bananapus/nana-sdk-core's review/funding, which juicebox.money and revnet.money use.

import { formatEther } from 'viem';
import { chainNameFor } from './chain.js';

var MAINNETS = [1, 8453, 42161, 10];
var TESTNETS = [11155111, 84532, 421614, 11155420];

// "0.0105 ETH", or "~0.0439 ETH" when rounded to three significant digits.
export function ethAmount(wei) {
  var exact = formatEther(wei);
  var shown = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 }).format(Number(exact));
  return (shown === exact ? '' : '~') + shown + ' ETH';
}

// Two amounts to tell apart: rounded as elsewhere, or exact when rounding makes them read alike.
function apart(a, b) {
  var rounded = [ethAmount(a), ethAmount(b)];
  return a === b || rounded[0].replace('~', '') !== rounded[1].replace('~', '') ? rounded : [formatEther(a) + ' ETH', formatEther(b) + ' ETH'];
}

// The chains a Relayr payment for these destinations can be made on, in the order chains are named.
export function relayrPaymentChains(chainIds) {
  var ids = (chainIds || []).map(Number);
  if (!ids.length) return [];
  if (ids.every(function (id) { return MAINNETS.includes(id); })) return MAINNETS;
  if (ids.every(function (id) { return TESTNETS.includes(id); })) return TESTNETS;
  return [];
}

// `account`'s ETH on `chainId`, or null when it cannot be read.
async function balanceOn(chainId, account, clientOf) {
  try {
    var balance = await clientOf(Number(chainId)).getBalance({ address: account });
    return typeof balance === 'bigint' ? balance : null;
  } catch (_) { return null; }
}

function named(chainIds) {
  return new Intl.ListFormat('en-US', { type: 'disjunction' }).format(chainIds.map(function (id) { return chainNameFor(id); }));
}

// The line for `account` holding less than `amount` on the chain, or null when it holds enough or its balance
// cannot be read. `what` opens the amount: "This sends", "The payment is".
export async function shortfallLine(chainId, account, amount, what, clientOf) {
  if (!account || !(amount > 0n)) return null;
  var balance = await balanceOn(chainId, account, clientOf);
  if (balance === null || balance >= amount) return null;
  var shown = apart(amount, balance);
  return 'Not enough ETH on ' + chainNameFor(chainId) + '. ' + what + ' ' + shown[0] + ' and this wallet holds ' + shown[1] + '.';
}

// Refuses, before anything is signed, a Relayr bundle `account` cannot pay for on any payment chain of its
// destinations. The payment is the calls' value plus a fee no one knows before the quote, so a wallet needs more
// than `value` on one chain, and some ETH even when the calls carry none. Refuses only when every balance was read.
export async function requireRelayrFunds(destinationChainIds, value, account, clientOf) {
  var chains = relayrPaymentChains(destinationChainIds);
  if (!chains.length || !account) return;
  var read = await Promise.all(chains.map(function (id) { return balanceOn(id, account, clientOf); }));
  if (read.some(function (balance) { return balance === null; })) return;
  var most = read.reduce(function (best, balance, index) { return balance > read[best] ? index : best; }, 0);
  if (read[most] > value) return;
  var shown = apart(value, read[most]);
  throw new Error(read[most] === 0n
    ? 'No ETH to pay with. Add ETH on ' + named(chains) + ', then try again.'
    : value === 0n
      ? 'Not enough ETH to pay the network fee. Add ETH on ' + named(chains) + ', then try again.'
      : 'Not enough ETH. This needs more than ' + shown[0] + ' on ' + named(chains) + ', and this wallet\'s largest balance is ' + shown[1] + ' on ' + chainNameFor(chains[most]) + '.');
}

// What `account` is known not to afford among a Relayr quote's payment options: `short`, the chains to show as
// unavailable, and `line`, set when that is every one of them, with the lowest cost and the largest balance.
export async function unaffordableRelayrPayments(options, account, clientOf) {
  var short = new Set();
  if (!account || !options.length) return { short: short, line: null };
  var read = await Promise.all(options.map(function (payment) { return balanceOn(payment.chain, account, clientOf); }));
  options.forEach(function (payment, index) {
    if (read[index] !== null && read[index] < BigInt(payment.amount)) short.add(Number(payment.chain));
  });
  if (short.size < options.length) return { short: short, line: null };
  var lowest = options.reduce(function (best, payment) { return BigInt(payment.amount) < BigInt(best.amount) ? payment : best; });
  var most = read.reduce(function (best, balance, index) { return balance > read[best] ? index : best; }, 0);
  var shown = apart(BigInt(lowest.amount), read[most]);
  return { short: short, line: 'Not enough ETH to pay. The lowest cost is ' + shown[0] + ' on ' + chainNameFor(lowest.chain)
    + ', and this wallet\'s largest balance is ' + shown[1] + ' on ' + chainNameFor(options[most].chain) + '. Add ETH, then try again.' };
}
