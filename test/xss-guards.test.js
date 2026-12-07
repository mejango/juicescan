// Tier media URLs come from attacker-controlled project/NFT metadata. safeMediaUrl must strip script-bearing
// schemes before they reach a src/href; httpUrlOnly gates the PDF <iframe> (which executes its src) to real URLs.
// Regression for the confirmed XSS findings (iframe src + tierMediaBadge href).
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { safeMediaUrl, httpUrlOnly, httpsUrlOnly, mountIssuancePriceChart } from '../src/discover.js';
import { parseHashDefaults } from '../src/component-base.js';

describe('safeMediaUrl — strict allowlist for media URLs', () => {
  it('drops javascript:/vbscript:/blob:/http:/protocol-relative/relative/custom schemes', () => {
    for (const bad of [
      'javascript:alert(1)',
      '  JavaScript:alert(1)',
      'vbscript:msgbox(1)',
      'blob:https://evil/x',
      'http://example.com/file.png',
      '//evil.example/file.png',
      '/relative/path.png',
      'wc:1234',
      'ethereum:0x1234',
      'ipfs://QmTest/../escape.png',
    ]) {
      expect(safeMediaUrl(bad), bad).toBe('');
    }
  });
  it('drops data:text/html, data:application, and active SVG data URIs', () => {
    expect(safeMediaUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(safeMediaUrl('data:application/javascript,alert(1)')).toBe('');
    expect(safeMediaUrl('data:image/svg+xml,' + encodeURIComponent('<svg><script>alert(1)</script></svg>'))).toBe('');
    expect(safeMediaUrl('data:image/svg+xml,' + encodeURIComponent('<svg xmlns:x="http://www.w3.org/1999/xhtml"><x:script>alert(1)</x:script></svg>'))).toBe('');
    expect(safeMediaUrl('data:image/svg+xml,' + encodeURIComponent('<svg><set attributeName="onbegin" to="alert(1)"/></svg>'))).toBe('');
    expect(safeMediaUrl('data:image/svg+xml,' + encodeURIComponent('<svg><style>body{display:none}</style></svg>'))).toBe('');
  });
  it('keeps https, ipfs, raster/video/audio data URIs, and inert inline SVGs', () => {
    expect(safeMediaUrl('https://gw/ipfs/Qm')).toBe('https://gw/ipfs/Qm');
    expect(safeMediaUrl('ipfs://QmHash/img.png')).toBe('ipfs://QmHash/img.png');
    expect(safeMediaUrl('data:image/png;base64,iVBOR')).toBe('data:image/png;base64,iVBOR');
    expect(safeMediaUrl('data:video/mp4;base64,AAA')).toBe('data:video/mp4;base64,AAA');
    const safeSvg = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h5v5z"/></svg>');
    expect(safeMediaUrl(safeSvg)).toBe(safeSvg);
  });
  it('empty in → empty out', () => { expect(safeMediaUrl('')).toBe(''); expect(safeMediaUrl(null)).toBe(''); });
});

describe('httpsUrlOnly & CSP frame-src', () => {
  it('accepts only https:// URLs', () => {
    expect(httpsUrlOnly('https://gw/ipfs/Qm/doc.pdf')).toBe('https://gw/ipfs/Qm/doc.pdf');
    expect(httpsUrlOnly('http://x/doc.pdf')).toBe('');
    expect(httpsUrlOnly('data:image/svg+xml,<svg/>')).toBe('');
  });
  it('locks down frame-src to none and form-action to self in index.html', () => {
    const html = readFileSync('src/index.html', 'utf8');
    expect(html).toContain("frame-src 'none'");
    expect(html).toContain("form-action 'self'");
    expect(html).not.toContain('frame-src https:');
  });
});

describe('parseHashDefaults — blocks beneficiary/operator spoofing and malformed encoding', () => {
  it('strips beneficiary, operator, and prototype keys while keeping benign fields', () => {
    window.location.hash = '#pay?projectId=7&amount=1&beneficiary=0x1111111111111111111111111111111111111111&operator=0x2222222222222222222222222222222222222222&__proto__=x&bad=%ZZ';
    const parsed = parseHashDefaults('pay');
    expect(parsed.projectId).toBe('7');
    expect(parsed.amount).toBe('1');
    expect(parsed.beneficiary).toBeUndefined();
    expect(parsed.operator).toBeUndefined();
    expect(Object.getPrototypeOf(parsed)).toBeNull();
    window.location.hash = '';
  });
});

describe('chart tooltip escapes project-controlled ERC-20 symbols', () => {
  it('renders malicious token and pair symbols as plain text, never injected DOM elements', () => {
    const wrap = document.createElement('div');
    document.body.appendChild(wrap);
    const now = 1_700_000_000;
    const sorted = [{ start: now - 86400, weight: 10n ** 18n, duration: 0, weightCutPercent: 0 }];
    const evilSym = '<iframe src="https://evil.example"></iframe><img src=x>';
    const evilPair = '<style>body{display:none}</style>';
    mountIssuancePriceChart(wrap, sorted, now, 1, evilSym, 1, 0.5, true, [], [], false, {
      reserves: [{ timestamp: now - 86400, tokenAmount: 100, pairAmount: 5 }],
      pairSym: evilPair,
    });
    wrap.getBoundingClientRect = () => ({ left: 0, width: 600, top: 0, right: 600, bottom: 200, height: 200 });
    wrap.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, bubbles: true }));
    expect(wrap._tip.querySelector('iframe')).toBeNull();
    expect(wrap._tip.querySelector('img')).toBeNull();
    expect(wrap._tip.querySelector('style')).toBeNull();
    expect(wrap._tip.textContent).toContain(evilSym);
    expect(wrap._tip.textContent).toContain(evilPair);
    wrap.remove();
  });
});

describe('httpUrlOnly — the PDF iframe gate (no data:/blob:/javascript: ever embeds)', () => {
  it('only http(s) passes', () => {
    expect(httpUrlOnly('https://gw/ipfs/Qm/doc.pdf')).toBe('https://gw/ipfs/Qm/doc.pdf');
    expect(httpUrlOnly('http://x/doc.pdf')).toBe('http://x/doc.pdf');
  });
  it('rejects data:/blob:/javascript: (the iframe XSS vectors)', () => {
    expect(httpUrlOnly('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(httpUrlOnly('javascript:alert(1)')).toBe('');
    expect(httpUrlOnly('blob:https://evil/x')).toBe('');
    expect(httpUrlOnly('ipfs://Qm')).toBe(''); // must be resolved to a gateway URL first
  });
});
