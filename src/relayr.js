import { assertShopCallPolicy } from './shop-policy.js';
// src/relayr.js
// Cross-chain transaction submission via relayr (the permissionless Bananapus relay), modelled on the
// revnet-app / juice-sdk-v4 flow. Each per-chain call is wrapped as an ERC-2771 meta-transaction:
// the operator signs an OpenZeppelin ForwardRequest, we encode `ERC2771Forwarder.execute(req)`, and
// relayr executes that on every chain after a single prepaid payment.
//
// Flow:
//   1. buildForwardedTx(chainId, from, to, data)  -> signs ForwardRequest, returns {chain, target, data, value}
//   2. relayrPostBundle(transactions)             -> POST /v1/bundle/prepaid -> { bundle_uuid, payment_info }
//   3. relayrPay(payment)                         -> one onchain payment funds all chains
//   4. relayrPoll(uuid, onUpdate)                 -> GET /v1/bundle/{uuid} until every tx is complete
//
// No API key. Host confirmed from juice-sdk-v4: https://api.relayr.ba5ed.com

import { decodeFunctionData, encodeFunctionData, isAddress, keccak256, stringToHex } from 'viem';
import { RELAYR_PAYMENT_INTRO } from './relayr-lines.js';
import { getWalletClient, invokeWallet, isSafeConnected, getAccount, createPublicClientForChain, getAddress, switchChain, getViewAs, VIEW_AS_TX_ERROR, waitForTrackedTransactionReceipt, confirmTransactionModal } from './component-base.js';
import { CHAINS, chainNameFor } from './chain.js';
import { decodeSafeExecRelayrTx, hasExactSafeExecutionSuccess, readSafeUintBounded } from './safe.js';
import { gasWithHeadroom } from './gas.js';
import { isExplicitWalletRejection } from './write-hold.js';
import { browserLocks, requestKeeping, isLockLost, assertLocksHeld } from './browser-locks.js';
import { shortfallLine } from './funds.js';

var RELAYR_API = 'https://api.relayr.ba5ed.com';
var RELAYR_PENDING_PREFIX = 'jb-relayr-pending-v1:';
// Room for a failed ask and a second one: a four-chain quote takes about 20 s, and a failure up to 40.
var RELAYR_QUOTE_TIMEOUT_MS = 90 * 1000;
var RELAYR_QUOTE_ATTEMPTS = 3;
var RELAYR_STATUS_REQUEST_TIMEOUT_MS = 15 * 1000;
// Consecutive 404s that prove the uuid was never Relayr's rather than a single blip from the gateway.
var RELAYR_NOT_FOUND_ATTEMPTS = 3;
var RELAYR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var RELAYR_KNOWN_QUOTES = new Map();
var RELAYR_QUOTED_REQUESTS = new Map();
var RELAYR_SIGNED_FORWARD_REQUESTS = new Map();
// Proof marks survive this page's UI snapshots. Neither Relayr nor a saved JSON record can supply one.
var verifiedDestinations = new WeakSet();
export function relayrDestinationVerified(record) { return verifiedDestinations.has(record); }
export function verifiedRelayrCount(records) { return (records || []).filter(relayrDestinationVerified).length; }

var RELAYR_NONCE_RESERVATIONS_KEY = 'jb-relayr-forwarder-nonces-v1';

// Exact quotes remain in memory only. After reload the durable marker prevents fresh signatures, while
// callers explain that an unpaid quote cannot be reconstructed automatically from its fingerprints.
export function relayrResumeQuotedBundle(scope) {
  var session = loadRelayrPendingSession(scope);
  if (!session || session.paymentState !== 'quoted') return null;
  var quote = RELAYR_KNOWN_QUOTES.get(relayrPendingStorageKey(scope, session));
  return quote && quote.bundle_uuid === session.bundleUuid ? quote : null;
}

// Called inside the payment Web Lock immediately before persisting the sending marker. A second review
// of the same bundle must not overwrite a payment that another window already submitted.
export function requireUnpaidRelayrSession(scope, bundleUuid) {
  var session = loadRelayrPendingSession(scope);
  if (!session || session.bundleUuid !== bundleUuid || session.paymentState !== 'quoted' || session.paymentHash) {
    var pending = new Error('This Relayr payment is already pending or its saved quote changed. Check the original request before paying again.');
    pending.code = 'RELAYR_PENDING_CONFLICT'; throw pending;
  }
  return session;
}

// Relayr's prepaid-native payment endpoint is deliberately pinned client-side. A quote is an untrusted HTTP
// response: accepting an arbitrary `target` + `calldata` here would turn a compromised API into a wallet
// transaction oracle (for example, an ERC-20 approve disguised as "Pay & execute"). The same immutable runtime
// is deployed at this address on all eight supported mainnet/Sepolia payment chains. Its sole entry point receives the
// quote's bytes16 bundle UUID and uint40 deadline, forwards msg.value to Relayr's fixed receiver, and emits the
// payment event. Keep the code hash, address, selector, and exact two-word calldata schema frozen together.
export var RELAYR_PAYMENT_ADDRESS = '0x1c05f7841379d4393574c0ffa17908ec40ffd97d';
export var RELAYR_PAYMENT_SELECTOR = '0x103903a7';
export var RELAYR_PAYMENT_CODE_HASH = '0x6006b5acadb4cd60aa5c00cb844c34563e182dff83d4f4ff4fde226f7df16fa6';
export var RELAYR_NATIVE_TOKEN = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
var RELAYR_MAINNET_CHAINS = new Set([1, 10, 8453, 42161]);
var RELAYR_TESTNET_CHAINS = new Set([11155111, 11155420, 84532, 421614]);
// Payment deployments are authenticated independently by the frozen runtime above on every send.
var RELAYR_PAYMENT_CHAINS = new Set([...RELAYR_MAINNET_CHAINS, ...RELAYR_TESTNET_CHAINS]);
export function relayrSupportsChain(chainId) {
  return Number.isSafeInteger(Number(chainId)) && (RELAYR_MAINNET_CHAINS.has(Number(chainId)) || RELAYR_TESTNET_CHAINS.has(Number(chainId)));
}

function relayrNetworkFamily(chainIds) {
  if (!Array.isArray(chainIds) || !chainIds.length || !chainIds.every(relayrSupportsChain)) return null;
  if (chainIds.every(function (id) { return RELAYR_MAINNET_CHAINS.has(Number(id)); })) return 'mainnet';
  if (chainIds.every(function (id) { return RELAYR_TESTNET_CHAINS.has(Number(id)); })) return 'testnet';
  return null;
}

// Ordinary forwarded bundles have one independent request per supported destination. Multiple requests
// for the same sender on one chain would otherwise sign the same live forwarder nonce.
export function relayrSupportsChains(chainIds) {
  return !!relayrNetworkFamily(chainIds)
    && new Set(chainIds.map(Number)).size === chainIds.length;
}
var RELAYR_PAYMENT_GAS = 150000n;
var RELAYR_PAYMENT_CODE_MAX_BYTES = 2048;

function relayrDeadlineSeconds(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    var numeric = Number(value);
    if (Number.isSafeInteger(numeric) && numeric >= 0) return numeric;
  }
  var milliseconds = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return null;
  return Math.floor(milliseconds / 1000);
}

// Decode and authenticate the complete payment schema against the quote we just requested. Exported so the
// boundary stays regression-testable without a wallet or DOM.
export function relayrPaymentDetails(payment, expectedBundleUuid, nowSeconds) {
  var chainId = Number(payment && payment.chain);
  if (!Number.isSafeInteger(chainId) || !RELAYR_PAYMENT_CHAINS.has(chainId) || !CHAINS[chainId]) {
    throw new Error('Relayr returned an unsupported payment chain.');
  }
  if (!payment || !isAddress(payment.target, { strict: false }) || payment.target.toLowerCase() !== RELAYR_PAYMENT_ADDRESS) {
    throw new Error('Relayr returned an unrecognized payment contract.');
  }
  if (String(payment.token || '').toLowerCase() !== RELAYR_NATIVE_TOKEN) {
    throw new Error('Relayr returned an unsupported payment token.');
  }
  var amount;
  try { amount = BigInt(payment.amount); } catch (_) { throw new Error('Relayr returned an invalid payment amount.'); }
  if (amount < 0n) throw new Error('Relayr returned an invalid payment amount.');

  var bundleUuid = String(expectedBundleUuid || '').toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(bundleUuid)) {
    throw new Error('Relayr returned an invalid bundle ID.');
  }
  var calldata = String(payment.calldata || '').toLowerCase();
  // 4-byte selector + ABI word(bytes16, right-padded) + ABI word(uint40).
  if (!/^0x[0-9a-f]{136}$/.test(calldata)) throw new Error('Relayr returned invalid payment calldata.');
  if (calldata.slice(0, 10) !== RELAYR_PAYMENT_SELECTOR) throw new Error('Relayr returned an unrecognized payment function.');
  var compactUuid = bundleUuid.replace(/-/g, '');
  if (calldata.slice(10, 74) !== compactUuid + '0'.repeat(32)) {
    throw new Error('Relayr payment calldata does not match this bundle.');
  }
  var deadline;
  try { deadline = BigInt('0x' + calldata.slice(74, 138)); } catch (_) { throw new Error('Relayr returned invalid payment calldata.'); }
  if (deadline > 0xffffffffffn) throw new Error('Relayr returned an invalid payment deadline.');
  var quotedDeadline = relayrDeadlineSeconds(payment.payment_deadline);
  if (quotedDeadline == null || BigInt(quotedDeadline) !== deadline) {
    throw new Error('Relayr payment calldata does not match the quote deadline.');
  }
  var now = Number.isSafeInteger(nowSeconds) ? nowSeconds : Math.floor(Date.now() / 1000);
  if (deadline <= BigInt(now + 15)) throw new Error('This Relayr quote expired. Review the action again for a new quote.');
  return { chainId: chainId, target: RELAYR_PAYMENT_ADDRESS, amount: amount, calldata: calldata, bundleUuid: bundleUuid, deadline: deadline };
}

// Authenticate and snapshot every displayed option before a user chooses where to fund the bundle.
export function relayrPaymentOptions(quote) {
  if (!quote || !Array.isArray(quote.payment_info) || !quote.payment_info.length) throw new Error('Relayr returned no payment option.');
  var bound = RELAYR_QUOTED_REQUESTS.get(quote.bundle_uuid);
  var destinations = bound ? bound.transactions : quote.expected_transactions;
  var family = relayrNetworkFamily((destinations || []).map(function (request) { return request.chain; }));
  if (!family) throw new Error('The Relayr quote must identify destinations in one supported network family.');
  var options = quote.payment_info.map(function (payment) {
    var details = relayrPaymentDetails(payment, quote.bundle_uuid);
    return Object.freeze({ chain: details.chainId, target: details.target, token: RELAYR_NATIVE_TOKEN,
      amount: details.amount.toString(), calldata: details.calldata, payment_deadline: details.deadline.toString() });
  }).filter(function (payment) { return relayrNetworkFamily([payment.chain]) === family; });
  if (!options.length) throw new Error('Relayr returned no payment option in the destination network family.');
  return options.sort(function (a, b) { return BigInt(a.amount) < BigInt(b.amount) ? -1 : BigInt(a.amount) > BigInt(b.amount) ? 1 : a.chain - b.chain; });
}

function relayrBoundPaymentDetails(payment, bundleUuid) {
  var bound = RELAYR_QUOTED_REQUESTS.get(bundleUuid);
  if (!bound) throw new Error('The original Relayr destination quote is unavailable. Resume its saved request before paying.');
  var details = relayrPaymentDetails(payment, bundleUuid);
  if (relayrNetworkFamily(bound.transactions.map(function (request) { return request.chain; })) !== relayrNetworkFamily([details.chainId])) {
    throw new Error('Relayr funding must use the same network family as its destinations. No payment was sent.');
  }
  return details;
}

async function requireRelayrPaymentRuntime(client) {
  var code = await client.request({ method: 'eth_getCode', params: [RELAYR_PAYMENT_ADDRESS, 'latest'] });
  if (typeof code !== 'string' || !/^0x(?:[0-9a-fA-F]{2})+$/.test(code) || (code.length - 2) / 2 > RELAYR_PAYMENT_CODE_MAX_BYTES) {
    throw new Error('Could not authenticate the Relayr payment contract.');
  }
  if (keccak256(code) !== RELAYR_PAYMENT_CODE_HASH) throw new Error('Relayr payment contract code is not recognized.');
}

async function simulateRelayrPayment(client, account, details) {
  var result = await client.request({
    method: 'eth_call',
    params: [{
      from: account, to: details.target, value: '0x' + details.amount.toString(16), data: details.calldata,
      gas: '0x' + RELAYR_PAYMENT_GAS.toString(16),
    }, 'latest'],
  });
  if (result !== '0x') throw new Error('Relayr payment simulation returned an unexpected result.');
}

// A backend fetch can stall without ever rejecting, which used to leave the UI frozen forever. Bound each
// HTTP attempt; status polling will retry the same bundle, while quote requests fail before any payment.
function relayrFetch(url, options, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var requestOptions = Object.assign({}, options || {});
    if (controller) requestOptions.signal = controller.signal;
    var timer = setTimeout(function () {
      if (controller) controller.abort();
      var error = new Error('Relayr request timed out.');
      error.code = 'RELAYR_HTTP_TIMEOUT';
      reject(error);
    }, Math.max(1, Number(timeoutMs) || RELAYR_STATUS_REQUEST_TIMEOUT_MS));
    fetch(url, requestOptions).then(function (value) {
      clearTimeout(timer); resolve(value);
    }, function (error) {
      clearTimeout(timer); reject(error);
    });
  });
}

// Minimal OpenZeppelin ERC2771Forwarder surface.
var FORWARDER_ABI = [
  { type: 'function', name: 'nonces', stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'eip712Domain', stateMutability: 'view', inputs: [], outputs: [
    { name: 'fields', type: 'bytes1' }, { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
    { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
    { name: 'salt', type: 'bytes32' }, { name: 'extensions', type: 'uint256[]' } ] },
  { type: 'function', name: 'execute', stateMutability: 'payable', outputs: [], inputs: [
    { name: 'request', type: 'tuple', components: [
      { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
      { name: 'gas', type: 'uint256' }, { name: 'deadline', type: 'uint48' },
      { name: 'data', type: 'bytes' }, { name: 'signature', type: 'bytes' } ] }] },
];
FORWARDER_ABI.push({ type: 'function', name: 'executeBatch', stateMutability: 'payable', outputs: [], inputs: [
  { name: 'requests', type: 'tuple[]', components: FORWARDER_ABI[2].inputs[0].components },
  { name: 'refundReceiver', type: 'address' }] });
var TRUSTED_FORWARDER_ABI = [{ type: 'function', name: 'isTrustedForwarder', stateMutability: 'view',
  inputs: [{ name: 'forwarder', type: 'address' }], outputs: [{ type: 'bool' }] }];

export async function relayrSupportsForwarding(chainId, target) {
  if (!relayrSupportsChain(chainId)) return false;
  var forwarder = getAddress('ERC2771Forwarder', chainId);
  if (!forwarder) return false;
  try {
    return await createPublicClientForChain(chainId).readContract({ address: target, abi: TRUSTED_FORWARDER_ABI,
      functionName: 'isTrustedForwarder', args: [forwarder] }) === true;
  } catch (_) { return false; }
}

// Sign an ERC-2771 ForwardRequest for `to`/`data` on `chainId` and return the relayr transaction entry.
// The EIP-712 domain (name/version) is read from the forwarder at runtime (EIP-5267) so we never guess it.
// `value` is the ETH forwarded to the target (e.g. a project-creation fee); the relayer sends it with
// `execute`, so it appears as the bundle tx's `value` and Relayr's quote covers it.
// `locks` are the caller's run locks (a plan's lock): the signature prompt opens only while they are held.
// expectedNonce: sign only at this forwarder nonce (a replacement for an earlier request at the same nonce).
// offset: how many of this run's requests on the chain are signed before this one. It takes the nonce that many after the live one.
export async function buildForwardedTx(chainId, from, to, data, gasHint, value, executionDeadline, locks, expectedNonce, offset) {
  assertShopCallPolicy(data, to);
  if (getViewAs()) throw new Error(VIEW_AS_TX_ERROR);
  if (!relayrSupportsChain(chainId)) throw new Error('Relayr does not support this destination chain. Use a direct wallet transaction.');
  var forwarder = getAddress('ERC2771Forwarder', chainId);
  if (!forwarder) throw new Error('No ERC2771Forwarder on ' + chainNameFor(chainId));
  var pub = createPublicClientForChain(chainId);
  var wallet = getWalletClient();
  var reviewedSafe = isSafeConnected();
  if (!wallet) throw new Error('Connect a wallet to continue');
  var val = value || 0n;

  // Forwarding only preserves the wallet's identity when the recipient explicitly trusts this deployment.
  // In particular, a generic ABI target must never silently receive a relayer as its effective caller.
  var trusted = await pub.readContract({ address: to, abi: TRUSTED_FORWARDER_ABI,
    functionName: 'isTrustedForwarder', args: [forwarder] }).catch(function () { return false; });
  if (trusted !== true) throw new Error('This contract does not support the trusted forwarder on ' + chainNameFor(chainId) + '. Use a direct wallet transaction.');

  // MetaMask (and especially a Ledger via MetaMask) reject eth_signTypedData_v4 when the EIP-712 domain's
  // chainId differs from the wallet's ACTIVE chain ("Provided chainId X must match the active chainId Y").
  // Each forward request is domain-bound to its target chain, so switch the wallet there before signing.
  try {
    var active = await wallet.getChainId();
    if (active !== Number(chainId)) {
      await switchChain(Number(chainId));
      wallet = getWalletClient(); // switchChain recreates the client on the new chain
    }
  } catch (e) {
    throw new Error('Switch your wallet to ' + chainNameFor(chainId) + ' to sign its request (' + ((e && e.message) || e) + ')');
  }
  if (!getAccount() || getAccount().toLowerCase() !== from.toLowerCase()) throw new Error('Connected account changed. Review the cross-chain request again.');

  var domTuple = await pub.readContract({ address: forwarder, abi: FORWARDER_ABI, functionName: 'eip712Domain', args: [] });
  if (domTuple[0] !== '0x0f' || BigInt(domTuple[3]) !== BigInt(chainId)
      || String(domTuple[4]).toLowerCase() !== forwarder.toLowerCase()
      || !Array.isArray(domTuple[6]) || domTuple[6].length) throw new Error('The forwarder domain does not match this chain and deployment.');
  var domainName = domTuple[1], domainVersion = domTuple[2];
  var nonce = BigInt(await pub.readContract({ address: forwarder, abi: FORWARDER_ABI, functionName: 'nonces', args: [from] })) + BigInt(offset || 0);
  if (expectedNonce != null && BigInt(nonce) !== BigInt(expectedNonce)) throw new Error('The earlier request on ' + chainNameFor(chainId) + ' may have run. Nothing was signed; check that chain first.');

  var deadline = Math.floor(Date.now() / 1000) + 47 * 3600; // uint48 seconds (< 48h Relayr max)
  if (executionDeadline != null) {
    if (!Number.isSafeInteger(Number(executionDeadline)) || Number(executionDeadline) <= Math.floor(Date.now() / 1000) + 15) throw new Error('This ruleset schedule expired. Rebuild and review it before signing.');
    deadline = Math.min(deadline, Number(executionDeadline));
  }
  // Measure the destination call rather than signing a flat guess. The forwarder caps the
  // inner call at `gas` and reverts `execute` if it runs out, so an undersized constant
  // burns a bundle the user has already paid for; an oversized one inflates every quote.
  // A caller hint is only a floor. Always try a live estimate and raise the
  // signed limit to the larger value so stale constants cannot cap execution.
  var gas = gasHint;
  try {
    var estimated = await pub.estimateGas({ account: forwarder, to: to, data: data + from.slice(2).toLowerCase(), value: val });
    var buffered = gasWithHeadroom(estimated);
    if (!gas || BigInt(gas) < buffered) gas = buffered;
  } catch (_) {
    if (!gas) gas = 500000n; // estimation unavailable — Relayr still simulates server-side and refuses a bad quote
  }

  if (deadline <= Math.floor(Date.now() / 1000) + 15) throw new Error('This ruleset schedule expired. Rebuild and review it before signing.');
  var signature = await invokeWallet(chainId, from, reviewedSafe, function (current) { return current.signTypedData({
    account: from,
    domain: { name: domainName, version: domainVersion, chainId: BigInt(chainId), verifyingContract: forwarder },
    types: { ForwardRequest: [
      { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
      { name: 'gas', type: 'uint256' }, { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint48' }, { name: 'data', type: 'bytes' } ] },
    primaryType: 'ForwardRequest',
    message: { from: from, to: to, value: val, gas: gas, nonce: nonce, deadline: deadline, data: data },
  }); }, function () {
    if (deadline <= Math.floor(Date.now() / 1000) + 15) throw new Error('This ruleset schedule expired. Rebuild and review it before signing.');
    assertShopCallPolicy(data, to);
  }, locks);
  if (!getAccount() || getAccount().toLowerCase() !== from.toLowerCase()) throw new Error('Connected account changed. Review the cross-chain request again.');

  var requestData = { from: from, to: to, value: val, gas: gas, deadline: deadline, data: data, signature: signature };
  var execData = encodeFunctionData({ abi: FORWARDER_ABI, functionName: 'execute', args: [requestData] });
  var entry = { chain: Number(chainId), target: forwarder, data: execData, value: val.toString() };
  // execute(request) omits the signed nonce. Keep its exact local signature binding; never infer that nonce
  // later from a changed onchain value or accept caller-supplied metadata as a substitute for this proof.
  RELAYR_SIGNED_FORWARD_REQUESTS.set(relayrRequestFingerprint(Object.assign({}, entry, { virtual_nonce: 0 })), {
    chain: Number(chainId), forwarder: forwarder.toLowerCase(), signer: from.toLowerCase(),
    nonce: BigInt(nonce).toString(), deadline: String(deadline),
  });
  return entry;
}

function forwardedPublicationProofs(transactions, journal) {
  return transactions.map(function (request) {
    var forwarder = getAddress('ERC2771Forwarder', request.chain);
    if (!forwarder || String(request.target).toLowerCase() !== forwarder.toLowerCase()) return null;
    var hash = relayrRequestFingerprint(Object.assign({}, request, { virtual_nonce: 0 }));
    var proof = RELAYR_SIGNED_FORWARD_REQUESTS.get(hash);
    if (!proof) throw new Error('This forwarded request is missing its original signed nonce proof. Reopen its original review before publication.');
    if (!journal || !journal.scope || String(journal.account || getAccount()).toLowerCase() !== proof.signer) {
      throw new Error('A forwarded Relayr request needs its original signer and durable action scope.');
    }
    return Object.assign({}, proof, { scope: journal.scope, requestHash: hash });
  }).filter(Boolean);
}

// The signer's forwarder nonce and the chain time, read at one block.
export async function relayrForwarderState(chainId, account) {
  var forwarder = getAddress('ERC2771Forwarder', chainId), client = createPublicClientForChain(chainId);
  var block = await client.getBlock({ blockTag: 'latest' });
  if (!forwarder || !block || block.number == null || block.timestamp == null) throw new Error('Could not read ' + chainNameFor(chainId) + '. Nothing was signed.');
  var nonce = BigInt(await client.readContract({ address: forwarder, abi: FORWARDER_ABI, functionName: 'nonces', args: [account], blockNumber: block.number }));
  return { chainNonce: nonce, timestamp: BigInt(block.timestamp) };
}
// The nonce and deadline this window signed into a forwarded entry, with the hash Relayr binds it by.
export function relayrSignedProofOf(entry) {
  var requestHash = relayrRequestFingerprint(Object.assign({}, entry, { virtual_nonce: 0 }));
  var proof = RELAYR_SIGNED_FORWARD_REQUESTS.get(requestHash);
  return proof ? { requestHash: requestHash, nonce: proof.nonce, deadline: proof.deadline } : null;
}
// One entry per chain: a chain's signed `execute` entries become one `executeBatch` that runs them in order in one
// transaction. It refunds no one, so a request that is not valid reverts them all. A call that fails inside it does
// not revert the batch: its receipt is proven from each request's own success log (see relayr-destination.js).
export function batchForwardedTxs(txs) {
  var out = [], groups = new Map();
  txs.forEach(function (tx) {
    var forwarder = getAddress('ERC2771Forwarder', tx.chain);
    var request = forwarder && String(tx.target).toLowerCase() === forwarder.toLowerCase() ? decodeForwardedRequest(tx.data) : null;
    var group = request && groups.get(tx.chain);
    if (group) return group.push({ tx: tx, request: request });
    if (request) groups.set(tx.chain, [{ tx: tx, request: request }]);
    out.push(tx);
  });
  return out.map(function (tx) {
    var group = groups.get(tx.chain);
    if (!group || group[0].tx !== tx || group.length < 2) return tx;
    var proofs = group.map(function (item) { return RELAYR_SIGNED_FORWARD_REQUESTS.get(relayrRequestFingerprint(Object.assign({}, item.tx, { virtual_nonce: 0 }))); });
    if (proofs.some(function (proof, index) { return !proof || BigInt(proof.nonce) !== BigInt(proofs[0].nonce) + BigInt(index); })) {
      throw new Error('These same-chain requests were not signed at consecutive nonces. Review the action again.');
    }
    if (group.some(function (item) { return BigInt(item.tx.value || 0) > 0n; })) {
      throw new Error('Calls that send the network\'s native token run one per chain in a bundle.');
    }
    var entry = { chain: tx.chain, target: tx.target,
      data: encodeFunctionData({ abi: FORWARDER_ABI, functionName: 'executeBatch', args: [group.map(function (item) { return item.request; }), '0x0000000000000000000000000000000000000000'] }),
      value: '0' };
    // The batch is reserved at its first request's nonce and lives until its earliest deadline.
    RELAYR_SIGNED_FORWARD_REQUESTS.set(relayrRequestFingerprint(Object.assign({}, entry, { virtual_nonce: 0 })), Object.assign({}, proofs[0], {
      deadline: String(Math.min.apply(Math, proofs.map(function (proof) { return Number(proof.deadline); }))) }));
    return entry;
  });
}
export function decodeForwardedRequest(data) {
  try { var decoded = decodeFunctionData({ abi: FORWARDER_ABI, data: data }); return decoded.functionName === 'execute' ? decoded.args[0] : null; }
  catch (_) { return null; }
}

function nonceReservationKey(value) { return [value.chain, value.forwarder, value.signer, value.nonce].join(':'); }
function readNonceReservations() {
  try {
    var raw = localStorage.getItem(RELAYR_NONCE_RESERVATIONS_KEY);
    if (!raw) return [];
    var rows = JSON.parse(raw), seen = new Set();
    if (!Array.isArray(rows) || rows.length > 512) throw new Error();
    rows.forEach(function (row) {
      if (!row || !relayrSupportsChain(row.chain) || !isAddress(row.forwarder, { strict: false })
          || !isAddress(row.signer, { strict: false }) || !/^\d+$/.test(row.nonce) || !/^\d+$/.test(row.deadline)
          || BigInt(row.nonce) >= 1n << 256n || BigInt(row.deadline) >= 1n << 48n
          || typeof row.scope !== 'string' || !row.scope || !/^0x[0-9a-f]{64}$/.test(row.requestHash || '')) throw new Error();
      row.forwarder = row.forwarder.toLowerCase(); row.signer = row.signer.toLowerCase();
      row.nonce = BigInt(row.nonce).toString(); row.chain = Number(row.chain);
      var key = nonceReservationKey(row);
      if (seen.has(key)) throw new Error();
      seen.add(key);
    });
    return rows;
  } catch (_) { throw new Error('The saved Relayr nonce reservations cannot be read. Keep the original requests and enable browser storage before publishing another bundle.'); }
}
// Reservations a later publication pruned after proving them expired and unused onchain, with that proof:
// a quote whose reservation was pruned can still be retired. Best effort; without it the quote stays held.
var RELAYR_EXPIRED_UNUSED_KEY = 'jb-relayr-expired-unused-v1';
function readExpiredUnused() {
  try { var rows = JSON.parse(localStorage.getItem(RELAYR_EXPIRED_UNUSED_KEY) || '[]'); return Array.isArray(rows) ? rows : []; }
  catch (_) { return []; }
}
function keepExpiredUnused(rows) {
  if (!rows.length) return;
  // ponytail: newest 256 kept; an older pruned quote falls back to held, as before this record existed.
  try { localStorage.setItem(RELAYR_EXPIRED_UNUSED_KEY, JSON.stringify(readExpiredUnused().concat(rows).slice(-256))); } catch (_) {}
}
// Written only while `locks` (the publication lock, plus the caller's run locks when reserving) are held.
async function writeNonceReservations(rows, locks) {
  await assertLocksHeld(locks);
  try {
    if (rows.length > 512) throw new Error();
    var raw = JSON.stringify(rows);
    localStorage.setItem(RELAYR_NONCE_RESERVATIONS_KEY, raw);
    if (localStorage.getItem(RELAYR_NONCE_RESERVATIONS_KEY) !== raw) throw new Error();
  } catch (_) { throw new Error('The forwarded nonce reservations could not be saved. Enable browser storage. Nothing was published or paid.'); }
}

// Called only while the shared publication Web Lock (`lock`) is held. Reservations belong to signer + forwarder +
// chain + signed nonce across ALL action scopes. Clearing an action's UI receipt does not retire this guard.
// Only a chain-proven expired signature or consumed nonce makes its published request unable to execute.
// Returns the reservations this call added, so a definite pre-POST abort can remove exactly those.
// replacing: a new request may take the place of this same action's request at the SAME signer, chain and nonce.
// Both requests share the nonce, so at most one of them can ever execute.
async function reserveForwardedPublication(proofs, locks, replacing) {
  if (!proofs.length) return [];
  var rows = readNonceReservations(), seen = new Set(), displaced = [], expiredUnused = [];
  for (var proof of proofs) {
    var key = nonceReservationKey(proof);
    if (seen.has(key)) throw new Error('This Relayr bundle repeats a signed forwarder nonce. Review the action again.');
    seen.add(key);
    var client = createPublicClientForChain(proof.chain);
    var state;
    try {
      var block = await client.getBlock({ blockTag: 'latest' });
      if (!block || block.number == null || block.timestamp == null) throw new Error();
      state = { timestamp: BigInt(block.timestamp), nonce: BigInt(await client.readContract({ address: proof.forwarder,
        abi: FORWARDER_ABI, functionName: 'nonces', args: [proof.signer], blockNumber: block.number })) };
      if (state.timestamp < 0n || state.nonce < 0n) throw new Error();
    } catch (_) { throw new Error('Could not verify the signed forwarder nonce and chain timestamp on ' + chainNameFor(proof.chain) + '. Nothing was published or paid.'); }
    if (state.nonce !== BigInt(proof.nonce) || state.timestamp > BigInt(proof.deadline)) {
      throw new Error('The signed forwarder request is stale on ' + chainNameFor(proof.chain) + '. Review its original nonce and deadline before publishing.');
    }
    rows = rows.filter(function (row) {
      var keep = row.chain !== proof.chain || row.forwarder !== proof.forwarder || row.signer !== proof.signer
        || !(state.nonce > BigInt(row.nonce) || state.timestamp > BigInt(row.deadline));
      if (!keep && state.nonce <= BigInt(row.nonce) && state.timestamp > BigInt(row.deadline)) {
        expiredUnused.push(Object.assign({}, row, { proof: { chain: row.chain, requestHash: row.requestHash, blockNumber: String(block.number), timestamp: String(state.timestamp), nonce: String(state.nonce) } }));
      }
      return keep;
    });
    rows = rows.filter(function (row) {
      var gone = replacing && nonceReservationKey(row) === key && row.scope === proof.scope;
      if (gone) displaced.push(row);
      return !gone;
    });
    var conflict = rows.find(function (row) { return nonceReservationKey(row) === key; });
    if (conflict) {
      var error = new Error('Another saved Relayr request already reserves this signer’s nonce on ' + chainNameFor(proof.chain) + '. Resume its original action (' + conflict.scope + '); do not publish or fund a competing bundle.');
      error.code = 'RELAYR_NONCE_RESERVED'; error.scope = conflict.scope;
      throw error;
    }
    rows.push(proof);
  }
  await writeNonceReservations(rows, locks);
  keepExpiredUnused(expiredUnused);
  // What this call displaced, so a definite abort before the POST can put it back.
  proofs.displaced = displaced;
  return proofs;
}
// Removes the reservations of an attempt that definitely never reached the POST, under the publication lock.
async function releaseForwardedReservations(proofs, lock) {
  if (!proofs.length) return;
  var keys = new Set(proofs.map(nonceReservationKey));
  await writeNonceReservations(readNonceReservations().filter(function (row) {
    return !keys.has(nonceReservationKey(row)) || !proofs.some(function (proof) { return proof.requestHash === row.requestHash && proof.scope === row.scope; });
  }).concat(proofs.displaced || []), [lock]);
}

// POST the bundle and return { bundle_uuid, payment_info:[{chain,amount,calldata,target,token,payment_deadline}], ... }.
// `lock` is the publication lock this call took for itself; its journal writes are fenced by it, and the quote
// it gets back is saved through that lock's `keep`.
export async function relayrPostBundle(transactions, journal, lock, keep) {
  (transactions || []).forEach(function (request) { assertShopCallPolicy(request.data, request.target); });
  if (!Array.isArray(transactions) || !relayrNetworkFamily(transactions.map(function (tx) { return tx && tx.chain; }))) {
    throw new Error('Relayr destinations must use one supported network family: Ethereum, Base, Arbitrum and Optimism mainnets or their Sepolia testnets.');
  }
  var forwarded = forwardedPublicationProofs(transactions, journal);
  if (!lock && forwarded.length) {
    return requestKeeping('jb-relayr-forwarder-publication-v1', {}, function (held, heldKeep) {
      return relayrPostBundle(transactions, journal, held, heldKeep);
    });
  }
  // Order each chain's transactions by their position in the array (per-chain 0,1,2… virtual nonces) and run in
  // ChainIndependent mode: chains execute in parallel, but a single chain's txs run STRICTLY in that order — each
  // after the previous confirms, against the updated state. This lets a bundle carry sequential same-chain txs
  // (e.g. Safe execTransactions at consecutive nonces) without Relayr quoting every one against the current state
  // (which reverts future-nonce txs — the "Disabled"-mode SimulationReverted). Cross-chain one-per-chain bundles
  // are unchanged (every tx gets virtual nonce 0). Callers must build the array in intended per-chain order.
  var perChain = {};
  var ordered = transactions.map(function (t) {
    var vn = perChain[t.chain] || 0; perChain[t.chain] = vn + 1;
    return Object.assign({}, t, { virtual_nonce: vn });
  });
  var publication = null;
  if (journal && journal.scope) {
    if (!lock) {
      return requestKeeping('jb-relayr-publish:' + String(journal.account || getAccount()).toLowerCase() + ':' + journal.scope, {},
        function (held, heldKeep) { return relayrPostBundle(transactions, journal, held, heldKeep); });
    }
    if (journal.account && (!getAccount() || String(getAccount()).toLowerCase() !== String(journal.account).toLowerCase())) {
      throw new Error('Connected account changed. Review the Relayr request again.');
    }
    // journal.replaces = { bundleUuid }: a paid bundle that finished on some chains only, or its own unpaid
    // replacement, is replaced by same-nonce requests for the unfinished chains. A paid receipt is archived before
    // the new marker is saved. A bundle whose publication or payment outcome is unknown is never replaced.
    var replaced = loadRelayrPendingSession(journal.scope);
    var replaceable = replaced && journal.replaces && replaced.bundleUuid === journal.replaces.bundleUuid
      && (replaced.paymentHash ? !replaced.paymentState : (replaced.paymentState === 'quoted' || replaced.paymentState === 'expired'));
    if (replaceable && !replaced.paymentHash) {
      // Nothing was paid for it: no receipt to keep.
    } else if (replaceable) {
      var archiveKey = 'jb-relayr-retired-v1:' + relayrAccountPart(replaced) + journal.scope + ':' + replaced.bundleUuid;
      var archiveRaw = JSON.stringify({ receipt: replaced, replacedBy: 'same-nonce requests for its unfinished chains' });
      try { localStorage.setItem(archiveKey, archiveRaw); if (localStorage.getItem(archiveKey) !== archiveRaw) throw new Error(); }
      catch (_) { throw new Error('The original receipt could not be archived. Restore browser storage before signing again.'); }
    } else if (replaced) {
      replaced = null;
      var existing = new Error('A previous Relayr request for this action is still saved. Check that request before publishing another bundle.');
      existing.code = 'RELAYR_PUBLICATION_PENDING'; existing.retryable = true; throw existing;
    }
    // The publication lock and the caller's run locks (`journal.locks`) fence the reservation write and, as the
    // last await before the POST, the publication record. A definite abort before the POST removes this attempt's
    // reservations; once the POST may have happened they stay.
    var fence = [lock].concat(journal.locks || []);
    var reserved = await reserveForwardedPublication(forwarded, fence, !!(replaced && journal.replaces));
    try { await assertLocksHeld(fence); } catch (error) {
      await releaseForwardedReservations(reserved, lock).catch(function () {});
      throw error;
    }
    // The archived receipt gives way to the new marker only now, with the reservations written and the locks held.
    var replacing = !!(replaced && journal.replaces);
    var savePublication = function () {
      publication = saveRelayrPendingSession(journal.scope, {
        bundleUuid: 'publication-pending:' + crypto.randomUUID(), account: journal.account || getAccount(),
        paymentState: 'publication', expectedCount: ordered.length,
        scheduleValidUntil: journal.scheduleValidUntil, rulesetCountByChain: journal.rulesetCountByChain, rulesetParentByChain: journal.rulesetParentByChain,
        chains: journal.chains || ordered.map(function (request) { return { id: Number(request.chain), name: chainNameFor(request.chain) }; }),
        publicationRequestHashes: ordered.map(relayrRequestFingerprint), records: [],
      });
    };
    if (replacing) {
      // Under the payment lock, and only if the bundle is still exactly as it was read: a window that started
      // paying it in the meantime keeps it.
      await browserLocks().request('jb-relayr-payment:' + String(replaced.account).toLowerCase(), async function () {
        var current = loadRelayrPendingSession(journal.scope);
        if (!current || current.bundleUuid !== replaced.bundleUuid || (current.paymentHash || null) !== (replaced.paymentHash || null)
            || (current.paymentState || null) !== (replaced.paymentState || null)) {
          await releaseForwardedReservations(reserved, lock).catch(function () {});
          var moved = new Error('This saved bundle changed in another window. Check its status first. Nothing was published.');
          moved.code = 'RELAYR_PUBLICATION_PENDING'; moved.retryable = true;
          throw moved;
        }
        clearRelayrPendingSession(journal.scope, replaced);
        savePublication();
      });
    } else savePublication();
    if (!publication || publication.persisted === false) {
      if (publication) clearRelayrPendingSession(journal.scope, publication);
      if (replacing) saveRelayrPendingSession(journal.scope, replaced);
      await releaseForwardedReservations(reserved, lock).catch(function () {});
      throw new Error('The request could not be saved before publication. Enable browser storage before requesting a Relayr quote. Nothing was published or paid.');
    }
    // The caller's own record of what it just published, written once this bundle's marker holds the action.
    if (journal.onPublication) { try { journal.onPublication(); } catch (_) {} }
  }
  var res;
  // Relayr's server fails some quotes (500, 502) of a bundle it quotes on the next ask: an unpaid quote binds
  // nothing, so the same request is asked again, all within the one deadline.
  var quoteDeadline = Date.now() + RELAYR_QUOTE_TIMEOUT_MS;
  for (var ask = 1; ; ask++) {
    try {
      res = await relayrFetch(RELAYR_API + '/v1/bundle/prepaid', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transactions: ordered, virtual_nonce_mode: 'ChainIndependent' }),
      }, ask === 1 ? RELAYR_QUOTE_TIMEOUT_MS : Math.max(1, quoteDeadline - Date.now()));
    } catch (error) {
      if (publication && replaced && journal.replaces) {
        // No quote came back, so nothing can be paid for these requests. The replaced bundle returns; a later
        // attempt signs at the same nonce again.
        clearRelayrPendingSession(journal.scope, publication);
        saveRelayrPendingSession(journal.scope, replaced);
        var lost = new Error('Relayr did not confirm a quote. Nothing was paid; the earlier bundle is back, so this can be tried again.');
        lost.code = 'RELAYR_QUOTE_TIMEOUT'; lost.retryable = true; lost.cause = error;
        throw lost;
      }
      if (publication) {
        var unknown = new Error('Relayr may have received the signed requests, but no quote was confirmed. The saved request blocks new signatures and payments for this action. Keep it and verify the destination activity before retrying.');
        unknown.code = 'RELAYR_PUBLICATION_PENDING'; unknown.retryable = true; unknown.cause = error; unknown.relayrSession = publication;
        throw unknown;
      }
      if (error && error.code === 'RELAYR_HTTP_TIMEOUT') {
        var timeout = new Error('Relayr did not return a quote in time. Nothing was paid; it is safe to try again.');
        timeout.code = 'RELAYR_QUOTE_TIMEOUT'; timeout.retryable = true;
        throw timeout;
      }
      throw error;
    }
    var wait = 500 * ask;
    if (res.ok || res.status < 500 || ask >= RELAYR_QUOTE_ATTEMPTS || Date.now() + wait >= quoteDeadline) break;
    await new Promise(function (resolve) { setTimeout(resolve, wait); });
    // A suspended tab can wake past the deadline: the failure stands.
    if (Date.now() >= quoteDeadline) break;
  }
  if (!res.ok) {
    var detail = ''; try { detail = await res.text(); } catch (_) {}
    // Relayr answered and refused: the replaced paid receipt comes back, so the same chains can be tried again.
    if (publication && replaced && journal.replaces) {
      clearRelayrPendingSession(journal.scope, publication);
      saveRelayrPendingSession(journal.scope, replaced);
    }
    throw new Error('Relayr HTTP ' + res.status + (detail ? ': ' + detail.slice(0, 240) : ''));
  }
  var body = await res.json();
  if (!body || !RELAYR_UUID_RE.test(String(body.bundle_uuid || ''))) throw new Error('Relayr returned no valid bundle ID. Nothing was paid.');
  // Relayr deployments have exposed this field as both tx_uuids (current OpenAPI) and txn_uuids (legacy SDK).
  // Accept either exact array, but reject conflicting dual fields rather than guessing which quote mapping won.
  var txUuids = Array.isArray(body.tx_uuids) ? body.tx_uuids : body.txn_uuids;
  if (Array.isArray(body.tx_uuids) && Array.isArray(body.txn_uuids)
      && JSON.stringify(body.tx_uuids) !== JSON.stringify(body.txn_uuids)) txUuids = null;
  if (!Array.isArray(txUuids) || txUuids.length !== ordered.length
      || txUuids.some(function (uuid) { return !RELAYR_UUID_RE.test(String(uuid || '')); })
      || new Set(txUuids.map(function (uuid) { return String(uuid).toLowerCase(); })).size !== ordered.length) {
    throw new Error('Relayr did not bind every quoted transaction to a unique ID. Nothing was paid.');
  }
  // Freeze the exact request-to-transaction mapping returned with this quote. Only these small hashes/UUIDs are
  // persisted; calldata stays in memory. Status polling later requires the API's bundle UUID, tx UUID, and echoed
  // request to match this mapping before it may accept a success or clear a paid receipt.
  body.expected_transactions = ordered.map(function (request, index) {
    return {
      txUuid: String(txUuids[index]).toLowerCase(),
      requestHash: relayrRequestFingerprint(request),
      chain: Number(request.chain),
    };
  });
  RELAYR_QUOTED_REQUESTS.set(body.bundle_uuid, {
    transactions: Object.freeze(ordered.map(function (request) { return Object.freeze(Object.assign({}, request)); })),
    forwarded: Object.freeze(forwarded.map(function (proof) { return Object.freeze(Object.assign({}, proof)); })),
    quote: body,
  });
  if (publication) {
    // Authenticate every amount/target before retaining the quote that the user can reopen after Cancel.
    body.payment_info = relayrPaymentOptions(body);
    // Adopts the quote over this publication's own marker only: the same synthetic ID and the same requests.
    var adopt = function () {
      var current = loadRelayrPendingSession(journal.scope, publication);
      if (!current || current.bundleUuid !== publication.bundleUuid || current.paymentState !== 'publication'
        || JSON.stringify(current.publicationRequestHashes) !== JSON.stringify(publication.publicationRequestHashes)) return null;
      clearRelayrPendingSession(journal.scope, publication);
      var saved = saveRelayrPendingSession(journal.scope, Object.assign({}, publication, {
        bundleUuid: body.bundle_uuid, paymentState: 'quoted', expectedTransactions: body.expected_transactions,
      }));
      RELAYR_KNOWN_QUOTES.set(relayrPendingStorageKey(journal.scope, saved), body);
      return saved;
    };
    var quoted;
    try {
      quoted = await (keep || function (write) { return Promise.resolve().then(write); })(async function () { await lock.assertHeld(); return adopt(); }, adopt);
    } catch (error) {
      if (!isLockLost(error)) throw error;
      var resumable = new Error('This window was suspended while Relayr answered. The quote is saved here if this request is still the saved one; resume it to fund. Nothing was paid.');
      resumable.code = 'RELAYR_PUBLICATION_PENDING'; resumable.retryable = true; resumable.cause = error;
      throw resumable;
    }
    if (!quoted || quoted.persisted === false) throw new Error('The Relayr quote could not be saved. Keep this window open and check the saved request before paying.');
  }
  return body;
}

// Simulate the exact requests that this client published, including each signed forwarder nonce, deadline,
// value, and gas limit. Only the caller's native balance is overridden, because Relayr supplies call value.
// No target code, target storage, or authorization state is replaced.
function assertRelayrShopPolicy(bundleUuid) {
  var bound = RELAYR_QUOTED_REQUESTS.get(bundleUuid);
  if (bound) bound.transactions.forEach(function (request) { assertShopCallPolicy(request.data, request.target); });
}

export async function verifyRelayrQuotedRequests(bundleUuid, account) {
  assertRelayrShopPolicy(bundleUuid);
  var bound = RELAYR_QUOTED_REQUESTS.get(bundleUuid);
  if (!bound) return; // Standalone payment-boundary callers have no locally published destination bundle.
  if (bound.forwarded && bound.forwarded.length) {
    var reservations = readNonceReservations();
    bound.forwarded.forEach(function (proof) {
      var saved = reservations.find(function (row) { return nonceReservationKey(row) === nonceReservationKey(proof); });
      if (!saved || saved.scope !== proof.scope || saved.requestHash !== proof.requestHash || proof.signer !== String(account).toLowerCase()) {
        throw new Error('The original forwarded nonce reservation no longer matches this quote. Do not fund a competing request; resume its original saved action.');
      }
    });
  }
  await Promise.all(bound.transactions.map(async function (request, index) {
    var value = BigInt(request.value || '0');
    var params = [{ from: account, to: request.target, data: request.data,
      value: '0x' + value.toString(16), gas: '0x1c9c380' }, 'latest'];
    if (value > 0n) params.push({ [account]: { balance: '0x' + value.toString(16) } });
    var result;
    try { result = await createPublicClientForChain(request.chain).request({ method: 'eth_call', params: params }); }
    catch (cause) {
      throw new Error('The exact quoted transaction no longer simulates on ' + chainNameFor(request.chain) + '. No payment was sent; keep this quote and review its signed nonce, deadline, and destination state. ' + ((cause && cause.shortMessage) || (cause && cause.message) || ''));
    }
    var forwarder = getAddress('ERC2771Forwarder', request.chain);
    var proof = bound.quote.expected_transactions[index] && bound.quote.expected_transactions[index].result;
    if (typeof result !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(result) || result.length > 8194
        || (forwarder && String(request.target).toLowerCase() === forwarder.toLowerCase() && result !== '0x')
        || (proof && proof.kind === 'safe-exec' && result !== '0x' + '0'.repeat(63) + '1')) {
      throw new Error('The exact quoted transaction returned an unexpected simulation result on ' + chainNameFor(request.chain) + '. No payment was sent.');
    }
    // A batch runs through a failing call without reverting: only its simulated logs prove each call.
    if (forwarder && String(request.target).toLowerCase() === forwarder.toLowerCase() && String(request.data).startsWith('0xccf96b4a')) {
      var block = { calls: [{ from: account, to: request.target, data: request.data, value: params[0].value }] };
      if (params[2]) block.stateOverrides = params[2];
      var ran;
      try {
        var simulated = await createPublicClientForChain(request.chain).request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [block] }, 'latest'] });
        ran = simulated[0].calls[0].logs.filter(function (log) {
          return String(log.address).toLowerCase() === forwarder.toLowerCase()
            && log.topics[0] === '0x842fb24a83793558587a3dab2be7674da4a51d09c5542d6dd354e5d0ea70813c';
        });
      } catch (_) {
        throw new Error('These calls cannot be checked together on ' + chainNameFor(request.chain) + ' right now. No payment was sent. Try again in a moment.');
      }
      if (BigInt(ran.length) !== BigInt('0x' + String(request.data).slice(138, 202)) || !ran.every(function (log) { return /1$/.test(log.data); })) {
        throw new Error('One of the relayed calls would fail on ' + chainNameFor(request.chain) + '. No payment was sent. Review the action again.');
      }
    }
  }));
}

function normalizedRelayrQuantity(value, fallback) {
  if (value == null && fallback !== undefined) value = fallback;
  try {
    var numeric = BigInt(value);
    if (numeric < 0n) throw new Error('negative');
    return numeric.toString();
  } catch (_) { throw new Error('Relayr returned a malformed transaction quantity.'); }
}

// Canonical hash of the complete CallRequest schema Relayr accepts/echoes. This is intentionally independent of
// object key order and numeric string formatting, while binding every client-controlled submitted field. Relayr
// estimates and echoes `gas_limit` even when the client omitted it, so that server-added field is deliberately
// excluded; chain, target, calldata, value and our assigned virtual nonce remain exact.
export function relayrRequestFingerprint(request) {
  var chain = Number(request && request.chain);
  var target = String(request && request.target || '').toLowerCase();
  var data = request && request.data == null ? '0x' : String(request.data).toLowerCase();
  var virtualNonce = Number(request && request.virtual_nonce);
  if (!Number.isSafeInteger(chain) || chain < 1 || !isAddress(target, { strict: false })
      || !/^0x(?:[0-9a-f]{2})*$/i.test(data) || data.length > 2_000_002
      || !Number.isSafeInteger(virtualNonce) || virtualNonce < 0) {
    throw new Error('Relayr returned a malformed transaction request.');
  }
  var normalized = {
    chain: chain, target: target, data: data,
    value: normalizedRelayrQuantity(request && request.value, 0),
    virtualNonce: virtualNonce,
  };
  return keccak256(stringToHex(JSON.stringify(normalized)));
}

// Send the single prepaid payment that funds execution on every chain. The HTTP quote is authenticated against
// the exact bundle UUID and immutable payment runtime, then shown as a second exact transaction review before
// the wallet opens. Returns the payment tx hash.
export async function relayrPay(payment, expectedAccount, onSubmitted, expectedBundleUuid, reverify, onSending, onUnsent, assertWriteState, locks) {
  if (getViewAs()) throw new Error(VIEW_AS_TX_ERROR);
  var details = relayrBoundPaymentDetails(payment, expectedBundleUuid);
  var chainId = details.chainId;
  var wallet = getWalletClient();
  var reviewedSafe = isSafeConnected();
  if (!wallet) throw new Error('Connect a wallet to continue');
  var account = getAccount();
  if (!account) throw new Error('Connect a wallet to continue');
  if (expectedAccount && account.toLowerCase() !== expectedAccount.toLowerCase()) throw new Error('Connected account changed. Review the Relayr payment again.');
  var pub = createPublicClientForChain(chainId);
  await requireRelayrPaymentRuntime(pub);
  if (reverify) await reverify();

  var approved = await confirmTransactionModal({
    summary: {
      action: 'Fund this exact Relayr bundle',
      rows: [
        ['Bundle ID', details.bundleUuid],
        ['Payment selector', RELAYR_PAYMENT_SELECTOR],
        ['Payment deadline', new Date(Number(details.deadline) * 1000).toISOString()],
        ['Native value', details.amount.toString() + ' wei'],
      ],
    },
    chain: chainNameFor(chainId), chainId: chainId,
    contract: 'Relayr prepaid payment', address: details.target,
    function: 'pay for bundle',
    args: { bundleUuid: details.bundleUuid, paymentDeadline: details.deadline.toString(), selector: RELAYR_PAYMENT_SELECTOR },
    calldata: details.calldata, value: details.amount,
  }, {
    title: 'Review Relayr payment', confirmText: 'Agree & pay Relayr', steps: ['Pay the network fee once'], stepsIntro: RELAYR_PAYMENT_INTRO,
    description: 'This separate native payment funds the already-reviewed Relayr bundle. Verify the exact destination, value, bundle ID, deadline, selector, and raw calldata before opening your wallet.',
  });
  if (!approved) throw new Error('Cancelled');
  // A review can remain open past the quote deadline or an authority change. Re-decode the same immutable
  // quote and repeat caller-specific freshness checks after it closes, before any simulation or wallet call.
  details = relayrBoundPaymentDetails(payment, expectedBundleUuid);
  if (reverify) await reverify();
  await verifyRelayrQuotedRequests(expectedBundleUuid, account);
  if (!getAccount() || getAccount().toLowerCase() !== account.toLowerCase()) throw new Error('Connected account changed. Review the Relayr payment again.');
  var active = await wallet.getChainId().catch(function () { return null; });
  if (active !== chainId) { await switchChain(chainId); wallet = getWalletClient(); }
  if (!wallet || !getAccount() || getAccount().toLowerCase() !== account.toLowerCase()) throw new Error('Connected account changed. Review the Relayr payment again.');
  await requireRelayrPaymentRuntime(pub);
  try { await simulateRelayrPayment(pub, account, details); }
  catch (error) {
    // A node need not say why a payment it cannot fund failed: the balance does.
    var short = await shortfallLine(chainId, account, details.amount, 'The payment is', createPublicClientForChain);
    if (short) throw Object.assign(new Error(short), { cause: error });
    throw error;
  }
  details = relayrBoundPaymentDetails(payment, expectedBundleUuid);
  if (reverify) await reverify();
  if (!getAccount() || getAccount().toLowerCase() !== account.toLowerCase()) throw new Error('Connected account changed. Review the Relayr payment again.');
  // `onSending`, `onUnsent` and `onSubmitted` write the caller's journal synchronously, each right after this
  // lock's fence. The wallet's outcome (unsent, or its hash) goes through the payment lock's keep: under a lapsed
  // lock it is written under a fresh one. `onUnsent` restores only the same bundle and attempt; `onSubmitted`
  // saves the caller's whole session, so it replays only while no other window took the payment lock since.
  async function sendPayment(lock, keep) {
    // Another tab can have opened its own quote while this tab was reviewing. Serialize the final journal
    // check and wallet submission; the journal rejects a competing bundle.
    details = relayrBoundPaymentDetails(payment, expectedBundleUuid);
    if (!getAccount() || getAccount().toLowerCase() !== account.toLowerCase()) throw new Error('Connected account changed. Review the Relayr payment again.');
    if (reverify) await reverify();
    await verifyRelayrQuotedRequests(expectedBundleUuid, account);
    details = relayrBoundPaymentDetails(payment, expectedBundleUuid);
    if (!getAccount() || getAccount().toLowerCase() !== account.toLowerCase()) throw new Error('Connected account changed. Review the Relayr payment again.');
    // The payment lock and the caller's run locks (`locks`) fence the journal and the wallet prompt.
    var held = [lock].concat(locks || []);
    await assertLocksHeld(held);
    if (onSending) await onSending();
    var sent;
    try {
      sent = await invokeWallet(chainId, account, reviewedSafe, function (current) { return current.sendTransaction({
        account: account,
        chain: CHAINS[chainId],
        to: details.target,
        value: details.amount,
        data: details.calldata,
        gas: RELAYR_PAYMENT_GAS,
      }); }, function () {
        details = relayrBoundPaymentDetails(payment, expectedBundleUuid);
        assertRelayrShopPolicy(expectedBundleUuid);
        if (assertWriteState) assertWriteState();
      }, held);
    } catch (cause) {
      if (cause.walletNotInvoked || isExplicitWalletRejection(cause)) {
        // Release only this definitely unsent attempt, before another window can acquire the lock.
        if (onUnsent) await keep(async function () { await lock.assertHeld(); await onUnsent(); }, onUnsent).catch(function (error) { if (!isLockLost(error)) throw error; });
        throw cause;
      }
      // Wallet/RPC transport errors can occur after broadcast but before returning a transaction hash.
      // Keep the pre-send bundle journal so a subsequent attempt can only inspect this original bundle.
      var uncertain = new Error('The Relayr payment request reached your wallet, but its submission could not be confirmed. Do not pay again; check the saved bundle and wallet activity.');
      uncertain.name = 'RelayrPaymentUncertainError';
      uncertain.code = 'RELAYR_PAYMENT_UNCERTAIN';
      uncertain.bundleUuid = details.bundleUuid;
      uncertain.chainId = chainId;
      uncertain.cause = cause;
      throw uncertain;
    }
    // The hash is journaled before another window can take the payment lock; under a lost one, it is saved
    // under a fresh lock instead (only if no other window took it since), and the payment is reported as submitted.
    var submitted = function () { if (onSubmitted) { try { onSubmitted(sent); } catch (_) {} } };
    try { await keep(async function () { await lock.assertHeld(); submitted(); }, submitted, true); }
    catch (error) {
      if (!isLockLost(error)) throw error;
      throw paymentSubmittedError(sent, chainId, 'Relayr payment ' + sent + ' was submitted. Do not pay again; resume the saved bundle to track it.', error);
    }
    return sent;
  }
  var hash = await requestKeeping('jb-relayr-payment:' + account.toLowerCase(), {}, sendPayment);
  var receipt;
  try {
    receipt = await waitForTrackedTransactionReceipt(pub, hash, wallet, chainId);
  } catch (cause) {
    throw paymentSubmittedError(hash, chainId, 'Relayr payment ' + hash + ' was submitted, but confirmation tracking is temporarily unavailable. Do not pay again; resume the saved bundle instead.', cause);
  }
  if (!receipt || (receipt.status !== 'success' && receipt.status !== 'reverted')) {
    throw paymentSubmittedError(hash, chainId, 'Relayr payment was submitted, but its receipt is not available yet. Resume this payment to check it.');
  }
  if (receipt.status === 'reverted') throw new Error('Relayr payment reverted onchain.');
  return hash;
}

function paymentSubmittedError(hash, chainId, message, cause) {
  var submitted = new Error(message);
  submitted.name = 'RelayrPaymentSubmittedError';
  submitted.code = 'RELAYR_PAYMENT_SUBMITTED';
  submitted.hash = hash;
  submitted.chainId = chainId;
  submitted.cause = cause;
  return submitted;
}

// Relayr has returned both Success and Completed for terminal successful records. Keep that protocol
// detail in one place so progress counters cannot sit at 0/N after the destination already confirmed.
export function relayrStateIsSuccess(state) {
  state = String(state || '').toLowerCase();
  return state === 'success' || state === 'completed';
}

export function relayrStateIsFailed(state) {
  state = String(state || '').toLowerCase();
  return state === 'failed' || state === 'reverted' || state === 'cancelled';
}

export function relayrProgress(records, expectedCount) {
  records = Array.isArray(records) ? records : [];
  var confirmed = records.filter(function (t) { return relayrStateIsSuccess(t && t.status && t.status.state); }).length;
  var failed = records.filter(function (t) { return relayrStateIsFailed(t && t.status && t.status.state); }).length;
  var expected = Number(expectedCount);
  var total = Number.isSafeInteger(expected) && expected > 0 ? Math.max(expected, records.length) : records.length;
  return {
    confirmed: confirmed, failed: failed, pending: Math.max(0, total - confirmed - failed), total: total,
    // Display summary only: API failure reports do not authorize discarding a paid receipt.
    allFailed: total > 0 && confirmed === 0 && failed >= total,
  };
}

function relayrExecutionError(message, code, uuid, records, retryable) {
  var error = new Error(message);
  error.name = 'RelayrExecutionError';
  error.code = code;
  error.bundleUuid = uuid;
  error.records = Array.isArray(records) ? records : [];
  error.retryable = !!retryable;
  return error;
}

export function relayrErrorIsUncertain(error) {
  return !!(error && (error.code === 'RELAYR_TIMEOUT' || error.code === 'RELAYR_PAYMENT_SUBMITTED'
    || error.code === 'RELAYR_PAYMENT_UNCERTAIN'
    || error.code === 'RELAYR_PUBLICATION_PENDING'
    || error.code === 'RELAYR_QUOTE_RECOVERY_PENDING'
    || error.code === 'RELAYR_STATUS_MISMATCH' || error.code === 'RELAYR_STATUS_UNBOUND'
    || error.code === 'RELAYR_POSTCONDITION_PENDING'));
}

// Persist only the small, non-sensitive receipt needed to resume status checks. In particular, never put
// signed forward requests or calldata in localStorage. `scope` is supplied by the feature (for example a
// project-specific "add shop items" key).
//
// Receipts are device-local AND wallet-local: the storage key carries the connected account, so a second
// wallet on the same browser never sees (or resumes) the first wallet's bundles. With no wallet connected
// there is nothing to key by, so storage falls back to the unkeyed (legacy) key; the first wallet that
// reads such an entry adopts it into its own namespace (best-effort migration).
function relayrAccountPart(session) {
  try {
    var account = session && Object.prototype.hasOwnProperty.call(session, 'account') ? session.account : getAccount && getAccount();
    return account ? String(account).toLowerCase() + ':' : '';
  } catch (_) { return ''; }
}
// Feature scopes never start with a bare address ('create-project', 'action:…', 'bundle:…', 'shop-…'),
// so an account prefix is unambiguous in stored keys.
var RELAYR_ACCOUNT_KEYED = /^0x[0-9a-f]{40}:/;
function relayrPendingStorageKey(scope, session) { return RELAYR_PENDING_PREFIX + relayrAccountPart(session) + String(scope || ''); }
function relayrLegacyStorageKey(scope) { return RELAYR_PENDING_PREFIX + String(scope || ''); }

// Status polling persists after every tick; skip the synchronous localStorage write when nothing changed.
var RELAYR_LAST_SAVED = {};
// Keep failed writes available for the lifetime of this page. Successfully persisted sessions are deliberately
// absent from this cache, so removing a receipt in another tab cannot resurrect it from an old in-memory copy.
var RELAYR_UNSAVED_SESSIONS = {};

function relayrStoredSession(raw) {
  try { var parsed = JSON.parse(raw); return parsed && parsed.bundleUuid ? parsed : null; } catch (_) { return null; }
}

function relayrPaymentStage(session) {
  if (session && session.paymentHash) return 2;
  if (session && session.paymentState === 'publication') return -1;
  if (session && session.paymentState === 'quoted') return 0;
  // Hashless sending, expired, and legacy receipts all block a new payment until their outcome is verified.
  return 1;
}

// A failed write can leave a newer local progress snapshot, but another tab may subsequently submit payment.
// Reconcile readable disk every time; an advanced durable payment must win over stale quoted memory.
function relayrStoredValue(key) {
  var memory = RELAYR_UNSAVED_SESSIONS[key], disk;
  try { disk = localStorage.getItem(key); } catch (_) {}
  if (!memory) return { raw: disk, persisted: !!disk, disk: disk };
  var memorySession = relayrStoredSession(memory), diskSession = relayrStoredSession(disk);
  if (diskSession && (!memorySession || diskSession.bundleUuid !== memorySession.bundleUuid
      || relayrPaymentStage(diskSession) > relayrPaymentStage(memorySession))) {
    delete RELAYR_UNSAVED_SESSIONS[key];
    return { raw: disk, persisted: true, disk: disk };
  }
  return { raw: memory, persisted: false, disk: disk };
}

function relayrRecordSnapshot(record) {
  if (!record) return null;
  var snapshot = {
    tx_uuid: record && record.tx_uuid ? String(record.tx_uuid) : null,
    status: {
      state: String(record && record.status && record.status.state || ''),
      data: { hash: relayrDestinationHash(record) || null },
    },
  };
  if (relayrDestinationVerified(record)) verifiedDestinations.add(snapshot);
  return snapshot;
}

function sanitizedRelayrSafeExecution(value) {
  if (!value || value.kind !== 'safe-exec') return null;
  var safe = String(value.safe || '').toLowerCase();
  var safeTxHash = String(value.safeTxHash || '').toLowerCase();
  var nonce;
  try { nonce = BigInt(value.nonce); } catch (_) { return null; }
  if (!isAddress(safe, { strict: false }) || !/^0x[0-9a-f]{64}$/.test(safeTxHash)
      || nonce < 0n || nonce > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { kind: 'safe-exec', safe: safe, nonce: nonce.toString(), safeTxHash: safeTxHash };
}

// Attach one reviewed Safe proof to each immutable Relayr request binding. This happens after Relayr returns its
// tx UUIDs, so proof metadata is never sent to or trusted from the quote API. The exact outer calldata is already
// covered by requestHash; the proof supplies only execTransaction's omitted nonce and expected SafeTx hash.
export function bindRelayrSafeExecutions(expectedTransactions, proofs) {
  var expected = Array.isArray(expectedTransactions) ? expectedTransactions : [];
  var values = Array.isArray(proofs) ? proofs : [];
  if (!expected.length || values.length !== expected.length) throw new Error('Could not bind every Relayr Safe execution to its reviewed transaction.');
  return expected.map(function (binding, index) {
    var result = sanitizedRelayrSafeExecution(Object.assign({ kind: 'safe-exec' }, values[index] || {}));
    if (!result || Number(binding.chain) !== Number(values[index] && values[index].chain)) {
      throw new Error('A Relayr Safe execution proof does not match its destination chain.');
    }
    return Object.assign({}, binding, { result: result });
  });
}

// Called only for a definitely unsent payment, inside relayrPay's payment lock. Keep the quote and
// publication fingerprints, and never roll back a newer bundle or a payment with a returned hash.
// Only the same bundle and the same attempt (`paymentAttempt`, stamped when it was saved as sending).
export function restoreUnsentRelayrPayment(scope, session) {
  var current = loadRelayrPendingSession(scope, session);
  if (!current || current.bundleUuid !== session.bundleUuid || current.paymentHash || current.paymentState !== 'sending'
    || (current.paymentAttempt || null) !== (session.paymentAttempt || null)) return current;
  return saveRelayrPendingSession(scope, Object.assign({}, current, { paymentState: 'quoted' }), true);
}

export function saveRelayrPendingSession(scope, session, paymentNotSent) {
  if (!scope || !session || !session.bundleUuid) return null;
  // Pin the original object too: some submission callbacks retain it while the UI uses the returned snapshot.
  // Later polling must never move this receipt to a newly connected wallet's namespace.
  session.account = relayrAccountPart(session).slice(0, -1) || null;
  var snapshot = {
    account: session.account,
    bundleUuid: String(session.bundleUuid),
    paymentHash: session.paymentHash ? String(session.paymentHash) : null,
    paymentChainId: Number(session.paymentChainId) || null,
    expectedCount: Math.max(0, Number(session.expectedCount) || 0),
    chains: (session.chains || []).map(function (chain) {
      return { id: Number(chain.id || chain.cid), name: String(chain.name || ''),
        calls: Array.isArray(chain.calls) ? chain.calls.map(String) : undefined };
    }).filter(function (chain) { return Number.isSafeInteger(chain.id) && chain.id > 0; }),
    expectedTransactions: (session.expectedTransactions || []).map(function (expected) {
      var result = sanitizedRelayrSafeExecution(expected && expected.result);
      return {
        txUuid: String(expected && expected.txUuid || '').toLowerCase(),
        requestHash: String(expected && expected.requestHash || '').toLowerCase(),
        chain: Number(expected && expected.chain),
        result: result,
      };
    }).filter(function (expected) {
      return RELAYR_UUID_RE.test(expected.txUuid) && /^0x[0-9a-f]{64}$/.test(expected.requestHash)
        && Number.isSafeInteger(expected.chain) && expected.chain > 0;
    }),
    records: (session.records || []).map(relayrRecordSnapshot),
    itemCount: Math.max(0, Number(session.itemCount) || 0),
    paymentState: ['expired', 'sending', 'publication', 'quoted'].indexOf(session.paymentState) !== -1 ? session.paymentState : null,
    paymentAttempt: typeof session.paymentAttempt === 'string' ? session.paymentAttempt.slice(0, 64) : null,
    publicationRequestHashes: (session.publicationRequestHashes || []).filter(function (hash) {
      return typeof hash === 'string' && /^0x[0-9a-f]{64}$/i.test(hash);
    }).map(function (hash) { return hash.toLowerCase(); }),
    persisted: true,
  };
  if (session.scheduleValidUntil != null && Number.isSafeInteger(Number(session.scheduleValidUntil))) snapshot.scheduleValidUntil = Number(session.scheduleValidUntil);
  if (session.rulesetCountByChain && typeof session.rulesetCountByChain === 'object') {
    snapshot.rulesetCountByChain = Object.fromEntries(Object.entries(session.rulesetCountByChain).filter(function (entry) {
      return /^\d+$/.test(entry[0]) && Number.isSafeInteger(Number(entry[1])) && Number(entry[1]) > 0 && Number(entry[1]) <= 1000;
    }).map(function (entry) { return [entry[0], Number(entry[1])]; }));
  }

  if (session.rulesetParentByChain && typeof session.rulesetParentByChain === 'object') {
    snapshot.rulesetParentByChain = Object.fromEntries(Object.entries(session.rulesetParentByChain).filter(function (entry) {
      return /^\d+$/.test(entry[0]) && /^\d+$/.test(String(entry[1])) && BigInt(entry[1]) < (1n << 48n);
    }).map(function (entry) { return [entry[0], String(entry[1])]; }));
  }
  var key = relayrPendingStorageKey(scope, session);
  var serialized = JSON.stringify(snapshot);
  var stored = relayrStoredValue(key);
  var previous = stored.raw;
  if (previous) {
    var previousSession = relayrStoredSession(previous);
    if (previousSession && previousSession.bundleUuid && previousSession.bundleUuid !== snapshot.bundleUuid) {
      var conflict = new Error('A different Relayr bundle is already saved for this action. Check that original bundle before submitting another payment.');
      conflict.code = 'RELAYR_PENDING_CONFLICT';
      conflict.bundleUuid = previousSession.bundleUuid;
      throw conflict;
    }
    if (previousSession && relayrPaymentStage(previousSession) > relayrPaymentStage(snapshot)) {
      var durable = relayrStoredSession(stored.disk);
      // A definite wallet rejection permits rollback under the payment lock. A failed pre-send write
      // also permits rollback when the durable quote proves the wallet never opened.
      var unsentRollback = snapshot.paymentState === 'quoted' && previousSession.paymentState === 'sending'
        && !previousSession.paymentHash && (paymentNotSent === true
          || (previousSession.persisted === false && durable && durable.bundleUuid === snapshot.bundleUuid
            && durable.paymentState === 'quoted' && !durable.paymentHash));
      if (!unsentRollback) {
        previousSession.account = snapshot.account;
        previousSession.persisted = stored.persisted;
        return previousSession;
      }
    }
  }
  try {
    if (RELAYR_LAST_SAVED[key] !== serialized || localStorage.getItem(key) !== serialized) {
      localStorage.setItem(key, serialized);
    }
    RELAYR_LAST_SAVED[key] = serialized;
    delete RELAYR_UNSAVED_SESSIONS[key];
  } catch (_) {
    snapshot.persisted = false;
    RELAYR_UNSAVED_SESSIONS[key] = JSON.stringify(snapshot);
  }
  return snapshot;
}

// Whether any Relayr record exists for `scope` under `account` or the legacy unkeyed slot. It never adopts, repairs or
// deletes a record, and an unreadable one counts as present.
export function relayrPendingRecordExists(scope, account) {
  var keys = [relayrPendingStorageKey(scope, { account: account }), relayrLegacyStorageKey(scope)];
  return keys.some(function (key) {
    if (RELAYR_UNSAVED_SESSIONS[key]) return true;
    try { return localStorage.getItem(key) != null; } catch (_) { return true; }
  });
}

export function loadRelayrPendingSession(scope, ownerSession) {
  if (!scope) return null;
  var key = relayrPendingStorageKey(scope, ownerSession);
  var accountPart = relayrAccountPart(ownerSession);
  var stored = relayrStoredValue(key);
  var raw = stored.raw;
  // Adopt a pre-account-keyed receipt into the connected wallet's namespace on first read.
  if (!raw && accountPart) {
    var legacyKey = relayrLegacyStorageKey(scope);
    var legacy = RELAYR_UNSAVED_SESSIONS[legacyKey];
    if (!legacy) { try { legacy = localStorage.getItem(legacyKey); } catch (_) {} }
    if (legacy) {
      raw = legacy;
      try {
        localStorage.setItem(key, legacy);
        localStorage.removeItem(legacyKey);
        delete RELAYR_UNSAVED_SESSIONS[legacyKey];
        stored.persisted = true;
      } catch (_) {
        RELAYR_UNSAVED_SESSIONS[key] = legacy;
      }
    }
  }
  if (!raw) return null;
  try {
    var session = JSON.parse(raw);
    if (!session || typeof session.bundleUuid !== 'string' || !session.bundleUuid) throw new Error('Invalid Relayr session');
    session.account = accountPart.slice(0, -1) || null;
    session.persisted = !!stored.persisted && !RELAYR_UNSAVED_SESSIONS[key];
    session.records = Array.isArray(session.records) ? session.records : [];
    session.chains = Array.isArray(session.chains) ? session.chains : [];
    session.expectedTransactions = Array.isArray(session.expectedTransactions) ? session.expectedTransactions : [];
    session.expectedCount = Math.max(0, Number(session.expectedCount) || session.chains.length || 0);
    return session;
  } catch (_) {
    delete RELAYR_UNSAVED_SESSIONS[key];
    try { localStorage.removeItem(key); } catch (_) {}
    return null;
  }
}

// Every scope with a persisted pending session for the CONNECTED wallet (the part of the storage key
// after the shared prefix and account). Lets the account view surface all in-flight Relayr work without
// knowing each feature's scope scheme. Other wallets' receipts are never listed; legacy unkeyed entries
// surface only once a wallet is connected (and are adopted by it on first load). With no wallet there is
// no identity to scope by, so nothing is listed.
export function listRelayrPendingScopes() {
  var scopes = [];
  var accountPart = relayrAccountPart();
  if (!accountPart) return scopes;
  var seen = {};
  var keys = Object.keys(RELAYR_UNSAVED_SESSIONS);
  try {
    for (var i = 0; i < localStorage.length; i++) {
      keys.push(localStorage.key(i));
    }
  } catch (_) {}
  keys.forEach(function (key) {
    if (!key || key.indexOf(RELAYR_PENDING_PREFIX) !== 0) return;
    var rest = key.slice(RELAYR_PENDING_PREFIX.length);
    var scope = null;
    if (RELAYR_ACCOUNT_KEYED.test(rest)) {
      if (rest.indexOf(accountPart) === 0) scope = rest.slice(accountPart.length);
    } else {
      scope = rest; // legacy unkeyed — adopted on first load
    }
    if (scope && !seen[scope]) { seen[scope] = true; scopes.push(scope); }
  });
  return scopes;
}

// This predicate only exposes recovery UI. Retirement itself requires canonical chain proof.
export function relayrScheduleCanBeRetired(session) {
  return !!session && session.paymentState === 'quoted' && !session.paymentHash
    && Number.isSafeInteger(session.scheduleValidUntil) && session.scheduleValidUntil <= Math.floor(Date.now() / 1000);
}

// When a saved unpaid quote's signed requests stop being able to run, in milliseconds by the device clock: the
// latest deadline among their nonce reservations. Null once a payment started, or when a request can't be read.
export function relayrUnpaidUntil(scope, session) {
  if (!session || session.paymentState !== 'quoted' || session.paymentHash) return null;
  var proofs;
  try { proofs = unpaidRequestProofs(scope, session); } catch (_) { return null; }
  return proofs ? Math.max.apply(Math, proofs.map(function (proof) { return Number(proof.deadline); })) * 1000 : null;
}

// The nonce reservation of every request a quote published, or null when one is missing.
function unpaidRequestProofs(scope, session) {
  var hashes = new Set(session.publicationRequestHashes || []);
  var mine = function (proof) { return proof.scope === scope && proof.signer === String(session.account).toLowerCase() && hashes.has(proof.requestHash); };
  var proofs = readNonceReservations().filter(mine);
  var held = new Set(proofs.map(function (proof) { return proof.requestHash; }));
  readExpiredUnused().filter(function (row) { return row && row.proof && mine(row) && !held.has(row.requestHash); })
    .forEach(function (row) { held.add(row.requestHash); proofs.push(row); });
  return session.expectedCount && proofs.length === session.expectedCount && hashes.size === session.expectedCount ? proofs : null;
}

// Archives an unpaid quote once every request it published is expired and unused onchain: a schedule that
// lapsed, or signatures whose own deadline passed.
// startOver: the user drops a quote they never paid for while its requests can still run. Their nonce
// reservations go with it. A replacement signs at the forwarder's current nonce, which for an unused request is
// its own, and the forwarder runs one request per nonce, so the two never both run.
export async function retireExpiredUnpaidRelayrSession(scope, session, startOver) {
  // The publication lock first, as relayrPostBundle takes them.
  return browserLocks().request('jb-relayr-forwarder-publication-v1', function (publication) {
  return browserLocks().request('jb-relayr-payment:' + String(session.account).toLowerCase(), async function (lock) {
    var current = requireUnpaidRelayrSession(scope, session.bundleUuid);
    if (String(current.account).toLowerCase() !== String(session.account).toLowerCase()) throw new Error('The launching wallet changed. Keep this original receipt and reconnect its wallet.');
    var until = relayrUnpaidUntil(scope, current);
    if (!relayrScheduleCanBeRetired(current) && !(until !== null && (startOver || until <= Date.now()))) throw new Error('This saved request is live or its payment state is uncertain. Keep its original receipt.');
    var proofs = unpaidRequestProofs(scope, current);
    if (!proofs) throw new Error('The original signed request proofs are incomplete. Keep this receipt and inspect every destination before rebuilding.');
    var evidence = [], live = [];
    for (var proof of proofs) {
      // Pruned by a later publication that proved it expired and unused onchain.
      if (proof.proof) { evidence.push(proof.proof); continue; }
      if (String(getAddress('ERC2771Forwarder', proof.chain)).toLowerCase() !== proof.forwarder) throw new Error('The original forwarder deployment could not be verified. Keep this receipt.');
      var client = createPublicClientForChain(proof.chain);
      var block = await client.getBlock({ blockTag: 'latest' });
      if (!block || block.number == null || block.timestamp == null) throw new Error('Could not verify request expiry onchain. Keep this receipt and try again.');
      var nonce = BigInt(await client.readContract({ address: proof.forwarder, abi: FORWARDER_ABI, functionName: 'nonces', args: [proof.signer], blockNumber: block.number }));
      var unexpired = BigInt(block.timestamp) <= BigInt(proof.deadline);
      if (unexpired && startOver && nonce === BigInt(proof.nonce)) live.push(proof);
      else if (unexpired || nonce !== BigInt(proof.nonce)) throw new Error('An original request is still live or its nonce was used. Keep this receipt and check every destination; nothing was rebuilt.');
      evidence.push({ chain: proof.chain, requestHash: proof.requestHash, blockNumber: String(block.number), timestamp: String(block.timestamp), nonce: String(nonce) });
    }
    current = requireUnpaidRelayrSession(scope, session.bundleUuid);
    if (String(current.account).toLowerCase() !== String(session.account).toLowerCase()) throw new Error('The launching wallet changed. Keep this original receipt.');
    // Archive before removing the active marker. Expired reservations remain intact and
    // the normal publication gate independently verifies expiry before replacing them.
    var key = 'jb-relayr-retired-v1:' + relayrAccountPart(current) + scope + ':' + current.bundleUuid;
    var raw = JSON.stringify({ receipt: current, proof: evidence });
    await lock.assertHeld();
    try { localStorage.setItem(key, raw); if (localStorage.getItem(key) !== raw) throw new Error(); }
    catch (_) { throw new Error('The original receipt could not be archived. Restore browser storage before rebuilding.'); }
    if (live.length) {
      await writeNonceReservations(readNonceReservations().filter(function (row) {
        return !live.some(function (proof) { return proof.requestHash === row.requestHash && proof.scope === row.scope; });
      }), [publication, lock]);
    }
    clearRelayrPendingSession(scope, current);
    if (loadRelayrPendingSession(scope, current)) throw new Error('The original receipt could not be retired. Restore browser storage before rebuilding.');
    return true;
  });
  });
}

export function clearRelayrPendingSession(scope, session) {
  // Async completion clears the original wallet's copy even if the connected account changed while polling.
  // Remove its legacy copy too, so a cleared receipt cannot be adopted again after migration.
  [relayrPendingStorageKey(scope, session), relayrLegacyStorageKey(scope)].forEach(function (key) {
    if (session && session.bundleUuid) {
      var raw = relayrStoredValue(key).raw;
      if (raw) {
        var saved;
        try { saved = JSON.parse(raw); } catch (_) {}
        if (saved && saved.bundleUuid && saved.bundleUuid !== session.bundleUuid) return;
      }
    }
    delete RELAYR_LAST_SAVED[key];
    delete RELAYR_UNSAVED_SESSIONS[key];
    try { localStorage.removeItem(key); } catch (_) {}
  });
}

export function relayrBoundStatusRecords(uuid, body, expectedTransactions) {
  if (!body || String(body.bundle_uuid || '').toLowerCase() !== String(uuid || '').toLowerCase()) {
    throw new Error('Relayr status does not match the submitted bundle ID.');
  }
  var expected = Array.isArray(expectedTransactions) ? expectedTransactions : [];
  if (!expected.length) throw new Error('The Relayr receipt is missing its submitted transaction binding.');
  var expectedByUuid = {};
  expected.forEach(function (item, index) {
    var txUuid = String(item && item.txUuid || '').toLowerCase();
    var requestHash = String(item && item.requestHash || '').toLowerCase();
    if (!RELAYR_UUID_RE.test(txUuid) || !/^0x[0-9a-f]{64}$/.test(requestHash) || expectedByUuid[txUuid]) {
      throw new Error('The Relayr receipt contains an invalid transaction binding.');
    }
    expectedByUuid[txUuid] = { item: item, index: index };
  });
  var records = Array.isArray(body.transactions) ? body.transactions : [];
  if (records.length > expected.length) throw new Error('Relayr status contains unexpected transactions.');
  var seen = {}, hashes = new Set(), ordered = Array(expected.length).fill(null);
  records.forEach(function (record) {
    var txUuid = String(record && record.tx_uuid || '').toLowerCase();
    var match = expectedByUuid[txUuid];
    if (!match || seen[txUuid]) throw new Error('Relayr status contains a duplicate or unsubmitted transaction.');
    if (relayrRequestFingerprint(record.request) !== String(match.item.requestHash).toLowerCase()) {
      throw new Error('Relayr status transaction fields do not match the submitted request.');
    }
    if (relayrStateIsSuccess(record && record.status && record.status.state)
        && !/^0x[0-9a-f]{64}$/i.test(String(relayrDestinationHash(record) || ''))) {
      throw new Error('Relayr reported success without a valid destination transaction hash.');
    }
    // A Safe MultiSend is one outer request even when it executes several reviewed inner calls.
    // Distinct successful requests on one chain must have distinct outer transaction receipts.
    var hash = relayrStateIsSuccess(record.status?.state) && Number(match.item.chain) + ':' + String(relayrDestinationHash(record)).toLowerCase();
    if (hash && hashes.has(hash)) throw new Error('Relayr returned the same destination transaction for multiple submitted entries.');
    if (hash) hashes.add(hash);
    seen[txUuid] = true;
    ordered[match.index] = record;
  });
  var complete = ordered.filter(Boolean);
  if (complete.length === expected.length
      && complete.every(function (record) { return relayrStateIsSuccess(record && record.status && record.status.state); })
      && body.payment_received !== true) {
    throw new Error('Relayr reported successful transactions without binding the confirmed payment.');
  }
  return ordered;
}

// Poll GET /v1/bundle/{uuid} every `intervalMs` until every transaction reports Success/Completed.
// In verified mode, emit changed rows in submitted order as individual RPC proofs arrive. Resolve only after
// every destination is verified and payment is attributed. The API-only mode reports Relayr status. Reject with a structured
// RelayrExecutionError on a terminal Failed record or timeout. A timeout means outcome unknown, not failed.
// Each transaction's destination hash lives at status.data.hash or status.data.transaction.hash.
export function relayrPoll(uuid, onUpdate, intervalMs, timeoutMs, expectedCount, expectedTransactions, verifyDestinations) {
  intervalMs = intervalMs || 2500;
  timeoutMs = timeoutMs || 5 * 60 * 1000;
  expectedCount = Math.max(1, Number(expectedCount) || 1);
  expectedTransactions = Array.isArray(expectedTransactions) ? expectedTransactions : [];
  if (!expectedTransactions.length || expectedTransactions.length !== expectedCount) {
    return Promise.reject(relayrExecutionError('The saved Relayr receipt is missing an exact transaction binding.', 'RELAYR_STATUS_UNBOUND', uuid, [], true));
  }
  var start = Date.now();
  var lastRecords = [], latestBody, running = true, timer, failure, lastDisplay;
  var checking = new Map(), proven = new Map();
  return new Promise(function (resolve, reject) {
    function notify() {
      if (!onUpdate) return;
      if (verifyDestinations) {
        var display = JSON.stringify([latestBody.payment_received, lastRecords.map(record => record &&
          [record.status?.state, relayrDestinationHash(record), relayrDestinationVerified(record)])]);
        if (display === lastDisplay) return;
        lastDisplay = display;
      }
      onUpdate(lastRecords, latestBody);
    }
    function checkReadyRecords() {
      lastRecords.forEach(function (record, index) {
        if (!record || !relayrStateIsSuccess(record.status.state)) return;
        var hash = relayrDestinationHash(record).toLowerCase();
        if (proven.get(index) === hash) { verifiedDestinations.add(record); return; }
        if (checking.has(index)) return;
        checking.set(index, hash);
        verifyRelayrDestinationRecords([expectedTransactions[index]], [record], typeof verifyDestinations === 'function' ? verifyDestinations : undefined)
          .then(function () {
            if (!running) return;
            var current = lastRecords[index];
            if (!current || !relayrStateIsSuccess(current.status.state) || String(relayrDestinationHash(current)).toLowerCase() !== hash) return;
            proven.set(index, hash);
            verifiedDestinations.add(current);
            notify();
            if (latestBody.payment_received === true && verifiedRelayrCount(lastRecords) === expectedCount) resolve(lastRecords);
          }).catch(function () { /* A missing or mismatched receipt stays pending; the next poll checks again. */ })
          .finally(function () {
            checking.delete(index);
            if (failure && !checking.size) reject(failure);
          });
      });
    }
    // Sentinel body meaning "Relayr keeps saying it has never heard of this uuid" — distinct from any real payload.
    var NOT_FOUND = {};
    var notFoundStreak = 0;
    function timedOut() { return Date.now() - start >= timeoutMs; }
    function timeout() {
      return relayrExecutionError('Relayr is still processing paid bundle ' + uuid + '. Do not submit this action again; check the original bundle later.', 'RELAYR_TIMEOUT', uuid, lastRecords, true);
    }
    function tick() {
      if (!running) return;
      var remaining = Math.max(1, timeoutMs - (Date.now() - start));
      relayrFetch(RELAYR_API + '/v1/bundle/' + uuid, null, Math.min(RELAYR_STATUS_REQUEST_TIMEOUT_MS, remaining)).then(function (r) {
        // A 404 is not a transient status error: Relayr has no such bundle. Retrying it to the full window and
        // then reporting RELAYR_TIMEOUT tells the user to keep waiting on something that will never land. Tolerate
        // a short blip from the gateway; only an unbroken run of 404s is terminal, and it is NOT retryable.
        if (r.status === 404) {
          notFoundStreak++;
          if (notFoundStreak >= RELAYR_NOT_FOUND_ATTEMPTS) return NOT_FOUND;
          throw new Error('Relayr status HTTP 404');
        }
        notFoundStreak = 0;
        if (!r.ok) throw new Error('Relayr status HTTP ' + r.status);
        return r.json();
      }).then(function (body) {
        if (!running) return;
        if (body === NOT_FOUND) return reject(relayrExecutionError(
          'Relayr does not currently recognize bundle ' + uuid + '. Its destination outcomes are not verified. Keep the original payment hash and bundle ID, and check the affected chains before submitting anything again.',
          'RELAYR_NOT_FOUND', uuid, lastRecords, false
        ));
        var txs;
        try { txs = relayrBoundStatusRecords(uuid, body, expectedTransactions); }
        catch (error) { return reject(relayrExecutionError((error && error.message) || 'Relayr returned mismatched bundle status.', 'RELAYR_STATUS_MISMATCH', uuid, lastRecords, true)); }
        // Partial API responses may omit a previously reported destination. Keep its exact bound record
        // until the service supplies a newer one for that slot, including a changed hash.
        if (verifyDestinations) txs = txs.map((record, index) => record || lastRecords[index] || null);
        lastRecords = txs;
        latestBody = body;
        if (verifyDestinations) checkReadyRecords();
        notify();
        if (verifyDestinations ? body.payment_received === true && verifiedRelayrCount(txs) === expectedCount
          : txs.length === expectedCount && txs.every(function (t) { return relayrStateIsSuccess(t && t.status && t.status.state); })) return resolve(txs);
        var failed = txs.filter(function (t) { return relayrStateIsFailed(t && t.status && t.status.state); });
        failure = failed.length ? relayrExecutionError(
          'Relayr bundle ' + uuid + ' failed on ' + failed.length + ' chain' + (failed.length > 1 ? 's' : '') + '. Nothing was resubmitted; check confirmed chains before trying again.',
          'RELAYR_FAILED', uuid, txs, false
        ) : null;
        if (failure && !checking.size) return reject(failure);
        // A wallet receipt only proves that the payment-contract call mined.
        // Relayr separately reports whether it attributed that payment to this
        // bundle. Once an unrecognized quote expires, "Pending" is terminal:
        // continuing to poll forever hides the actual recovery path.
        var expiresAt = body && body.expires_at ? Date.parse(body.expires_at) : NaN;
        if (body && body.payment_received === false && Number.isFinite(expiresAt) && Date.now() >= expiresAt) {
          return reject(relayrExecutionError(
            'Relayr reports that no payment was recognized before bundle ' + uuid + ' expired. Its destination outcomes are not verified. Keep the payment hash and bundle ID, and review wallet activity and the affected chains before submitting anything again.',
            'RELAYR_PAYMENT_EXPIRED', uuid, txs, false
          ));
        }
        if (timedOut()) return reject(timeout());
        timer = setTimeout(tick, intervalMs);
      }).catch(function () {
        if (timedOut()) return reject(timeout());
        timer = setTimeout(tick, intervalMs);
      });
    }
    tick();
  }).finally(function () { running = false; clearTimeout(timer); });
}

// Pull the destination tx hash off a polled transaction record, whatever its state shape.
export function relayrDestinationHash(record) {
  var data = record && record.status && record.status.data;
  return (data && (data.hash || (data.transaction && data.transaction.hash))) || null;
}

// Supply the existing Relayr and Safe decoders to the deferred proof. A static import back into these
// startup modules would make the browser download the verifier's shared chunks on every visit.
export async function verifyRelayrDestinationRecords(expected, records, clientFactory) {
  var verifier = await import('./relayr-destination.js');
  return verifier.verifyDestinationReceipts(expected, records, clientFactory || createPublicClientForChain, {
    relayrRequestFingerprint, relayrDestinationHash, sanitizedRelayrSafeExecution,
    decodeSafeExecRelayrTx, hasExactSafeExecutionSuccess, readSafeUintBounded,
  });
}
