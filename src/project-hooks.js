// Rules juicebox.money and revnet.money take from their SDK (resolveProjectBuybackHook, the revnet cash out fee),
// kept here by hand because Juicescan has no SDK. Change them in both places.

/**
 * Whether a revnet's own cash out fee applies: REVOwner skips it when the cash out tax is zero, when the fee
 * revnet has no terminal for the token, when the beneficiary is feeless, and when the holder is a sucker.
 * Undefined while the tax rate is unread.
 */
export function revnetCashOutFeeApplies({ cashOutTaxRate, feeTerminalExists = true, beneficiaryIsFeeless = false, holderIsSucker = false }) {
  if (cashOutTaxRate === undefined || cashOutTaxRate === null) return undefined;
  if (!feeTerminalExists || beneficiaryIsFeeless || holderIsSucker) return false;
  return BigInt(cashOutTaxRate) !== 0n;
}

/** The token count a revnet cash out reclaims against once its fee is taken: `count - count / 40`, as REVOwner rounds. */
export function cashOutCountAfterRevnetFee(count, applies) {
  return applies ? count - count / 40n : count;
}
