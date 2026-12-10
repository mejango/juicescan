import { describe, expect, it } from 'vitest';
import { encodeFunctionData } from 'viem';
import { getAddress } from '../src/abi-registry.js';
import { treasuryCashOutDisabled } from '../src/project-hook-reads.js';

const zero = '0x0000000000000000000000000000000000000000';
const holder = '0x0000000000000000000000000000000000000001';
const shop = '0x0000000000000000000000000000000000000002';
const directory = getAddress('JBDirectory', 1);
const controller = getAddress('JBController', 1);
const deployer = getAddress('JBOmnichainDeployer', 1);
const registry = getAddress('JBSuckerRegistry', 1);
const project = 13n;
const id = 42;
const meta = { cashOutTaxRate: 10000, dataHook: deployer, useDataHookForCashOut: true };
const rules = [{ id }, meta];
const extra = { dataHook: zero, useDataHookForCashOut: false };
async function check(replies = {}, wallet = holder) {
  const calls = {
    controllerOf: [directory, [project], controller],
    isTerminalOf: [directory, [project, getAddress('JBMultiTerminal', 1)], true],
    currentRulesetOf: [controller, [project], rules],
    SUCKER_REGISTRY: [deployer, [], registry],
    isSuckerOf: [registry, [project, wallet], false],
    tiered721HookOf: [deployer, [project, id], [shop, false]],
    extraDataHookOf: [deployer, [project, id], extra],
  };
  const client = { getBlockNumber: async () => 123n, readContract: async (request) => {
    const [address, args, result] = calls[request.functionName];
    expect(request).toMatchObject({ address, args, blockNumber: 123n });
    encodeFunctionData(request);
    const value = request.functionName in replies ? replies[request.functionName] : result;
    if (value instanceof Error) throw value;
    return value;
  } };
  return treasuryCashOutDisabled(client, 1, project, wallet);
}

describe('fungible treasury redemption at the current block', () => {
  it('recognizes SOS with its pay-only shop and ordinary holder', async () => expect(await check()).toBe(true));
  it('recognizes a plain maximum tax when the configured hook is inactive', async () =>
    expect(await check({ currentRulesetOf: [{ id }, { ...meta, dataHook: shop, useDataHookForCashOut: false }] })).toBe(true));
  it.each([
    { currentRulesetOf: [{ id }, { ...meta, cashOutTaxRate: 9999 }] },
    { currentRulesetOf: [{ id }, { ...meta, dataHook: shop }] },
    { currentRulesetOf: [{ id: 0 }, meta] },
    { controllerOf: shop }, { isTerminalOf: false }, { isSuckerOf: true },
    { tiered721HookOf: [shop, true] },
    { extraDataHookOf: { dataHook: shop, useDataHookForCashOut: true } },
    { tiered721HookOf: new Error('unavailable') }, { extraDataHookOf: null },
    { isSuckerOf: undefined }, { currentRulesetOf: new Error('offline') },
  ])('defers to the existing quote for exception or unknown %#', async (answer) => {
    expect(await check(answer)).toBe(false);
  });
  it('requires a connected holder', async () => expect(await check({}, zero)).toBe(false));
});
