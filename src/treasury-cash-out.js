import { getABI, getAddress } from './abi-registry.js';

const ZERO = '0x0000000000000000000000000000000000000000';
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
