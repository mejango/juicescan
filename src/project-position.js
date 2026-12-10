import { getEffectiveAccount } from './component-base.js';
import { getAddress } from './abi-registry.js';
import { cashOutCountAfterRevnetFee } from './project-hooks.js';
import {
  ambientCashOutDisplay, borrowableAbi, borrowCurrencyForAccountContext, chainNameOf, checkTreasuryCashOut,
  controllerRead, creditBalanceOfAbi, currentRulesetAbi, currentSurplusOfAbi, feeFreeSurplusOfAbi,
  isFeelessAddress, loanOpeningAmounts, LOAN_MIN_PREPAID, pidOn, previewCashOutAbi, projectBuybackHook, read, readUserBalance,
  reclaimableAbi, resolveAcctToken, resolveCashOutPreviewRoute, taxRateFromRulesetResult, toBigInt, totalSupplyWithReservedAbi,
} from './discover.js';

// Per chain: the connected wallet's token balance, its cash out value (reclaimable ETH), and its max
// loan (borrowable ETH against that balance via REVLoans). Null fields where unavailable on a chain.
export function fetchYouPosition(project) {
  var holder = getEffectiveAccount();
  // Home-chain tax is only the FALLBACK — each chain's own current ruleset is read below, since
  // rulesets can diverge across chains (approval hooks, drift, per-chain queues).
  var homeTaxRate = Number(project.metadata && project.metadata.cashOutTaxRate || 0);
  var chains = (project.chains && project.chains.length) ? project.chains : [{ id: project.chainId, name: chainNameOf(project.chainId) }];
  return Promise.all(chains.map(function (chain) {
    var cid = chain.id;
    var pid = pidOn(project, cid);
    if (!holder) return Promise.resolve({ id: cid, name: chain.name, balance: null, cashout: null, maxLoan: null });
    var terminal = getAddress('JBMultiTerminal', cid);
    var revLoans = getAddress('REVLoans', cid);
    return Promise.all([
      readUserBalance(project, cid),
      // The contract's cash out denominator: total supply plus pending reserved tokens.
      controllerRead(cid, pid, totalSupplyWithReservedAbi, 'totalTokenSupplyWithReservedTokensOf', [pid]).catch(function () { return null; }),
      // The terminal's surplus is held in its accounting token (USDC/ETH), not necessarily native ETH.
      terminal ? resolveAcctToken(cid, pid).catch(function () { return null; }) : Promise.resolve(null),
      // Unclaimed credits — the rest of the balance is claimed ERC-20. Drives the "Credits"/"ERC-20s" subtext.
      read(cid, 'JBTokens', creditBalanceOfAbi, 'creditBalanceOf', [holder, pid]).then(toBigInt).catch(function () { return null; }),
      // THIS chain's ruleset tax rate (falls back to the home chain's on read failure).
      controllerRead(cid, pid, currentRulesetAbi, 'currentRulesetOf', [pid])
        .catch(function () { return null; }),
    ]).then(async function (res) {
      var bal = res[0], supply = res[1] != null ? toBigInt(res[1]) : null, acct = res[2], credit = res[3], taxRate = taxRateFromRulesetResult(res[4], homeTaxRate);
      var hasBal = bal != null && bal > 0n;
      var cashOutDisabled = hasBal && await checkTreasuryCashOut(cid, pid, holder, res[4]);
      var checkHookQuote = hasBal && taxRate === 10000;
      var surplusJob = hasBal && !checkHookQuote && terminal && acct
        // Actual reclaimable surplus (balance − remaining payout limit), in the accounting token's units — not
        // raw balanceOf, which overstated the cash out value when a payout limit exists.
        ? read(cid, 'JBTerminalStore', currentSurplusOfAbi, 'currentSurplusOf', [pid, [], [acct.address], BigInt(acct.decimals == null ? 18 : acct.decimals), borrowCurrencyForAccountContext(acct)]).catch(function () { return null; })
        : Promise.resolve(null);
      return surplusJob.then(function (surplus) {
        // Cash out value: what `bal` tokens reclaim now, in the accounting token.
        var cashJob = (hasBal && supply && supply >= bal && surplus != null)
          // A revnet with a cash out tax first cashes out a fortieth of the tokens for the fee revnet.
          ? read(cid, 'JBTerminalStore', reclaimableAbi, 'currentReclaimableSurplusOf', [pid, cashOutCountAfterRevnetFee(bal, !!project.isRevnet && !!taxRate), supply, surplus]).catch(function () { return null; })
          : Promise.resolve(hasBal ? null : 0n);
        // At maximum tax a hook can still pay this holder. Only the terminal can quote that route.
        var hookQuote = (checkHookQuote && !cashOutDisabled && terminal && acct) ? Promise.all([
          read(cid, 'JBMultiTerminal', previewCashOutAbi, 'previewCashOutFrom', [holder, pid, bal, acct.address, holder, '0x']),
          projectBuybackHook(project, cid, { direction: 'cashOut', fresh: true, strict: true }),
          isFeelessAddress(cid, holder, pid),
          read(cid, 'JBMultiTerminal', feeFreeSurplusOfAbi, 'feeFreeSurplusOf', [pid, acct.address]),
        ]).then(function ([preview, hook, feeless, feeFree]) {
          return feeless == null ? null : resolveCashOutPreviewRoute(preview, hook, 100, feeless, feeFree).expected;
        }).catch(function () { return null; }) : null;
        // Max loan in the selected source accounting token's exact decimals/currency. Returns 0 while
        // the cash out delay is active.
        var loanJob = (hasBal && revLoans && acct)
          ? read(cid, 'REVLoans', borrowableAbi, 'borrowableAmountFrom', [pid, bal, BigInt(acct.decimals == null ? 18 : acct.decimals), borrowCurrencyForAccountContext(acct)]).then(function (r) { return toBigInt(Array.isArray(r) ? r[0] : r); }).catch(function () { return null; })
          : Promise.resolve(revLoans ? (hasBal ? null : 0n) : null);
        // The zero-tax protocol fee applies only up to the fee-free surplus, so that read is needed to net
        // the cash out value; a non-zero tax fees the full reclaim and needs no extra read. A FAILED read
        // resolves null (unknowable fee) — never a fake 0n that would present gross as net.
        var feeFreeJob = (!taxRate && hasBal && terminal && acct)
          ? read(cid, 'JBMultiTerminal', feeFreeSurplusOfAbi, 'feeFreeSurplusOf', [pid, acct.address]).then(toBigInt).catch(function () { return null; })
          : Promise.resolve(0n);
        return Promise.all([cashJob, loanJob, feeFreeJob, hookQuote]).then(function (out) {
          // Show the net cash out value — what the wallet would actually receive after the 2.5% protocol
          // fee — matching the cash-out modal's quote. When the fee can't be computed (fee-free read
          // failed), show the gross flagged so the row carries the "before fees" qualifier.
          var disp = checkHookQuote ? { value: out[3], beforeFees: false } : ambientCashOutDisplay(out[0], taxRate, out[2]);
          // `borrowableAmountFrom` is gross principal. The ownership summary
          // shows what reaches the wallet after the standard terminal fee,
          // the REV fee, and REVLoans' minimum prepaid source fee.
          var maxLoan = out[1] == null
            ? null
            : loanOpeningAmounts(out[1], LOAN_MIN_PREPAID, false).net;
          return { id: cid, name: chain.name, balance: bal, credit: credit, cashOutDisabled: cashOutDisabled, cashout: disp.value, cashoutBeforeFees: disp.beforeFees, maxLoan: maxLoan, acct: acct };
        });
      });
    });
  }));
}
