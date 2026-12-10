import { describe, expect, it, vi } from 'vitest';
import { buildTxDebugPrompt, renderConfirmBody } from '../src/component-base.js';
import { getComponentAuditPrompt } from '../src/prompts.js';

describe('buildTxDebugPrompt', () => {
  it('links each tx on its own explorer and points at the Etherscan debugger skill', () => {
    const prompt = buildTxDebugPrompt([
      { chainId: 1, txHash: '0xabc' },
      { chainId: 8453, txHash: '0xdef' },
    ]);
    expect(prompt).toContain('https://etherscan.io/tx/0xabc');
    expect(prompt).toContain('https://basescan.org/tx/0xdef');
    expect(prompt).toContain('etherscan-transaction-debugger');
    expect(prompt).toContain('Bananapus/version-6');
  });
});

it('asks the signer for intent and assigns route verification to the reviewer in both pre-sign prompts', () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  try {
    const body = document.createElement('div');
    const payload = { chain: 'Base', chainId: 8453, action: 'Pay', calls: [{ to: '0x1234', value: '42', data: '0x1122' }] };
    renderConfirmBody(body, { action: 'Review batch', auditPayload: () => payload });
    body.querySelector('.tx-audit-link').click();
    const copied = writeText.mock.calls[0][0];
    expect(JSON.parse(copied.match(/```json\n([\s\S]+?)\n```/)[1])).toEqual(payload);
    expect(copied).not.toContain('Amount / value: 0 ETH');
    expect(copied).toContain('SAFE TO SIGN / DO NOT SIGN / NEEDS MORE INFO');

    const form = getComponentAuditPrompt({ name: 'pay', inputs: [], stateMutability: 'payable' }, 'JBMultiTerminal', null, document.createElement('div'));
    expect(form).toContain('withhold signing clearance until you verify the exact wallet request');
    for (const prompt of [copied, form]) {
      expect(prompt).toContain('Never infer intent from the transaction or UI');
      expect(prompt).toContain('without suggesting answers');
      expect(prompt).toContain('Never ask me to identify or explain the execution route');
      expect(prompt).toContain('Determine the execution route (direct call, Relayr, Safe, or another route) from the wallet request');
      expect(prompt).toContain('mark unresolved details unverified');
      expect(prompt).not.toMatch(/quiz me|based on the action name and values/i);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
