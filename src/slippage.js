// src/slippage.js
// The single minimum-output floor used by every transaction that carries a slippage guard.
//
// Lives in a leaf module because discover.js imports payouts-component.js: the four call sites (cash out, payouts,
// pay, borrow) grew four parallel implementations of the same expression, and a floor policy is exactly the kind of
// rule that must not be changeable in one place only.

function toBigInt(value) {
  if (value === null || value === undefined || value === '') return 0n;
  try { return BigInt(value); } catch (_) { return 0n; }
}

/**
 * The minimum output to accept for a quoted amount, in basis points of that quote (default 9900 = a 1% floor).
 * A positive quote never floors to zero: rounding a real quote down to 0 would encode "any amount is acceptable",
 * so it clamps to 1. A zero/negative/unparseable quote returns 0n — the caller decides whether that is legal.
 */
export function quotedOutputFloor(quoted, bps) {
  return floorOf(toBigInt(quoted), bps == null ? 9900n : BigInt(bps));
}

// The floor itself, on bigints only: keep `keepBps` of a positive quote, never below 1.
function floorOf(quoted, keepBps) {
  if (quoted <= 0n) return 0n;
  var floor = quoted * keepBps / 10000n;
  return floor > 0n ? floor : 1n;
}

/** The default pay slippage tolerance in basis points (1%). */
export const PAY_DEFAULT_SLIPPAGE_BPS = 100n;

export function validateSlippageBps(slippageBps) {
  if (slippageBps < 0n || slippageBps >= 10000n) throw new Error('Slippage basis points must be in [0, 10000)');
}

/**
 * The floor of a quote at a slippage tolerance in basis points (default 1%), rejecting a tolerance outside
 * [0, 10000). Mirrors nana-sdk-core 3.4.1 v6/cashOut.ts#slippageFloor.
 */
export function slippageFloor(quoted, slippageBps = 100n) {
  validateSlippageBps(slippageBps);
  if (quoted <= 0n) return 0n;
  return floorOf(quoted, 10000n - slippageBps);
}
