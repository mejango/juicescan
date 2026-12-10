import { getABI, getAddress } from './abi-registry.js';

const ZERO = '0x0000000000000000000000000000000000000000';
const isZero = (address) => !address || address.toLowerCase() === ZERO;

const BUYBACK_HOOK_ABI = [{ type: 'function', name: 'BUYBACK_HOOK', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] }];
const HOOK_OF_ABI = [{ type: 'function', name: 'hookOf', stateMutability: 'view', inputs: [{ name: 'projectId', type: 'uint256' }], outputs: [{ type: 'address' }] }];
const EXTRA_DATA_HOOK_OF_ABI = [{ type: 'function', name: 'extraDataHookOf', stateMutability: 'view', inputs: [{ name: 'projectId', type: 'uint256' }, { name: 'rulesetId', type: 'uint256' }], outputs: [{ type: 'tuple', components: [{ name: 'dataHook', type: 'address' }, { name: 'useDataHookForPay', type: 'bool' }, { name: 'useDataHookForCashOut', type: 'bool' }] }] }];
const TIERED_721_HOOK_OF_ABI = [{ type: 'function', name: 'tiered721HookOf', stateMutability: 'view', inputs: [{ name: 'projectId', type: 'uint256' }, { name: 'rulesetId', type: 'uint256' }], outputs: [{ type: 'address' }, { type: 'bool' }] }];

/**
 * The buyback hook a project's current ruleset calls when paid or cashed out, or null when it calls none. A registry
 * names a default hook for every project, so the answer always goes through the ruleset's data hook:
 * - a buyback hook of any generation: that hook;
 * - the buyback hook registry: its `hookOf`;
 * - a revnet's REVOwner: the registry it was deployed with (`BUYBACK_HOOK()`), then `hookOf`;
 * - the omnichain deployer: the project's extra data hook, by that hook's own use flags. On a cash out the
 *   deployer skips the extra hook when a 721 hook handles cash outs.
 * A ruleset that does not use its data hook for the direction calls no hook. A failed read throws.
 *
 * @param {object} io
 * @param {() => Promise<{hook: string, rulesetId: bigint, useDataHookForPay: boolean, useDataHookForCashOut: boolean}>} io.ruleset
 *   The current ruleset's data hook and flags; a zero hook when the project has no controller.
 * @param {(address: string, abi: object[], functionName: string, args: unknown[]) => Promise<unknown>} io.read
 * @param {(address: string, contract: string) => boolean} io.is The address is a deployment of `contract`, of any generation.
 * @param {bigint} projectId
 * @param {'pay'|'cashOut'} [direction]
 * @returns {Promise<string|null>}
 */
export async function resolveBuybackHook(io, projectId, direction) {
  const used = (flags) => !!(direction === 'cashOut' ? flags.useDataHookForCashOut : flags.useDataHookForPay);
  const behind = async (hook) => {
    if (io.is(hook, 'JBBuybackHook')) return hook;
    const revnet = io.is(hook, 'REVOwner');
    if (!revnet && !io.is(hook, 'JBBuybackHookRegistry')) return null;
    const registry = revnet ? await io.read(hook, BUYBACK_HOOK_ABI, 'BUYBACK_HOOK', []) : hook;
    const resolved = await io.read(registry, HOOK_OF_ABI, 'hookOf', [projectId]);
    return isZero(resolved) ? null : resolved;
  };

  const ruleset = await io.ruleset();
  if (isZero(ruleset.hook) || !used(ruleset)) return null;
  if (!io.is(ruleset.hook, 'JBOmnichainDeployer')) return behind(ruleset.hook);
  const args = [projectId, BigInt(ruleset.rulesetId)];
  if (direction === 'cashOut') {
    const tiered = await io.read(ruleset.hook, TIERED_721_HOOK_OF_ABI, 'tiered721HookOf', args);
    if (!isZero(tiered[0]) && tiered[1]) return null;
  }
  const extra = await io.read(ruleset.hook, EXTRA_DATA_HOOK_OF_ABI, 'extraDataHookOf', args);
  if (isZero(extra.dataHook) || !used(extra)) return null;
  return behind(extra.dataHook);
}


const address = (value) => typeof value === 'string' && /^0x[\da-f]{40}$/i.test(value);
const same = (one, other) => address(one) && address(other) && one.toLowerCase() === other.toLowerCase();
const inactive = (hook, enabled) => address(hook) && typeof enabled === 'boolean' && (same(hook, ZERO) || !enabled);

// Only classifies ordinary fungible redemption at the client's treasury terminal, for this holder.
// False means use the normal quote. A bridge, NFT or extra hook may override the ruleset's tax.
export async function treasuryCashOutDisabled(client, chainId, projectId, holder) {
  if (!address(holder) || same(holder, ZERO)) return false;
  try {
    const blockNumber = await client.getBlockNumber();
    const deployed = (name) => getAddress(name, chainId);
    const read = (name, fn, args, target = deployed(name)) => client.readContract({
      address: target, abi: getABI(name, chainId), functionName: fn, args, blockNumber,
    });
    const [controller, usesTerminal] = await Promise.all([
      read('JBDirectory', 'controllerOf', [projectId]),
      read('JBDirectory', 'isTerminalOf', [projectId, deployed('JBMultiTerminal')]),
    ]);
    if (usesTerminal !== true || !same(controller, deployed('JBController'))) return false;
    const [rules, meta] = await read('JBController', 'currentRulesetOf', [projectId]);
    if (!rules?.id || Number(meta?.cashOutTaxRate) !== 10000) return false;
    if (inactive(meta.dataHook, meta.useDataHookForCashOut)) return true;
    if (meta.useDataHookForCashOut !== true || !same(meta.dataHook, deployed('JBOmnichainDeployer'))) return false;
    const args = [projectId, rules.id];
    const [bridge, tier, extra] = await Promise.all([
      read('JBOmnichainDeployer', 'SUCKER_REGISTRY', []).then((registry) =>
        read('JBSuckerRegistry', 'isSuckerOf', [projectId, holder], registry)),
      read('JBOmnichainDeployer', 'tiered721HookOf', args),
      read('JBOmnichainDeployer', 'extraDataHookOf', args),
    ]);
    return bridge === false && inactive(tier[0], tier[1]) && inactive(extra.dataHook, extra.useDataHookForCashOut);
  } catch {
    return false;
  }
}
