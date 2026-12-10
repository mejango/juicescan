import { beforeEach, describe, expect, it, vi } from 'vitest';

const payState = vi.hoisted(() => ({
  NATIVE: '0x000000000000000000000000000000000000eeee',
  ROUTER: '0x1111111111111111111111111111111111111111',
  TERMINAL: '0x2222222222222222222222222222222222222222',
  BENEFICIARY: '0x3333333333333333333333333333333333333333',
  execute: vi.fn(),
  preview: vi.fn(),
  prepare: vi.fn(),
  review: { closed: false, fail: vi.fn(), setRows() {}, close() {} },
  openReview: vi.fn(),
  readContract: vi.fn(),
}));

vi.mock('../src/component-base.js', () => ({
  el(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  },
  parseHashDefaults: () => ({ projectId: '7', chain: '1', amount: '1' }),
  discoverChains: (_projectId, callback) => callback([1]),
  createProjectAndChainInput: (_state, _onProject, onChain) => {
    const node = document.createElement('div');
    node.className = 'project-chain-input';
    node.addEventListener('click', () => onChain(8453));
    return node;
  },
  createComponentWrapper: title => {
    const wrapper = document.createElement('section');
    const body = document.createElement('div');
    wrapper.dataset.title = title;
    wrapper.appendChild(body);
    return { wrapper, body };
  },
  executeTransaction: payState.execute,
  openPendingReview: (pending) => { payState.openReview(pending); return payState.review; },
  payHoldScope: projectId => 'project-' + BigInt(projectId),
  getBeneficiaryAddress: () => payState.BENEFICIARY,
  getAccount: () => payState.BENEFICIARY,
  firstChainForNetwork: () => 1,
  createPublicClientForChain: () => ({ readContract: payState.readContract }),
  getChainTokens: () => [
    { address: payState.NATIVE, symbol: 'ETH', decimals: 18 },
    { address: '0x4444444444444444444444444444444444444444', symbol: 'USDC', decimals: 6 },
  ],
  parseAmount: value => BigInt(value) * 10n ** 18n,
  renderError: message => {
    const node = document.createElement('div');
    node.className = 'error-box';
    node.textContent = message;
    return node;
  },
  getAddress: (name) => name === 'JBRouterTerminalRegistry' ? payState.ROUTER : payState.TERMINAL,
  NATIVE_TOKEN: payState.NATIVE,
  erc20DecimalsAbi: [],
  truncAddr: value => value,
}));

vi.mock('../src/pay-preview.js', async (original) => ({
  payRouteIsBetter: (await original()).payRouteIsBetter,
  bestPayRoute: (await original()).bestPayRoute,
  computePayPreview: payState.preview,
  prepareCardPay: payState.prepare,
  formatTokenMinimum: (await original()).formatTokenMinimum,
  formatTokenCount: value => String(value),
  renderRoutingTag: () => Object.assign(document.createElement('span'), { className: 'pay-routing-tag' }),
  renderAmmSub: () => null,
}));

import { buildPayArgs, payRouteLabels, renderPayComponent, resolveBestPayRoute } from '../src/pay-component.js';

const { BENEFICIARY, NATIVE, ROUTER, TERMINAL } = payState;

function quote(received, reserved = 0n) {
  return { received, reserved, minReturnedTokens: received * 99n / 100n, metadata: '0xaa', unavailable: false };
}

describe('pay route trust boundary', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    payState.execute.mockReset();
    payState.review.fail.mockReset(); payState.openReview.mockReset();
    payState.prepare.mockReset();
    payState.readContract.mockReset().mockRejectedValue(new Error('no contexts'));
    payState.preview.mockReset().mockResolvedValue({ routing: 'amm', amm: null });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      font: '',
      measureText: text => ({ width: String(text).length * 8 }),
    });
  });

  it('clears a custom token across chains and waits for a new explicit selection', async () => {
    const custom = '0x5555555555555555555555555555555555555555';
    payState.readContract.mockResolvedValue([{ token: custom, decimals: 6 }]);
    const component = renderPayComponent();
    document.body.appendChild(component);
    const picker = () => component.querySelector('select.pay-currency-btn');
    await vi.waitFor(() => expect([...picker().options].some(o => o.value === custom)).toBe(true));
    picker().value = custom; picker().dispatchEvent(new Event('change'));
    const input = component.querySelector('.pay-amount-input');
    input.value = '5'; input.dispatchEvent(new Event('input'));
    component.querySelector('.project-chain-input').click();
    await vi.waitFor(() => expect(picker()?.selectedOptions[0].textContent).toBe('Choose token'));
    expect(component.querySelector('.pay-amount-input').value).toBe('');
    expect(component.querySelector('.pay-amount-input').disabled).toBe(true);
    expect(component.querySelector('.pay-btn').disabled).toBe(true);
    // The same contract address is available on the new chain, but the payer must choose it anew.
    picker().value = custom; picker().dispatchEvent(new Event('change'));
    expect(component.querySelector('.pay-amount-input').disabled).toBe(false);
    expect(component.querySelector('.pay-amount-input').value).toBe('');
    expect(payState.execute).not.toHaveBeenCalled();
  });

  it('selects the best verified route and prefers direct when quotes tie', async () => {
    payState.prepare.mockImplementation(({ terminal }) => Promise.resolve(
      terminal === ROUTER ? quote(100n, 50n) : quote(101n, 0n),
    ));
    await expect(resolveBestPayRoute({
      chainId: 1,
      projectId: '7',
      token: NATIVE,
      amount: 1n,
      beneficiary: BENEFICIARY,
    })).resolves.toMatchObject({ address: TERMINAL, contractName: 'JBMultiTerminal', viaRouter: false });

    payState.prepare.mockResolvedValue(quote(100n, 5n));
    await expect(resolveBestPayRoute({
      chainId: 1,
      projectId: '7',
      token: NATIVE,
      amount: 1n,
      beneficiary: BENEFICIARY,
    })).resolves.toMatchObject({ address: TERMINAL, viaRouter: false });
  });

  it('quotes only the candidates the project lists, and none when it lists neither', async () => {
    const request = { chainId: 1, projectId: '7', token: NATIVE, amount: 1n, beneficiary: BENEFICIARY };
    payState.prepare.mockImplementation(({ terminal }) => Promise.resolve(terminal === ROUTER ? quote(500n) : quote(100n)));
    payState.readContract.mockResolvedValue([TERMINAL]);
    await expect(resolveBestPayRoute(request)).resolves.toMatchObject({ address: TERMINAL, viaRouter: false });
    expect(payState.prepare).toHaveBeenCalledTimes(1);

    payState.prepare.mockClear();
    payState.readContract.mockResolvedValue(['0x5555555555555555555555555555555555555555']);
    await expect(resolveBestPayRoute(request)).resolves.toBeNull();
    expect(payState.prepare).not.toHaveBeenCalled();
  });

  it('breaks an equal preview by the larger guaranteed minimum', async () => {
    payState.prepare.mockImplementation(({ terminal }) => Promise.resolve(
      Object.assign(quote(900n), { minReturnedTokens: terminal === ROUTER ? 97n : 47n }),
    ));
    await expect(resolveBestPayRoute({
      chainId: 1, projectId: '7', token: NATIVE, amount: 1n, beneficiary: BENEFICIARY,
    })).resolves.toMatchObject({ address: ROUTER, viaRouter: true });
  });

  it('never converts unavailable, rejected, negative, or missing quotes into a zero slippage floor', async () => {
    payState.prepare.mockRejectedValue(new Error('RPC unavailable'));
    await expect(resolveBestPayRoute({
      chainId: 1, projectId: '7', token: NATIVE, amount: 1n, beneficiary: BENEFICIARY,
    })).resolves.toBeNull();

    // A known revert keeps its plain reason, still with no route to send.
    payState.prepare.mockResolvedValue({ received: null, reserved: null, unavailable: true, explained: true, reason: 'This project is not accepting payments right now.' });
    await expect(resolveBestPayRoute({
      chainId: 1, projectId: '7', token: NATIVE, amount: 1n, beneficiary: BENEFICIARY,
    })).resolves.toEqual({ unavailable: true, reason: 'This project is not accepting payments right now.' });

    payState.prepare.mockResolvedValue({ received: -1n, reserved: 0n, unavailable: false });
    await expect(resolveBestPayRoute({
      chainId: 1, projectId: '7', token: NATIVE, amount: 1n, beneficiary: BENEFICIARY,
    })).resolves.toBeNull();
    expect(() => buildPayArgs({
      chainId: 1, projectId: '7', token: NATIVE, amount: 1n, beneficiary: BENEFICIARY, route: null,
    })).toThrow(/live pay preview/i);
  });

  it('re-resolves immediately before submit and sends only the reviewed route and slippage floor', async () => {
    payState.prepare.mockImplementation(({ terminal }) => Promise.resolve(
      terminal === TERMINAL ? quote(120n, 3n) : quote(100n, 1n),
    ));
    payState.preview.mockReturnValue(new Promise(() => {})); // a stalled display-only read never holds up the payment
    const component = renderPayComponent();
    document.body.appendChild(component);

    component.querySelector('.pay-btn').click();
    await vi.waitFor(() => expect(payState.execute).toHaveBeenCalledOnce());
    const request = payState.execute.mock.calls[0][0];
    expect(request).toMatchObject({
      chainId: 1,
      address: TERMINAL,
      contractName: 'JBMultiTerminal',
      functionName: 'pay',
      value: 10n ** 18n,
      tokenAddr: null,
      spenderAddr: null,
    });
    expect(request.args).toEqual([7n, NATIVE, 10n ** 18n, BENEFICIARY, 118n, '', '0xaa']);
  });

  it('shows a simulated issuance minimum in the standalone pay form and its reviewed payment', async () => {
    const full = 100n * 10n ** 18n;
    payState.prepare.mockResolvedValue({ ...quote(0n), simulatedTokenCount: full, minReturnedTokens: full, minimumBasis: 'issuance' });
    const component = renderPayComponent();
    document.body.appendChild(component);
    const amount = component.querySelector('.pay-amount-input');
    amount.value = '2'; amount.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(component.querySelector('.pay-you-get').textContent).toContain('get: 100 tokens'));
    component.querySelector('.pay-btn').click();
    await vi.waitFor(() => expect(payState.execute).toHaveBeenCalledOnce());
    const tx = payState.execute.mock.calls[0][0];
    expect(tx.args[4]).toBe(full);
    expect(tx.confirmSummary.rows).toContainEqual(['You get', '100 tokens']);
    expect(tx.confirmSummary.rows.some(([label]) => label === 'Minimum')).toBe(false);
  });

  it('reads the routing tag for the prepared metadata, and shows none when that read fails', async () => {
    const opts = { chainId: 1, projectId: '7', token: NATIVE, amount: 1n, beneficiary: BENEFICIARY };
    const route = { address: TERMINAL, preview: quote(120n, 3n) };
    await expect(payRouteLabels(opts, route)).resolves.toEqual({ routing: 'amm', amm: null });
    expect(payState.preview).toHaveBeenCalledWith(expect.objectContaining({ terminal: TERMINAL, metadata: '0xaa' }));
    payState.preview.mockRejectedValue(new Error('RPC unavailable'));
    await expect(payRouteLabels(opts, route)).resolves.toBeNull();
  });

  it('drops a routing tag read for other metadata when the payment is prepared again', async () => {
    payState.prepare.mockResolvedValue(quote(120n));
    const component = renderPayComponent();
    document.body.appendChild(component);
    const amount = component.querySelector('.pay-amount-input');
    amount.value = '2'; amount.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(component.querySelector('.pay-routing-tag')).toBeTruthy());
    payState.prepare.mockResolvedValue({ ...quote(120n), metadata: '0xbb' });
    payState.execute.mockImplementation(tx => tx.onStatus('Confirm in your wallet.'));
    component.querySelector('.pay-btn').click();
    await vi.waitFor(() => expect(payState.execute).toHaveBeenCalledOnce());
    expect(payState.execute.mock.calls[0][0].args[6]).toBe('0xbb');
    expect(component.querySelector('.pay-routing-tag')).toBeFalsy();
  });

  it('pays at once when Pay is pressed while the preview is still loading', async () => {
    payState.prepare.mockResolvedValue(quote(120n));
    payState.preview.mockReturnValue(new Promise(() => {})); // the preview's routing read never finishes
    const component = renderPayComponent();
    document.body.appendChild(component);
    const amount = component.querySelector('.pay-amount-input');
    amount.value = '2'; amount.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(payState.preview).toHaveBeenCalled());
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    component.querySelector('.pay-btn').click();
    // The review opens at the click, before the route is prepared, with the rows the form knows and the rest pending.
    expect(payState.openReview).toHaveBeenCalledOnce();
    expect(payState.openReview.mock.calls[0][0].rows).toEqual([['Paying', '2 ETH'], ['You get', null], ['Minimum', null], ['To', payState.BENEFICIARY]]);
    expect(payState.execute).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(payState.execute).toHaveBeenCalledOnce());
    expect(alert).not.toHaveBeenCalled();
    expect(payState.execute.mock.calls[0][0].args[2]).toBe(2n * 10n ** 18n);
    expect(payState.execute.mock.calls[0][0].confirmSession).toBe(payState.review);
  });

  it('leaves the confirming phase when receipt tracking gives up', async () => {
    payState.prepare.mockResolvedValue(quote(120n));
    payState.execute.mockImplementation(tx => tx.onStatus('Transaction submitted; confirmation tracking is temporarily unavailable.', 'pending', { phase: 'receipt', hash: '0x' + 'ab'.repeat(32), chainId: 1, trackingError: true }));
    const component = renderPayComponent();
    document.body.appendChild(component);
    component.querySelector('.pay-btn').click();
    await vi.waitFor(() => expect(payState.execute).toHaveBeenCalledOnce());
    expect(component.textContent).toContain('confirmation tracking is temporarily unavailable');
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    component.querySelector('.pay-btn').click();
    await vi.waitFor(() => expect(payState.execute).toHaveBeenCalledTimes(2));
    expect(alert).not.toHaveBeenCalled();
  });

  it('sends nothing when the amount changes while the route is prepared', async () => {
    const pending = [];
    payState.prepare.mockImplementation(() => new Promise(resolve => pending.push(() => resolve(quote(120n)))));
    const component = renderPayComponent();
    document.body.appendChild(component);
    component.querySelector('.pay-btn').click();
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
    const amount = [...component.querySelectorAll('input')].find(input => input.value === '1');
    amount.value = '2'; amount.dispatchEvent(new Event('input', { bubbles: true }));
    pending.splice(0).forEach(finish => finish());
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(payState.execute).not.toHaveBeenCalled();
    expect(component.textContent).toContain('The payment details changed. Review and try again.');
    expect(payState.review.fail).toHaveBeenCalledWith('The payment details changed. Review and try again.');
    // Let the new amount's scheduled preview run inside this test.
    await new Promise(resolve => setTimeout(resolve, 450));
  });
});
