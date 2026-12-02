import { describe, expect, it } from 'vitest';
import { splitHookProblem } from '../src/split-hook-check.js';

var HOOK = '0x1111111111111111111111111111111111111111';
var chains = [{ id: 1, name: 'Ethereum' }, { id: 8453, name: 'Base' }];
function clients(code) { return function (id) { return { getCode: function () { return Promise.resolve(code[id]); } }; }; }

describe('split hook code check', function () {
  it('passes when the hook has code on every chain, and with no hooks', async function () {
    expect(await splitHookProblem([HOOK, HOOK.toUpperCase().replace('0X', '0x')], chains, clients({ 1: '0x60', 8453: '0x60' }))).toBeNull();
    expect(await splitHookProblem([], chains, clients({}))).toBeNull();
    expect(await splitHookProblem(['0x0000000000000000000000000000000000000000', ''], chains, clients({}))).toBeNull();
  });
  it('names each chain where the hook has no code', async function () {
    var problem = await splitHookProblem([HOOK], chains, clients({ 1: '0x60', 8453: '0x' }));
    expect(problem).toContain('0x1111…1111 on Base');
    expect(problem).not.toContain('Ethereum');
  });
  it('throws when a chain cannot be read, so the caller refuses', async function () {
    await expect(splitHookProblem([HOOK], chains, function () { return { getCode: function () { return Promise.reject(new Error('rpc')); } }; })).rejects.toThrow('rpc');
  });
});
