import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, erc20Abi, getAddress as checksum } from 'viem';
import { getABI, getAddress } from '../src/abi-registry.js';
import { usdcByChain } from '../src/chain.js';
import { confirmedProjectPayment } from '../src/project-pay-receipt.js';

const CHAIN = 1;
const TERMINAL = getAddress('JBMultiTerminal', CHAIN);
const REGISTRY = getAddress('JBRouterTerminalRegistry', CHAIN);
const ROUTER = getAddress('JBRouterTerminal', CHAIN);
const CONTROLLER = getAddress('JBController', CHAIN);
const STORE = getAddress('JBTokens', CHAIN);
const BUYBACK = getAddress('JBBuybackHook', CHAIN);
const OLD_BUYBACK = getAddress('JBBuybackHook_deprecated', CHAIN);
const USDC = usdcByChain()[CHAIN];

const addr = (byte) => '0x' + byte.repeat(20);
const PAYER = addr('a1');
const OTHER = addr('b2');
const SHOP = addr('c3');
const PROJECT_TOKEN = addr('d4');
const TOKEN = addr('e5');
const FAKE = addr('f6');
const ZERO = addr('00');
const NATIVE = '0x000000000000000000000000000000000000EEEe';
const HASH = '0x' + '12'.repeat(32);
const OTHER_HASH = '0x' + '34'.repeat(32);
const BLOCK = '0x' + '56'.repeat(32);
const OTHER_BLOCK = '0x' + '78'.repeat(32);
const META = '0xfeedbeef';

// Raw logs encoded with the generated contract ABIs, independently of the decoder's event subsets.
function log(contract, name, args, address) {
  const abi = contract === 'ERC20' ? erc20Abi : getABI(contract, CHAIN);
  const item = abi.find((entry) => entry.type === 'event' && entry.name === name);
  if (!item) throw new Error('Missing local ABI event ' + contract + '.' + name);
  const plain = item.inputs.filter((input) => !input.indexed);
  return { address, topics: encodeEventTopics({ abi: [item], eventName: name, args }),
    data: encodeAbiParameters(plain, plain.map((input) => args[input.name])) };
}

const amountOf = (value, token = NATIVE) => ({ token, decimals: 18, currency: 1, value });
const pay = (over = {}, address = TERMINAL) => log('JBMultiTerminal', 'Pay', { rulesetId: 9n, rulesetCycleNumber: 1n,
  projectId: 7n, payer: PAYER, beneficiary: PAYER, amount: 1000n, newlyIssuedTokenCount: 500n, memo: 'hi',
  metadata: META, caller: PAYER, ...over }, address);
// The terminal's record that `hook` returned; `context` overrides the payment it restates.
const hooked = (hook, context = {}, over = {}, address = TERMINAL) => log('JBMultiTerminal', 'HookAfterRecordPay', {
  hook, specificationAmount: 0n, caller: PAYER, ...over,
  context: { payer: PAYER, projectId: 7n, rulesetId: 9n, amount: amountOf(1000n), forwardedAmount: amountOf(0n),
    weight: 1n, newlyIssuedTokenCount: 500n, beneficiary: PAYER, hookMetadata: '0x', payerMetadata: META, ...context },
}, address);
const nft = (tokenId, tierId, over = {}, address = SHOP) => log('JB721TiersHook', 'Mint',
  { tokenId, tierId, beneficiary: PAYER, totalAmountPaid: 1000n, caller: TERMINAL, ...over }, address);
const nftTransfer = (tokenId, to = PAYER) => log('JB721TiersHook', 'Transfer', { from: ZERO, to, tokenId }, SHOP);
const credits = (name, amount, over = {}, address = SHOP) => log('JB721TiersHook', name,
  { amount, newTotalCredits: 900n, account: PAYER, caller: TERMINAL, ...over }, address);
const mintTokens = (over = {}, address = CONTROLLER) => log('JBController', 'MintTokens', { beneficiary: PAYER,
  projectId: 7n, tokenCount: 0n, beneficiaryTokenCount: 0n, memo: '', reservedPercent: 1000n, caller: BUYBACK, ...over }, address);
const stored = (count, over = {}) => log('JBTokens', 'Mint',
  { holder: PAYER, projectId: 7n, count, tokensWereClaimed: true, caller: CONTROLLER, ...over }, STORE);
const swap = (amountReceived, address = BUYBACK) => log('JBBuybackHook', 'Swap',
  { projectId: 7n, amountToSwapWith: 900n, poolId: '0x' + 'ab'.repeat(32), amountReceived, caller: TERMINAL }, address);
const leftover = (tokenCount) => log('JBBuybackHook', 'Mint', { projectId: 7n, leftoverAmount: 100n, tokenCount, caller: TERMINAL }, BUYBACK);
const transfer = (token, from, to, value) => log('ERC20', 'Transfer', { from, to, value }, token);
const noise = () => transfer(FAKE, OTHER, OTHER, 1n);

const context = (over = {}) => ({ chainId: CHAIN, hash: HASH, projectId: 7n, payer: PAYER, beneficiary: PAYER,
  terminal: TERMINAL, token: NATIVE, amount: 1000n, metadata: META, shopHook: SHOP, ...over });
const receipt = (logs, over = {}) => ({ status: 'success', from: PAYER, to: TERMINAL, transactionHash: HASH, logs, ...over });
const run = (logs, contextOver, receiptOver) => confirmedProjectPayment(receipt(logs, receiptOver), context(contextOver));
const proven = (over = {}) => ({ paidAmount: 1000n, tokenCount: 500n, tiers: [], credit: 0n, beneficiary: checksum(PAYER), ...over });

// A payment through the registry: the router is the terminal's payer and caller.
const viaRouter = { payer: ROUTER, caller: ROUTER };
const routedTo = { to: REGISTRY };
const buybackHooked = (context = {}) => hooked(BUYBACK, { newlyIssuedTokenCount: 0n, ...context });

describe('confirmedProjectPayment identity', () => {
  it('uses registry addresses that exist on the test chain', () => {
    for (const address of [TERMINAL, REGISTRY, ROUTER, CONTROLLER, STORE, BUYBACK, OLD_BUYBACK, USDC]) expect(address).toMatch(/^0x[0-9a-f]{40}$/i);
  });

  it('proves a direct native payment from its Pay event', () => {
    expect(run([noise(), pay(), noise()])).toEqual(proven());
  });

  it('accepts consistent optional log fields and reads a frozen receipt without changing it', () => {
    const logs = [noise(), pay()].map((entry, i) => Object.freeze({ ...entry, topics: Object.freeze(entry.topics),
      transactionHash: HASH.toUpperCase().replace('0X', '0x'), blockHash: BLOCK, logIndex: 40 + i, removed: false }));
    const frozen = Object.freeze(receipt(Object.freeze(logs), { blockHash: BLOCK, chainId: '0x1' }));
    const before = JSON.stringify(frozen);
    expect(confirmedProjectPayment(frozen, Object.freeze(context()))).toEqual(proven());
    expect(JSON.stringify(frozen)).toBe(before);
  });

  it('reports a genuine zero issuance as zero', () => {
    expect(run([pay({ newlyIssuedTokenCount: 0n })])).toEqual(proven({ tokenCount: 0n }));
  });

  it('names a beneficiary other than the payer', () => {
    expect(run([pay({ beneficiary: OTHER })], { beneficiary: OTHER })).toEqual(proven({ beneficiary: checksum(OTHER) }));
  });

  it('matches addresses, hashes and metadata regardless of letter case', () => {
    expect(run([pay()], { payer: checksum(PAYER), terminal: checksum(TERMINAL), metadata: META.toUpperCase().replace('0X', '0x') },
      { from: checksum(PAYER), to: checksum(TERMINAL) })).toEqual(proven());
  });

  it.each([
    ['a reverted receipt', [pay()], {}, { status: 'reverted' }],
    ['a receipt without logs', undefined, {}, {}],
    ['another transaction hash', [pay()], {}, { transactionHash: OTHER_HASH }],
    ['a malformed reviewed hash', [pay()], { hash: '0x12' }, { transactionHash: '0x12' }],
    ['a receipt from another chain', [pay()], {}, { chainId: 10 }],
    ['a chain the registry does not know', [pay()], { chainId: 999 }, {}],
    ['another sender', [pay()], {}, { from: OTHER }],
    ['another destination', [pay()], {}, { to: OTHER }],
    ['a contract creation', [pay()], {}, { to: null }],
    ['an unknown forwarding target', [pay()], { terminal: OTHER }, { to: OTHER }],
    ['a malformed reviewed address', [pay()], { beneficiary: '0x123' }, {}],
    ['malformed reviewed metadata', [pay()], { metadata: 'feedbeef' }, {}],
    ['success without a Pay event', [noise()], {}, {}],
    ['a third-party Pay with the same topic', [pay({}, FAKE)], {}, {}],
    ['a Pay for another project', [pay({ projectId: 8n })], {}, {}],
    ['a Pay for another beneficiary', [pay({ beneficiary: OTHER })], {}, {}],
    ['a Pay with other metadata', [pay({ metadata: '0x1234' })], {}, {}],
    ['a Pay from another payer', [pay({ payer: OTHER })], {}, {}],
    ['a Pay from another caller', [pay({ caller: OTHER })], {}, {}],
    ['a Pay from another payer and caller', [pay({ payer: OTHER, caller: OTHER })], {}, {}],
    ['a removed Pay log', [{ ...pay(), removed: true }], {}, {}],
    ['a removed unrelated log', [pay(), { ...noise(), removed: true }], {}, {}],
    ['a log from another transaction', [{ ...pay(), transactionHash: OTHER_HASH }], {}, {}],
    ['a log from another block', [{ ...pay(), blockHash: OTHER_BLOCK }], {}, { blockHash: BLOCK }],
    ['logs from two blocks', [{ ...noise(), blockHash: BLOCK }, { ...pay(), blockHash: OTHER_BLOCK }], {}, {}],
    ['logs out of order', [{ ...noise(), logIndex: 5 }, { ...pay(), logIndex: 4 }], {}, {}],
    ['a repeated log index', [{ ...noise(), logIndex: 5 }, { ...pay(), logIndex: 5 }], {}, {}],
    ['a truncated Pay event', [{ ...pay(), data: '0x' }], {}, {}],
    ['a truncated Pay for another project', [pay(), { ...pay({ projectId: 8n }), data: '0x' }], {}, {}],
    ['a log with a malformed emitter', [pay(), { ...noise(), address: '0x123' }], {}, {}],
  ])('returns null for %s', (_name, logs, contextOver, receiptOver) => {
    expect(run(logs, contextOver, receiptOver)).toBeNull();
  });

  it('returns null for a missing receipt or context', () => {
    expect(confirmedProjectPayment(null, context())).toBeNull();
    expect(confirmedProjectPayment(receipt([pay()]), null)).toBeNull();
  });
});

describe('confirmedProjectPayment paid amount', () => {
  it('omits a direct native amount the Pay event does not restate', () => {
    expect(run([pay()], { amount: 999n })).toEqual(proven({ paidAmount: null }));
  });

  it('proves a direct ERC-20 amount from one Transfer the terminal received in full', () => {
    expect(run([transfer(USDC, PAYER, TERMINAL, 1000n), pay()], { token: USDC })).toEqual(proven());
  });

  it.each([
    ['there is no Transfer', [pay()]],
    ['a same-topic Transfer comes from another contract', [transfer(FAKE, PAYER, TERMINAL, 1000n), pay()]],
    ['the Transfer is for another amount', [transfer(USDC, PAYER, TERMINAL, 900n), pay()]],
    ['the terminal received less than was sent', [transfer(USDC, PAYER, TERMINAL, 1000n), pay({ amount: 990n })]],
    ['the payer sent the token twice', [transfer(USDC, PAYER, TERMINAL, 1000n), transfer(USDC, PAYER, OTHER, 1n), pay()]],
    ['the Transfer went elsewhere', [transfer(USDC, PAYER, OTHER, 1000n), pay()]],
    ['part was refunded', [transfer(USDC, PAYER, TERMINAL, 1000n), pay(), transfer(USDC, TERMINAL, PAYER, 1n)]],
  ])('omits a direct ERC-20 amount when %s', (_name, logs) => {
    expect(run(logs, { token: USDC })).toEqual(proven({ paidAmount: null }));
  });

  it('fails closed on a malformed Transfer from the paid token', () => {
    expect(run([{ ...transfer(USDC, PAYER, TERMINAL, 1000n), data: '0x' }, pay()], { token: USDC })).toBeNull();
  });

  it('withholds the input debit of an unknown direct ERC-20 even when it emits a matching transfer', () => {
    expect(run([transfer(TOKEN, PAYER, TERMINAL, 1000n), pay()], { token: TOKEN })).toEqual(proven({ paidAmount: null }));
  });

  it('reports the verified destination asset when routed input spending cannot be determined', () => {
    const destination = { token: USDC, decimals: 6, currency: 2, value: 1000n };
    const logs = [pay(viaRouter), hooked(SHOP, { payer: ROUTER, amount: destination }, { caller: ROUTER })];
    expect(run(logs, { terminal: REGISTRY }, routedTo)).toEqual(proven({ paidAmount: null,
      delivered: { token: checksum(USDC), decimals: 6, amount: 1000n } }));
    logs.push(hooked(FAKE, { payer: ROUTER, amount: { ...destination, decimals: 18 } }, { caller: ROUTER }));
    const ambiguous = run(logs, { terminal: REGISTRY }, routedTo);
    expect(ambiguous?.delivered).toBeUndefined();
    expect(ambiguous?.tokenCount).toBeNull();
  });

  it('proves a routed payment and omits its native input', () => {
    expect(run([pay(viaRouter)], { terminal: REGISTRY }, routedTo)).toEqual(proven({ paidAmount: null }));
    expect(run([pay(viaRouter)], { terminal: ROUTER }, { to: ROUTER })).toEqual(proven({ paidAmount: null }));
  });

  it('proves a routed USDC input from the one Transfer to the submitted registry', () => {
    const logs = [transfer(USDC, PAYER, REGISTRY, 5000000n), transfer(USDC, REGISTRY, ROUTER, 5000000n), pay({ ...viaRouter, amount: 2n })];
    expect(run(logs, { terminal: REGISTRY, token: USDC, amount: 5000000n }, routedTo)).toEqual(proven({ paidAmount: 5000000n }));
  });

  it('subtracts a single verified input refund from the payer’s routed ERC-20 debit', () => {
    const intent = { terminal: REGISTRY, token: USDC, amount: 5000000n };
    const debit = transfer(USDC, PAYER, REGISTRY, intent.amount), refund = transfer(USDC, ROUTER, PAYER, 100n);
    const finalPay = pay({ ...viaRouter, amount: 2n });
    expect(run([debit, refund, finalPay], intent, routedTo)).toEqual(proven({ paidAmount: 4999900n }));
    for (const ambiguous of [
      [refund, debit], [debit, refund, refund], [debit, transfer(USDC, FAKE, PAYER, 100n)],
      [debit, transfer(USDC, ROUTER, PAYER, 5000001n)], [debit, refund, transfer(USDC, ZERO, PAYER, 100n)],
    ]) expect(run([...ambiguous, finalPay], intent, routedTo)?.paidAmount).toBeNull();
    expect(run([debit, refund, finalPay], { ...intent, projectToken: USDC }, routedTo)?.paidAmount).toBeNull();
    expect(run([transfer(TOKEN, PAYER, REGISTRY, intent.amount), finalPay], { ...intent, token: TOKEN }, routedTo)?.paidAmount).toBeNull();
  });

  it.each([
    ['the wallet as the terminal payer', pay()],
    ['an unknown forwarder as payer and caller', pay({ payer: OTHER, caller: OTHER })],
    ['a router that only paid, without calling', pay({ payer: ROUTER, caller: OTHER })],
    ['a non-canonical terminal', pay(viaRouter, FAKE)],
  ])('returns null for a routed payment with %s', (_name, entry) => {
    expect(run([entry], { terminal: REGISTRY }, routedTo)).toBeNull();
  });

  it('does not accept a router-paid Pay for a payment sent straight to the terminal', () => {
    expect(run([pay(viaRouter)])).toBeNull();
  });
});

describe('confirmedProjectPayment shop outcome', () => {
  it('counts each item the authenticated collection minted, and the credit it added', () => {
    const logs = [pay(), nftTransfer(3000001n), nft(3000001n, 3n), nftTransfer(5000001n), nft(5000001n, 5n),
      nftTransfer(3000002n), nft(3000002n, 3n), credits('AddPayCredits', 40n), hooked(SHOP)];
    expect(run(logs)).toEqual(proven({ tiers: [{ id: 3, qty: 2 }, { id: 5, qty: 1 }], credit: 40n }));
  });

  it('reports spent credits as no earned credit', () => {
    expect(run([pay(), nft(3000001n, 3n), credits('UsePayCredits', 25n), hooked(SHOP)]))
      .toEqual(proven({ tiers: [{ id: 3, qty: 1 }], credit: 0n }));
  });

  it('attributes a purchase and its credit to a beneficiary other than the payer', () => {
    const logs = [pay({ beneficiary: OTHER }), nft(3000001n, 3n, { beneficiary: OTHER }),
      credits('AddPayCredits', 7n, { account: OTHER }), hooked(SHOP, { beneficiary: OTHER })];
    expect(run(logs, { beneficiary: OTHER })).toEqual(proven({ tiers: [{ id: 3, qty: 1 }], credit: 7n, beneficiary: checksum(OTHER) }));
  });

  it('withholds interleaved hook outcomes when another payment invokes the same hook for the same beneficiary', () => {
    const logs = [pay(), pay({ projectId: 8n, payer: SHOP, caller: SHOP }),
      nft(1n, 3n), credits('AddPayCredits', 40n),
      hooked(SHOP, { projectId: 8n, payer: SHOP }, { caller: SHOP }), hooked(SHOP)];
    expect(run(logs)).toEqual(proven({ tokenCount: null }));
  });

  it.each([
    ['a third-party contract emitting the same events', [pay(), nft(1n, 3n, {}, FAKE), credits('AddPayCredits', 40n, {}, FAKE), hooked(SHOP)]],
    ['events after the collection returned', [pay(), hooked(SHOP), nft(1n, 3n), credits('AddPayCredits', 40n)]],
    ['events before the payment', [nft(1n, 3n), credits('AddPayCredits', 40n), pay(), hooked(SHOP)]],
    ['events with no hook record', [pay(), nft(1n, 3n), credits('AddPayCredits', 40n)]],
    ['a hook record for another project', [pay(), nft(1n, 3n), hooked(SHOP, { projectId: 8n })]],
    ['a hook record from a counterfeit terminal', [pay(), nft(1n, 3n), hooked(SHOP, {}, {}, FAKE)]],
    ['an owner mint and a bare ERC-721 Transfer', [pay(), nft(1n, 3n, { caller: OTHER }), nftTransfer(2n), hooked(SHOP)]],
    ['a mint and credits for another account', [pay(), nft(1n, 3n, { beneficiary: OTHER }), credits('AddPayCredits', 40n, { account: OTHER }), hooked(SHOP)]],
    ['credits recorded by another caller', [pay(), credits('AddPayCredits', 40n, { caller: OTHER }), hooked(SHOP)]],
    ['the collection recorded twice', [pay(), nft(1n, 3n), hooked(SHOP), nft(2n, 3n), hooked(SHOP)]],
  ])('never attributes %s', (_name, logs) => {
    expect(run(logs)).toEqual(proven());
  });

  it('reads no shop outcome from a collection that was not reviewed, and then cannot settle tokens', () => {
    expect(run([pay(), nft(1n, 3n), hooked(SHOP)], { shopHook: null })).toEqual(proven({ tokenCount: null }));
    expect(run([pay(), nft(1n, 3n, {}, FAKE), hooked(FAKE)])).toEqual(proven({ tokenCount: null }));
  });

  it('keeps the shop outcome and omits tokens when an unknown hook also ran', () => {
    expect(run([pay(), nft(1n, 3n), hooked(SHOP), hooked(FAKE)])).toEqual(proven({ tokenCount: null, tiers: [{ id: 3, qty: 1 }] }));
  });

  it.each([
    ['a hook record for another amount', [pay(), hooked(SHOP, { amount: amountOf(999n) })]],
    ['a hook record in another token', [pay(), hooked(SHOP, { amount: amountOf(1000n, TOKEN) })]],
    ['a hook record for another payer', [pay(), hooked(SHOP, { payer: OTHER })]],
    ['a hook record for another beneficiary', [pay(), hooked(SHOP, { beneficiary: OTHER })]],
    ['a hook record for another ruleset', [pay(), hooked(SHOP, { rulesetId: 10n })]],
    ['a hook record for other payer metadata', [pay(), hooked(SHOP, { payerMetadata: '0x1234' })]],
    ['a hook record for another issuance', [pay(), hooked(SHOP, { newlyIssuedTokenCount: 1n })]],
    ['a hook record from another caller', [pay(), hooked(SHOP, {}, { caller: OTHER })]],
    ['events closed by a hook record that precedes the payment', [nft(1n, 3n), hooked(SHOP), pay()]],
    ['a truncated hook record', [pay(), { ...hooked(SHOP), data: '0x' }]],
    ['a tier outside the unsigned 16-bit range', [pay(), nft(1n, 65536n), hooked(SHOP)]],
    ['a zero tier ID', [pay(), nft(1n, 0n), hooked(SHOP)]],
    ['an item minted twice', [pay(), nft(1n, 3n), nft(1n, 3n), hooked(SHOP)]],
    ['a truncated shop event', [pay(), { ...nft(1n, 3n), data: '0x' }, hooked(SHOP)]],
  ])('fails closed on %s', (_name, logs) => {
    expect(run(logs)).toBeNull();
  });
});

describe('confirmedProjectPayment token count', () => {
  it('counts claimed direct issuance once, not again from the controller, store and ERC-20 mint', () => {
    const logs = [transfer(PROJECT_TOKEN, ZERO, PAYER, 500n), stored(500n),
      mintTokens({ caller: TERMINAL, tokenCount: 600n, beneficiaryTokenCount: 500n }), pay()];
    expect(run(logs, { projectToken: PROJECT_TOKEN })).toEqual(proven());
    expect(run(logs)).toEqual(proven());
  });

  it('adds a buyback remint after the reserved percent, never the swap or the gross mint', () => {
    const logs = [pay({ newlyIssuedTokenCount: 0n }), swap(300n), transfer(PROJECT_TOKEN, BUYBACK, ZERO, 300n), leftover(100n),
      transfer(PROJECT_TOKEN, ZERO, PAYER, 360n), stored(360n), mintTokens({ tokenCount: 400n, beneficiaryTokenCount: 360n }), buybackHooked()];
    expect(run(logs, { projectToken: PROJECT_TOKEN })).toEqual(proven({ tokenCount: 360n }));
  });

  it('adds direct issuance to a leftover-only buyback mint for a project without an ERC-20', () => {
    const logs = [pay({ newlyIssuedTokenCount: 10n }), leftover(100n), stored(90n, { tokensWereClaimed: false }),
      mintTokens({ tokenCount: 100n, beneficiaryTokenCount: 90n }), buybackHooked({ newlyIssuedTokenCount: 10n })];
    expect(run(logs)).toEqual(proven({ tokenCount: 100n }));
  });

  it('recognizes a retired buyback hook generation', () => {
    const logs = [pay({ newlyIssuedTokenCount: 0n }), swap(0n, OLD_BUYBACK), stored(90n),
      mintTokens({ caller: OLD_BUYBACK, beneficiaryTokenCount: 90n }), hooked(OLD_BUYBACK, { newlyIssuedTokenCount: 0n })];
    expect(run(logs)).toEqual(proven({ tokenCount: 90n }));
  });

  const skipSplits = [pay({ newlyIssuedTokenCount: 0n }), swap(300n), leftover(50n), transfer(PROJECT_TOKEN, BUYBACK, PAYER, 300n),
    transfer(PROJECT_TOKEN, ZERO, PAYER, 45n), stored(45n), mintTokens({ tokenCount: 50n, beneficiaryTokenCount: 45n })];

  it('adds existing tokens a skip-splits buyback sent from the hook, authenticated by the project token', () => {
    const logs = [...skipSplits, transfer(FAKE, BUYBACK, PAYER, 999n), buybackHooked()];
    expect(run(logs, { projectToken: PROJECT_TOKEN })).toEqual(proven({ tokenCount: 345n }));
  });

  it('omits the count when a swap filled and the project token is not identified', () => {
    expect(run([...skipSplits, buybackHooked()])).toEqual(proven({ tokenCount: null }));
    expect(run([...skipSplits, buybackHooked()], { projectToken: ZERO })).toEqual(proven({ tokenCount: null }));
  });

  it.each([
    ['the beneficiary also sent project tokens away', [...skipSplits, transfer(PROJECT_TOKEN, PAYER, OTHER, 5n), buybackHooked()]],
    ['the beneficiary received project tokens from elsewhere', [...skipSplits, buybackHooked(), transfer(PROJECT_TOKEN, OTHER, PAYER, 5n)]],
    ['the hook sent tokens twice', [...skipSplits, transfer(PROJECT_TOKEN, BUYBACK, PAYER, 1n), buybackHooked()]],
    ['the hook minted twice', [...skipSplits, transfer(PROJECT_TOKEN, ZERO, PAYER, 5n), stored(5n), mintTokens({ beneficiaryTokenCount: 5n }), buybackHooked()]],
    ['the hook swapped twice', [...skipSplits, swap(0n), buybackHooked()]],
    ['a buyback ran twice', [...skipSplits, buybackHooked(), buybackHooked()]],
    ['the mint was recorded after the hook returned', [pay({ newlyIssuedTokenCount: 0n }), buybackHooked(),
      transfer(PROJECT_TOKEN, ZERO, PAYER, 45n), stored(45n), mintTokens({ beneficiaryTokenCount: 45n })]],
  ])('omits the count when %s', (_name, logs) => {
    expect(run(logs, { projectToken: PROJECT_TOKEN })).toEqual(proven({ tokenCount: null }));
  });

  it('omits the count when the window mints through a controller the registry does not know', () => {
    const logs = [pay({ newlyIssuedTokenCount: 0n }), stored(90n, { tokensWereClaimed: false }),
      mintTokens({ beneficiaryTokenCount: 90n }, FAKE), buybackHooked()];
    expect(run(logs)).toEqual(proven({ tokenCount: null }));
  });

  it('ignores buyback mints for another caller, project or beneficiary', () => {
    const logs = [pay({ newlyIssuedTokenCount: 0n }), mintTokens({ beneficiaryTokenCount: 11n, caller: OTHER }),
      mintTokens({ beneficiaryTokenCount: 12n, projectId: 8n }), mintTokens({ beneficiaryTokenCount: 13n, beneficiary: OTHER }),
      stored(13n, { holder: OTHER }), buybackHooked()];
    expect(run(logs)).toEqual(proven({ tokenCount: 0n }));
  });

  it('fails closed on a truncated controller mint in the buyback window', () => {
    expect(run([pay({ newlyIssuedTokenCount: 0n }), { ...mintTokens(), data: '0x' }, buybackHooked()])).toBeNull();
  });

  it('settles a shop purchase with credits and a buyback in one routed payment', () => {
    const paid = { ...viaRouter, newlyIssuedTokenCount: 0n, amount: 2n };
    const restated = { payer: ROUTER, newlyIssuedTokenCount: 0n, amount: amountOf(2n) };
    const logs = [transfer(USDC, PAYER, REGISTRY, 5000000n), pay(paid),
      nft(3000001n, 3n), credits('AddPayCredits', 40n), hooked(SHOP, restated, { caller: ROUTER }),
      swap(300n), transfer(PROJECT_TOKEN, BUYBACK, ZERO, 300n), transfer(PROJECT_TOKEN, ZERO, PAYER, 270n), stored(270n),
      mintTokens({ tokenCount: 300n, beneficiaryTokenCount: 270n }), hooked(BUYBACK, restated, { caller: ROUTER })];
    expect(run(logs, { terminal: REGISTRY, token: USDC, amount: 5000000n, projectToken: PROJECT_TOKEN }, routedTo))
      .toEqual(proven({ paidAmount: 5000000n, tokenCount: 270n, tiers: [{ id: 3, qty: 1 }], credit: 40n }));
  });
});

describe('confirmedProjectPayment payment legs', () => {
  it('tolerates legs that pay other projects', () => {
    const logs = [pay({ projectId: 8n, beneficiary: OTHER }), hooked(FAKE, { projectId: 8n }), pay(), nft(1n, 3n), hooked(SHOP),
      pay({ projectId: 9n, payer: OTHER, caller: OTHER })];
    expect(run(logs)).toEqual(proven({ tiers: [{ id: 3, qty: 1 }] }));
  });

  it('keeps the paid amount and omits outcomes when another leg paid the same project', () => {
    const logs = [pay(), nft(1n, 3n), pay({ payer: SHOP, caller: SHOP, beneficiary: OTHER }), hooked(SHOP)];
    expect(run(logs)).toEqual(proven({ tokenCount: null }));
  });

  it('omits every detail when two legs match the reviewed payment', () => {
    expect(run([pay(), pay({ amount: 5n }), nft(1n, 3n), hooked(SHOP)])).toEqual(proven({ paidAmount: null, tokenCount: null }));
  });
});
