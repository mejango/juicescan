// src/pay-failure.js
// Why a payment reverted, decoded from revert data or a viem-typed error, and the slippage retry step.
// Lean mirror of nana-sdk-core 3.4.1 v6/executionErrors.ts (decodePayFailure, payRetrySlippageBps, matchKnownRevert);
// Recorded vectors use that baseline with the route-neutral reviewed-minimum message from SDK 743b34f.

import { decodeAbiParameters, encodeAbiParameters, isAddress, keccak256, maxUint256 } from 'viem';
/** Nonempty hex: revert data, well formed or not, even short of a selector. */
const REVERT_DATA = /^0x[0-9a-f]+$/i;
/**
 * What a viem or wallet error carries about a revert, however deeply nested:
 * revert data in its own fields, and errors a decoder such as viem typed.
 * Text is never read: an `Error(string)` reason, a request or a call's
 * arguments can spell any error name or revert data.
 */
function collectEvidence(value, evidence = { payloads: [], decoded: [] }, seen = new Set(), depth = 0) {
    if (depth > 8 || value === null || value === undefined || seen.has(value)) {
        return evidence;
    }
    if (typeof value === "string") {
        if (REVERT_DATA.test(value))
            evidence.payloads.push(value);
        return evidence;
    }
    if (typeof value !== "object")
        return evidence;
    seen.add(value);
    const record = value;
    if (typeof record.errorName === "string") {
        evidence.decoded.push({
            errorName: record.errorName,
            abiItem: record.abiItem,
            args: record.args,
        });
    }
    for (const item of [record.raw, record.data, record.cause, record.error]) {
        collectEvidence(item, evidence, seen, depth + 1);
    }
    return evidence;
}
const PERMIT_MESSAGE = "The signed token permit covers less than the payment, so sign it again for the full amount.";
/** A shortfall known only by its selector: no amounts to say a lower minimum helps. */
const SHORTFALL_MESSAGE = "This payment would get fewer tokens than its minimum, so try again.";
/** `JBRouterTerminalGateway_RouteFailed(bytes32 errorHash)`: the hash is the inner revert's selector's. */
const ROUTE_FAILED = "0xa4ceb15e";
const NO_TOKENS_MESSAGE = "This payment would return no tokens.";
const UNEXPECTED_ETH_MESSAGE = "A payment in this token cannot also send ETH.";
const KNOWN_REVERTS = [
    {
        reason: "BUYBACK_SLIPPAGE_EXCEEDED",
        name: "JBBuybackHook_SpecifiedSlippageExceeded",
        selector: "0xe2d708a9",
        params: ["uint256", "uint256"],
        shortfall: [0, 1],
        adjustable: "minimum",
        message: "The price moved and this payment would get fewer tokens than your minimum, so lower your minimum or try again.",
        // The hook checks only the part it buys with; the rest can still mint.
        zeroMessage: "The price moved and the part of this payment that buys tokens would get none, so try again.",
    },
    {
        reason: "TERMINAL_UNDER_MIN",
        name: "JBMultiTerminal_UnderMin",
        selector: "0x6b2bb382",
        params: ["uint256", "uint256"],
        shortfall: [0, 1],
        adjustable: "minimum",
        message: "This payment would return fewer tokens than your reviewed minimum.",
        zeroMessage: NO_TOKENS_MESSAGE,
    },
    {
        reason: "BUYBACK_DERIVED_FLOOR_NOT_MET",
        name: "JBBuybackHook_DerivedFloorNotMet",
        selector: "0xe490a239",
        params: ["uint256", "uint256"],
        shortfall: [0, 1],
        message: "The token's price moved too fast to buy safely, so wait a few minutes and try again.",
    },
    {
        reason: "ROUTER_SLIPPAGE_EXCEEDED",
        name: "JBRouterTerminal_SlippageExceeded",
        selector: "0x1dbd2ab5",
        params: ["uint256", "uint256"],
        shortfall: [0, 1],
        message: "The price moved while converting your payment, so try again.",
        zeroMessage: "Converting this payment would return nothing.",
    },
    {
        reason: "BUYBACK_SWAP_AMOUNT_TOO_HIGH",
        name: "JBBuybackHook_InsufficientPayAmount",
        selector: "0xcc8704dd",
        params: ["uint256", "uint256"],
        message: "The amount set aside to buy tokens is more than the payment.",
    },
    {
        reason: "ROUTER_NO_ROUTE",
        name: "JBRouterTerminal_NoRouteFound",
        selector: "0x52027b4a",
        params: ["uint256", "address"],
        message: "This token cannot be converted into one the project accepts.",
    },
    {
        reason: "ROUTER_NO_ROUTE",
        name: "JBRouterTerminal_NoPoolFound",
        selector: "0x04400f4a",
        params: ["address", "address"],
        message: "This token cannot be converted into one the project accepts.",
    },
    {
        reason: "TOKEN_NOT_ACCEPTED",
        name: "JBMultiTerminal_TokenNotAccepted",
        selector: "0xecb6c1d6",
        params: ["address"],
        message: "This project does not accept this token.",
    },
    {
        reason: "PAYMENTS_PAUSED",
        name: "JBTerminalStore_RulesetPaymentPaused",
        selector: "0x8dc14446",
        params: ["uint256", "uint256"],
        message: "This project is not accepting payments right now.",
    },
    {
        reason: "NO_RULESET",
        name: "JBTerminalStore_RulesetNotFound",
        selector: "0x453ebd8f",
        params: ["uint256"],
        message: "This project is not set up to accept payments yet.",
    },
    {
        reason: "ALLOWANCE_TOO_LOW",
        name: "JBMultiTerminal_PermitAllowanceNotEnough",
        selector: "0xc7e994ba",
        params: ["uint256", "uint256"],
        message: PERMIT_MESSAGE,
    },
    {
        reason: "ALLOWANCE_TOO_LOW",
        name: "ERC20InsufficientAllowance",
        selector: "0xfb8f41b2",
        params: ["address", "uint256", "uint256"],
        message: "The token approval is less than the payment, so approve the full amount and try again.",
    },
    ...[
        ["JBRouterTerminal_PermitAllowanceNotEnough", "0x7686b38a"],
        ["JBRouterTerminalRegistry_PermitAllowanceNotEnough", "0x3a521783"],
        ["JBRouterTerminalGateway_PermitAllowanceNotEnough", "0x0f420d6e"],
    ].map(([name, selector]) => ({
        reason: "ALLOWANCE_TOO_LOW",
        name,
        selector,
        params: ["uint256", "uint256"],
        message: PERMIT_MESSAGE,
    })),
    {
        reason: "ALLOWANCE_TOO_LOW",
        name: "InsufficientAllowance",
        selector: "0xf96fb071",
        params: ["uint256"],
        message: "The Permit2 allowance is less than the payment, so approve the full amount again.",
    },
    {
        reason: "ALLOWANCE_EXPIRED",
        name: "AllowanceExpired",
        selector: "0xd81b2f2e",
        params: ["uint256"],
        message: "The Permit2 approval has expired, so approve it again and retry.",
    },
    {
        reason: "BALANCE_TOO_LOW",
        name: "ERC20InsufficientBalance",
        selector: "0xe450d38c",
        params: ["address", "uint256", "uint256"],
        message: "Your token balance is less than the payment.",
    },
    {
        reason: "UNEXPECTED_ETH",
        name: "JBMultiTerminal_NoMsgValueAllowed",
        selector: "0x3ad385fd",
        params: ["uint256"],
        message: UNEXPECTED_ETH_MESSAGE,
    },
    ...[
        ["JBRouterTerminal_NoMsgValueAllowed", "0x90b2b3e2"],
        ["JBRouterTerminalRegistry_NoMsgValueAllowed", "0x0fa1a882"],
        ["JBRouterTerminalGateway_NoMsgValueAllowed", "0x49ce25f0"],
    ].map(([name, selector]) => ({
        reason: "UNEXPECTED_ETH",
        name,
        selector,
        params: ["uint256"],
        message: UNEXPECTED_ETH_MESSAGE,
    })),
    {
        reason: "NFT_SOLD_OUT",
        name: "JB721TiersHookStore_InsufficientSupplyRemaining",
        selector: "0x90a08e24",
        params: ["uint256"],
        message: "One of the NFTs you picked is sold out.",
    },
    {
        reason: "NFT_UNAVAILABLE",
        name: "JB721TiersHookStore_TierRemoved",
        selector: "0x8145a027",
        params: ["uint256"],
        message: "One of the NFTs you picked is no longer available.",
    },
    {
        reason: "NFT_UNAVAILABLE",
        name: "JB721TiersHookStore_UnrecognizedTier",
        selector: "0xa6fe1eee",
        params: ["uint256"],
        message: "One of the NFTs you picked is no longer available.",
    },
    {
        reason: "NFT_PRICE_ABOVE_PAYMENT",
        name: "JB721TiersHookStore_PriceExceedsAmount",
        selector: "0xee890b46",
        params: ["uint256", "uint256"],
        message: "The payment is less than the price of the NFTs you picked.",
    },
    {
        reason: "NFT_OVERSPENDING",
        name: "JB721TiersHook_Overspending",
        selector: "0x42b9988e",
        params: ["uint256"],
        message: "This payment, with any NFT credits you hold, is more than the NFTs you picked cost, and the extra is not allowed.",
    },
];
/**
 * Arguments that have exactly the known revert's ABI types, and for a
 * shortfall a settled amount below its minimum, or undefined.
 */
function validArgs(known, args) {
    if (!Array.isArray(args) || args.length !== known.params.length)
        return;
    const typed = known.params.every((type, i) => type === "address"
        ? typeof args[i] === "string" && isAddress(args[i], { strict: false })
        : typeof args[i] === "bigint" && args[i] >= 0n && args[i] <= maxUint256);
    if (!typed)
        return;
    if (known.shortfall && args[known.shortfall[0]] >= args[known.shortfall[1]]) {
        return;
    }
    return args;
}
/**
 * The first known revert in an error: revert data that is a known selector
 * and exactly its canonically encoded arguments, or the router gateway's
 * `RouteFailed` naming a known selector (with no arguments), or, when the error carries
 * no revert data, an error viem typed against the known ABI item (same name
 * and input types) with arguments of those types. Either way a shortfall
 * must settle below its minimum. Text never counts.
 */
function matchKnownRevert(error, reasons) {
    const known = reasons
        ? KNOWN_REVERTS.filter((k) => reasons.includes(k.reason))
        : KNOWN_REVERTS;
    const { payloads, decoded } = collectEvidence(error);
    for (const hex of payloads) {
        const lower = hex.toLowerCase();
        // The router gateway wraps a failed route, keeping only its selector.
        if (lower.startsWith(ROUTE_FAILED) && lower.length === 10 + 64) {
            const errorHash = `0x${lower.slice(10)}`;
            const wrapped = known.find((k) => keccak256(k.selector) === errorHash);
            if (wrapped)
                return { known: wrapped };
            continue;
        }
        const match = known.find((k) => lower.startsWith(k.selector) &&
            lower.length === 10 + 64 * k.params.length);
        if (!match)
            continue;
        const params = match.params.map((type) => ({ type }));
        const data = `0x${lower.slice(10)}`;
        const args = validArgs(match, decodeAbiParameters(params, data));
        // Canonical encoding only: an address word with nonzero padding is not one.
        if (args && encodeAbiParameters(params, args) === data) {
            return { known: match, args };
        }
    }
    // Revert data, when the error carries any, is the evidence: viem types an
    // error from data with padding or trailing bytes this table rejects, even
    // bytes short of a word.
    if (payloads.length)
        return null;
    for (const { errorName, abiItem, args } of decoded) {
        const item = abiItem;
        const match = known.find((k) => errorName === k.name &&
            item?.type === "error" &&
            item.name === k.name &&
            Array.isArray(item.inputs) &&
            item.inputs.length === k.params.length &&
            k.params.every((type, i) => item.inputs?.[i]?.type === type));
        const valid = match && validArgs(match, args);
        if (match && valid)
            return { known: match, args: valid };
    }
    return null;
}
/**
 * Decode why a payment reverted, from a simulation or transaction error
 * (viem or wallet, however nested) or raw revert data. Covers the terminal's
 * minimum, the buyback hook's minimum and floor, the router's conversion,
 * paused or unready projects, token approvals and balances, and NFT tiers.
 * A shortfall carries `received` and `minimum`, and `adjustable` when the
 * payer can relax a setting and retry; `zeroFill` says the failing check
 * settled nothing, which no setting fixes. Unknown reverts return null.
 */
export function decodePayFailure(error) {
    const matched = matchKnownRevert(error);
    if (!matched)
        return null;
    const { known, args } = matched;
    if (!known.shortfall)
        return { reason: known.reason, message: known.message };
    if (!args) {
        return {
            reason: known.reason,
            message: known.adjustable ? SHORTFALL_MESSAGE : known.message,
        };
    }
    const received = args[known.shortfall[0]];
    const minimum = args[known.shortfall[1]];
    const zeroFill = received === 0n;
    return {
        reason: known.reason,
        received,
        minimum,
        zeroFill,
        ...(!zeroFill && known.adjustable ? { adjustable: known.adjustable } : {}),
        message: (zeroFill && known.zeroMessage) || known.message,
    };
}
export function payFailureMessage(failure, minimumBasis) {
    if (minimumBasis !== 'buyback' && failure.reason === 'TERMINAL_UNDER_MIN') {
        return "This payment would return fewer tokens than quoted. Get a fresh quote and review again.";
    }
    return failure.message;
}
/**
 * The most tolerance {@link payRetrySlippageBps} offers: 49.5%, so a
 * loosened minimum stays at a nominal 50.5% of the quote (less integer
 * rounding on tiny quotes) and never nears zero. Only
 * that helper applies it; `prepareUserPay`
 * takes any tolerance it is given.
 */
export const PAY_MAX_SLIPPAGE_BPS = 4950n;
/**
 * A candidate slippage tolerance, in basis points, for retrying a payment
 * that `prepareUserPay` prepared with `currentBps` and that fell short of its
 * minimum: the current tolerance plus the shortfall, rounded up to a half
 * percent and capped at {@link PAY_MAX_SLIPPAGE_BPS}. Below the cap, a
 * terminal minimum that is one slippage floor of a quote (the fallback
 * minimum) would have been floored at or below what settled. A terminal
 * minimum that adds issuance to a floored quote, and any candidate at the
 * cap, may still fall short. Null unless the failure is `adjustable` by the
 * minimum with a nonzero shortfall, or when the cap leaves nothing looser.
 *
 * It is a candidate, not permission: pass the tolerance of the attempt that
 * failed (never reapply one failure to the last result, which ratchets to the
 * cap), offer it only within what the payer agreed to, show the new minimum,
 * and prepare and simulate the payment again before sending it.
 */
export function payRetrySlippageBps(failure, currentBps) {
    if (failure?.adjustable !== "minimum" || currentBps < 0n)
        return null;
    const { received, minimum } = failure;
    if (typeof received !== "bigint" ||
        typeof minimum !== "bigint" ||
        received <= 0n ||
        received >= minimum) {
        return null;
    }
    const shortfallBps = ((minimum - received) * 10000n + minimum - 1n) / minimum;
    const stepped = ((currentBps + shortfallBps + 49n) / 50n) * 50n;
    const next = stepped < PAY_MAX_SLIPPAGE_BPS ? stepped : PAY_MAX_SLIPPAGE_BPS;
    return next > currentBps ? next : null;
}
