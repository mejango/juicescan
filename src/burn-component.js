// src/burn-component.js
// Burn Tokens component
// Flow: Project ID -> chain -> token count -> memo -> execute

import {
  el, valueShimmer, createComponentWrapper, createProjectAndChainInput,
  createWalletButton, selectChain, firstChainForNetwork,
  executeTransaction, executeRead, openPendingReview, renderError, getAddress, getAccount, getViewAs,
  getChainTokens, parseAmount, formatAmount, parseHashDefaults,
} from './component-base.js';
import { projectDiscovery } from './project-discovery.js';
import { chainNameFor } from './chain.js';

export var burnTokensAbi = [{
  type: 'function', name: 'burnTokensOf', stateMutability: 'nonpayable',
  inputs: [
    { name: 'holder', type: 'address' },
    { name: 'projectId', type: 'uint256' },
    { name: 'tokenCount', type: 'uint256' },
    { name: 'memo', type: 'string' },
  ],
  outputs: [],
}];

// Pure builder for JBController.burnTokensOf. `o`: { chainId, controllerAddr, holder, projectId, tokenCount (bigint), memo }.
export function buildBurnArgs(o) {
  return {
    chainId: o.chainId, address: o.controllerAddr, abi: burnTokensAbi, functionName: 'burnTokensOf',
    args: [o.holder, BigInt(o.projectId), o.tokenCount, o.memo || ''],
  };
}

var totalBalanceOfAbi = [{
  type: 'function', name: 'totalBalanceOf', stateMutability: 'view',
  inputs: [
    { name: 'holder', type: 'address' },
    { name: 'projectId', type: 'uint256' },
  ],
  outputs: [{ name: '', type: 'uint256' }],
}];

var controllerOfAbi = [{
  type: 'function', name: 'controllerOf', stateMutability: 'view',
  inputs: [{ name: 'projectId', type: 'uint256' }],
  outputs: [{ name: '', type: 'address' }],
}];

export function renderBurnComponent() {
  var defaults = parseHashDefaults('burn');

  var state = {
    phase: 'idle',
    projectId: defaults.projectId || '',
    liveChains: [],
    selectedChain: defaults.chain ? Number(defaults.chain) : 1,
    network: defaults.network || 'mainnet',
    tokens: getChainTokens(defaults.chain ? Number(defaults.chain) : 1),
    selectedToken: getChainTokens(defaults.chain ? Number(defaults.chain) : 1)[0] || null,
    decimals: 18,
    amount: defaults.amount || '',
    memo: defaults.memo || '',
    balance: null,
    error: null,
    txStatus: null,
    _defaultChain: defaults.chain ? Number(defaults.chain) : null,
  };

  var discoverProject = projectDiscovery(state, updateUI);

  var comp = createComponentWrapper('BURN TOKENS', 'burn', state, function() {
    var params = {};
    if (state.projectId) params.projectId = state.projectId;
    if (state.selectedChain) params.chain = state.selectedChain;
    if (state.amount) params.amount = state.amount;
    if (state.memo) params.memo = state.memo;
    if (state.network === 'testnet') params.network = 'testnet';
    return params;
  }, { permissionNote: 'Burn your own tokens permanently. You receive no funds.' });
  var wrapper = comp.wrapper;
  var body = comp.body;

  function updateUI() {
    body.innerHTML = '';
    body.appendChild(createProjectAndChainInput(state, scheduleDiscovery, function(cid) {
      if (cid === null) cid = firstChainForNetwork(state);
      if (cid) selectChain(state, cid);
      state.balance = null;
      state.txStatus = null;
      updateUI();
      loadBalance();
    }));


    // Balance display — always the CONNECTED wallet's balance: the burn spends from the real signer,
    // so showing a View-as account's balance here would misstate what this form can actually burn.
    if (state.balance !== null || (getAccount() && state.selectedChain && state.projectId)) {
      var balBox = el('div', 'pay-preview');
      var row = el('div', 'preview-row');
      var lbl = el('span', 'preview-label');
      lbl.textContent = 'Your project token balance';
      row.appendChild(lbl);
      var val = el('span', 'preview-value');
      if (state.balance === null && !state.balanceFailed) val.appendChild(valueShimmer());
      else val.textContent = state.balance !== null ? formatAmount(state.balance, 18) : 'Could not load';
      row.appendChild(val);
      balBox.appendChild(row);
      if (getViewAs()) {
        var note = el('div', 'preview-note');
        note.textContent = 'You are viewing another account. Burning uses the balance of your connected wallet shown here.';
        balBox.appendChild(note);
      }
      body.appendChild(balBox);
    }

    // Token count
    var amtSection = el('div', 'component-section');
    var amtLabel = el('label', 'input-label');
    amtLabel.innerHTML = 'token count to burn <span class="type-hint">up to 18 decimal places</span>';
    amtSection.appendChild(amtLabel);
    var amtInput = el('input', 'field numeric-field');
    amtInput.type = 'text';
    amtInput.placeholder = '100';
    amtInput.value = state.amount;
    amtInput.addEventListener('input', function() { state.amount = amtInput.value.trim(); });
    amtSection.appendChild(amtInput);
    body.appendChild(amtSection);

    // Memo
    var memoSection = el('div', 'component-section');
    var memoLabel = el('label', 'input-label');
    memoLabel.innerHTML = 'note <span class="type-hint">optional</span>';
    memoSection.appendChild(memoLabel);
    var memoInput = el('input', 'field string-field optional-field');
    memoInput.type = 'text';
    memoInput.placeholder = 'Add a note (optional)';
    memoInput.value = state.memo;
    memoInput.addEventListener('input', function() { state.memo = memoInput.value; });
    memoSection.appendChild(memoInput);
    body.appendChild(memoSection);

    // Warning
    var warn = el('div', 'error-box warning');
    warn.textContent = 'Destroyed tokens cannot be recovered.';
    body.appendChild(warn);

    if (state.error) body.appendChild(renderError(state.error));
    if (state.txStatus) {
      var txDiv = el('div', state.txStatus.success ? 'tx-success' : 'component-status');
      txDiv.textContent = state.txStatus.message;
      body.appendChild(txDiv);
    }

    body.appendChild(createWalletButton('BURN', executeBurn, comp.permissionNote));
  }

  function scheduleDiscovery() {
    state.liveChains = [];
    state.selectedChain = null;
    state.balance = null;
    state.error = null;
    state.txStatus = null;

    discoverProject(function (chainId) { selectChain(state, chainId); }, function () { loadBalance(); });
  }

  function loadBalance() {
    // The REAL signer, not the View-as effective account — burnTokensOf burns from the connected wallet.
    var account = getAccount();
    if (!account || !state.selectedChain || !state.projectId) return;
    var tokensAddr = getAddress('JBTokens', state.selectedChain);
    if (!tokensAddr) return;

    state.balanceFailed = false;
    executeRead({
      chainId: state.selectedChain,
      address: tokensAddr,
      abi: totalBalanceOfAbi,
      functionName: 'totalBalanceOf',
      args: [account, BigInt(state.projectId)],
    }).then(function(result) {
      state.balance = result;
      updateUI();
    }).catch(function() { state.balanceFailed = true; updateUI(); });
  }

  async function executeBurn() {
    state.error = null;
    state.txStatus = null;

    if (!state.selectedChain || !state.projectId) {
      state.error = 'Select a project and chain'; updateUI(); return;
    }
    if (!state.amount) { state.error = 'Enter a token count above zero'; updateUI(); return; }

    var tokenCount;
    try { tokenCount = parseAmount(state.amount, 18); } catch (_) {
      state.error = 'Invalid token count'; updateUI(); return;
    }
    if (tokenCount <= 0n) { state.error = 'Enter a token count above zero'; updateUI(); return; }
    if (state.balance !== null && tokenCount > state.balance) {
      state.error = 'That’s more than your balance of ' + formatAmount(state.balance, 18) + ' tokens.'; updateUI(); return;
    }

    var holder = getAccount();
    if (!holder) { state.error = 'Connect a wallet to continue'; updateUI(); return; }

    var tokensAddr = getAddress('JBTokens', state.selectedChain);
    var directoryAddr = getAddress('JBDirectory', state.selectedChain);
    if (!tokensAddr || !directoryAddr) {
      state.error = 'Juicebox contracts are unavailable on this chain'; updateUI(); return;
    }
    var summaryRows = [
      ['Burning', formatAmount(tokenCount, 18) + ' tokens: gone for good'],
      ['From', holder],
      ['Project', '#' + String(state.projectId)],
      state.memo ? ['Memo', state.memo] : null,
    ].filter(Boolean);
    // The review opens at the click; the balance and controller checks decide the exact call before it can be sent.
    var review = openPendingReview({ action: 'Burn tokens', chain: chainNameFor(state.selectedChain), rows: summaryRows });
    if (review.closed) return;
    var freshBalance, controllerAddr;
    try {
      var checks = await Promise.all([
        executeRead({
          chainId: state.selectedChain,
          address: tokensAddr,
          abi: totalBalanceOfAbi,
          functionName: 'totalBalanceOf',
          args: [holder, BigInt(state.projectId)],
        }),
        executeRead({
          chainId: state.selectedChain,
          address: directoryAddr,
          abi: controllerOfAbi,
          functionName: 'controllerOf',
          args: [BigInt(state.projectId)],
        }),
      ]);
      freshBalance = checks[0]; controllerAddr = checks[1];
    } catch (e) {
      state.error = 'Could not verify the current balance and project controller.';
      review.fail(state.error);
      updateUI();
      return;
    }
    if (tokenCount > freshBalance) {
      state.balance = freshBalance;
      state.error = 'Your balance changed. Review the amount before burning.';
      review.fail(state.error);
      updateUI();
      return;
    }
    if (!controllerAddr || /^0x0{40}$/i.test(controllerAddr)) {
      state.error = 'The project has no active controller.'; review.fail(state.error); updateUI(); return;
    }
    if (review.closed) return;

    executeTransaction({
      ...buildBurnArgs({ chainId: state.selectedChain, controllerAddr: controllerAddr, holder: holder, projectId: state.projectId, tokenCount: tokenCount, memo: state.memo || '' }),
      confirmSummary: { action: 'Burn tokens', rows: summaryRows },
      confirmSession: review,
      reverify: async function () {
        var latestBalance = await executeRead({
          chainId: state.selectedChain,
          address: tokensAddr,
          abi: totalBalanceOfAbi,
          functionName: 'totalBalanceOf',
          args: [holder, BigInt(state.projectId)],
        });
        if (tokenCount > latestBalance) {
          throw new Error('Your balance changed. Review the amount before burning.');
        }
        var latestController = await executeRead({
          chainId: state.selectedChain,
          address: directoryAddr,
          abi: controllerOfAbi,
          functionName: 'controllerOf',
          args: [BigInt(state.projectId)],
        });
        if (
          !latestController
          || /^0x0{40}$/i.test(latestController)
          || latestController.toLowerCase() !== controllerAddr.toLowerCase()
        ) {
          throw new Error('The project controller changed. Review again.');
        }
      },
      onStatus: function(msg) { state.txStatus = { message: msg, success: false }; updateUI(); },
      onSuccess: function(msg) { state.txStatus = { message: msg, success: true }; loadBalance(); updateUI(); },
      onError: function(msg) { state.error = msg; state.txStatus = null; updateUI(); },
    });
  }

  updateUI();
  if (state.projectId) scheduleDiscovery();
  return wrapper;
}
