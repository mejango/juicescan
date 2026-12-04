import { describe, expect, it } from 'vitest';
import { formatRawAdaptive, formatTokenMinimum, formatTokenCount, renderRoutingTag } from '../src/pay-preview.js';

describe('fixed-point display formatting', () => {
  it('keeps large balances out of lossy Number conversion', () => {
    expect(formatTokenCount(123456789012345678901234567890123456n)).toBe('123,456,789,012,345,678.90');
  });

  it('truncates token guarantees without losing large integers or tiny nonzero amounts', () => {
    expect(formatTokenMinimum(0n)).toBe('0');
    expect(formatTokenMinimum(1n)).toBe('0.000000000000000001');
    expect(formatTokenMinimum(999999n)).toBe('0.0000000000009999');
    expect(formatTokenMinimum(123456789012345678909999999999999999n)).toBe('123,456,789,012,345,678.9099');
  });

  it('preserves zero-decimal tokens and rounds signed fixed-point values', () => {
    expect(formatRawAdaptive(12345678901234567890n, 0)).toBe('12,345,678,901,234,567,890');
    expect(formatRawAdaptive(-1500n, 3)).toBe('-1.50');
  });
});

describe('payment settlement labels', () => {
  it('explains that the swap route buys tokens', () => {
    expect(renderRoutingTag('amm').textContent).toBe('Buy on Uniswap');
  });

  it('keeps direct terminal issuance distinct', () => {
    expect(renderRoutingTag('issuance').textContent).toBe('Create new tokens');
  });
});
