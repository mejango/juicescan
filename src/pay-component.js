// src/pay-component.js
// Pay widget for the COMPONENTS tab
// Flow: project ID -> chain discovery -> token -> amount -> beneficiary -> memo -> preview -> pay

import {
  el, parseHashDefaults,
  createProjectAndChainInput, createComponentWrapper,
  executeTransaction, openPendingReview, getAccount, getBeneficiaryAddress, firstChainForNetwork, payHoldScope,
  createPublicClientForChain, getChainTokens,
  parseAmount, renderError, getAddress,
  NATIVE_TOKEN, erc20DecimalsAbi, truncAddr,
} from './component-base.js';
import { projectDiscovery } from './project-discovery.js';
import { chainNameFor, equivalentTokenAddress } from './chain.js';
import { amountErrorText } from './encoding.js';
import { decodePayFailure, payFailureMessage } from './pay-failure.js';
import { computePayPreview, prepareCardPay, formatTokenCount, formatTokenMinimum, renderRoutingTag, renderAmmSub, bestPayRoute } from './pay-preview.js';

function formattedBeneficiaryTokens(preview) {
  return preview.minimumBasis === 'issuance' ? formatTokenMinimum(preview.minReturnedTokens) : formatTokenCount(preview.simulatedTokenCount ?? preview.received);
}

export var payAbi = [{
  type: 'function', name: 'pay', stateMutability: 'payable',
  inputs: [
    { name: 'projectId', type: 'uint256' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'beneficiary', type: 'address' },
    { name: 'minReturnedTokens', type: 'uint256' },
    { name: 'memo', type: 'string' },
    { name: 'metadata', type: 'bytes' },
  ],
  outputs: [],
}];
var accountingContextsAbi = [{
  type: 'function', name: 'accountingContextsOf', stateMutability: 'view',
  inputs: [{ name: 'projectId', type: 'uint256' }],
  outputs: [{ name: 'contexts', type: 'tuple[]', components: [
    { name: 'token', type: 'address' }, { name: 'decimals', type: 'uint256' }, { name: 'currency', type: 'uint256' },
  ]}],
}];

// Pure builder for the JBMultiTerminal.pay transaction — returns the executeTransaction config (no callbacks).
// `o`: { chainId, projectId, token, amount (bigint), beneficiary, memo, route } where route carries the
// resolved terminal/router address and the prepared payment (`preview.minReturnedTokens` and
// `preview.metadata`, from prepareUserPay). A verified zero minimum is valid for a zero-issuance project; a
// missing/unavailable preparation is rejected.
export function buildPayArgs(o) {
  var isNative = sameAddress(String(o.token), NATIVE_TOKEN);
  var pv = o.route && o.route.preview;
  if (!pv || pv.unavailable || pv.received == null || pv.minReturnedTokens == null || !pv.metadata) throw new Error('A live pay preview is required.');
  var minReturned = BigInt(pv.minReturnedTokens);
  if (minReturned < 0n || BigInt(pv.received) < 0n) throw new Error('The pay preview returned an invalid project-token count.');
  return {
    chainId: o.chainId,
    address: o.route.address,
    contractName: o.route.contractName,
    abi: payAbi,
    functionName: 'pay',
    args: [BigInt(o.projectId), o.token, o.amount, o.beneficiary, minReturned, o.memo || '', pv.metadata],
    value: isNative ? o.amount : 0n,
    tokenAddr: isNative ? null : o.token,
    spenderAddr: isNative ? null : o.route.address,
    approvalAmount: isNative ? null : o.amount,
  };
}

function sameAddress(a, b) {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

function payRouteCandidates(chainId) {
  var routes = [];
  var router = getAddress('JBRouterTerminalRegistry', chainId);
  var direct = getAddress('JBMultiTerminal', chainId);
  if (router) routes.push({ address: router, contractName: 'JBRouterTerminalRegistry', viaRouter: true });
  if (direct && !sameAddress(direct, router)) {
    routes.push({ address: direct, contractName: 'JBMultiTerminal', viaRouter: false });
  }
  return routes;
}

// Exported for regression tests: this resolver is the fail-closed boundary
// between an RPC quote and the calldata's minReturnedTokens floor.
var terminalsOfAbi = [{ type: 'function', name: 'terminalsOf', stateMutability: 'view', inputs: [{ name: 'projectId', type: 'uint256' }], outputs: [{ name: '', type: 'address[]' }] }];

// The candidates the project's directory lists. An unread directory keeps every candidate: the preview still
// gates the send, and a payment into an unlisted terminal reverts.
function listedPayRoutes(opts) {
  var routes = payRouteCandidates(opts.chainId);
  var directory = getAddress('JBDirectory', opts.chainId);
  if (!routes.length || !directory) return Promise.resolve(routes);
  return Promise.resolve().then(function () {
    return createPublicClientForChain(opts.chainId).readContract({ address: directory, abi: terminalsOfAbi, functionName: 'terminalsOf', args: [BigInt(opts.projectId)] });
  }).then(function (listed) {
    return routes.filter(function (route) { return listed.some(function (t) { return sameAddress(t, route.address); }); });
  }, function () { return routes; });
}

export function resolveBestPayRoute(opts) {
  return listedPayRoutes(opts).then(function (routes) { return routes.length ? quoteBestPayRoute(opts, routes) : null; });
}

function quoteBestPayRoute(opts, routes) {
  return Promise.all(routes.map(function (route) {
    var request = {
      chainId: opts.chainId,
      projectId: opts.projectId,
      token: opts.token,
      amount: opts.amount,
      beneficiary: opts.beneficiary,
      terminal: route.address,
    };
    // prepareUserPay prepares the payment (metadata, preview, minimum); the routing labels load afterwards
    // (payRouteLabels), so a slow display read never holds up the review.
    return prepareCardPay(request).then(function (prepared) {
      return Object.assign({}, route, { preview: prepared });
    }).catch(function () {
      return Object.assign({}, route, { preview: { unavailable: true } });
    });
  })).then(function (resolved) {
    return bestPayRoute(resolved, opts).then(function (best) { return [resolved, best]; });
  }).then(function (found) {
    var resolved = found[0], best = found[1];
    if (best && best.preview && !best.preview.unavailable && best.preview.received != null && BigInt(best.preview.received) >= 0n) return best;
    // Never turn an unavailable preview into a minReturnedTokens=0 payment. An exact, verified zero quote is a
    // legitimate zero-issuance payment; an RPC or terminal failure is not. A known revert says why.
    var explained = resolved.find(function (r) { return r.preview && r.preview.unavailable && r.preview.explained; });
    return explained ? { unavailable: true, reason: explained.preview.reason } : null;
  });
}

// The hook's routing choice for a prepared route's metadata (the "Create new tokens" / "Buy on Uniswap" tag);
// display only, so a failed read shows no tag.
export function payRouteLabels(opts, route) {
  return computePayPreview({
    chainId: opts.chainId, projectId: opts.projectId, token: opts.token, amount: opts.amount,
    beneficiary: opts.beneficiary, terminal: route.address, metadata: route.preview.metadata,
  }).then(function (shown) { return shown.unavailable ? null : { routing: shown.routing, amm: shown.amm }; }, function () { return null; });
}

export function renderPayComponent() {
  var defaults = parseHashDefaults('pay');

  var state = {
    phase: 'idle',
    projectId: defaults.projectId || '',
    liveChains: [],
    selectedChain: defaults.chain ? Number(defaults.chain) : 1,
    tokens: getChainTokens(defaults.chain ? Number(defaults.chain) : 1),
    selectedToken: getChainTokens(defaults.chain ? Number(defaults.chain) : 1)[0] || null,
    amount: defaults.amount || '',
    decimals: defaults.decimals != null && defaults.decimals !== '' ? Number(defaults.decimals) : 18,
    beneficiary: defaults.beneficiary ? 'custom' : 'self',
    customBeneficiary: defaults.beneficiary || '',
    memo: defaults.memo || '',
    network: defaults.network || 'mainnet',
    _decimalsUnknown: false,
    preview: null,
    error: null,
    txStatus: null,
    _defaultToken: defaults.token || null,
    _defaultChain: defaults.chain ? Number(defaults.chain) : null,
  };

  var discoverProject = projectDiscovery(state, updateUI);
  var tokenGeneration = 0;
  var previewGeneration = 0;
  var previewTimer = null;
  var followed = null;

  // Include the terminal's actual accounting contexts, not only the website's curated token catalog. This
  // keeps custom accepted tokens usable while retaining catalog tokens that may be routed into the project.
  // A typed amount stays with the token it was typed for: that address on this chain, or its verified twin on
  // another (equivalentTokenAddress). When it is not offered the amount clears and the form says so; digits
  // never move onto another token, whatever its ticker. `followed` names the token the amount belonged to.
  function settleToken(tokens, label, wantedAddress) {
    var kept = wantedAddress ? tokens.filter(function (token) { return sameAddress(token.address, wantedAddress); })[0] : null;
    if (!kept && label) {
      state.amount = '';
      state.droppedToken = label + ' isn’t offered on ' + chainNameFor(state.selectedChain) + '. Choose a payment token.';
    }
    state.tokens = tokens;
    state.selectedToken = state.droppedToken ? null : kept || tokens[0] || null;
    state.decimals = state.selectedToken ? state.selectedToken.decimals : 18;
  }

  // Carry an actual selection or typed amount through rediscovery; repeated project-id edits may briefly
  // leave no selected chain. A custom address is authoritative only on the chain where it was selected.
  function rememberToken() {
    if (!state.selectedChain || state.droppedToken) return;
    if (state._defaultToken) {
      followed = { address: state._defaultToken, chain: state.selectedChain, label: truncAddr(state._defaultToken) };
    } else if (state.selectedToken && (state.tokenTouched || state.amount)) {
      followed = { address: state.selectedToken.address, chain: state.selectedChain, label: state.selectedToken.symbol };
    }
  }
  function showCatalog(chainId) {
    var tokens = getChainTokens(chainId);
    var target = followed && equivalentTokenAddress(followed.address, followed.chain, chainId);
    // The catalog omits custom project tokens. Wait for the full list before deciding one disappeared.
    state._defaultToken = target;
    if (target && !tokens.some(function (t) { return sameAddress(t.address, target); })) {
      state.tokens = tokens; state.selectedToken = null;
    } else {
      settleToken(tokens, followed && followed.label, target);
      state._defaultToken = null;
    }
    followed = null;
  }

  function loadProjectTokens(chainId) {
    var term = getAddress('JBMultiTerminal', chainId);
    var gen = ++tokenGeneration;
    // A linked token is only kept once it is found; when the accepted list cannot be read it settles against the catalog.
    function settleCatalog() {
      if (gen !== tokenGeneration || state.selectedChain !== chainId || !state._defaultToken) return;
      settleToken(getChainTokens(chainId), truncAddr(state._defaultToken), state._defaultToken);
      state._defaultToken = null;
      updateUI();
    }
    if (!term || !state.projectId) { settleCatalog(); return; }
    var client = createPublicClientForChain(chainId);
    client.readContract({ address: term, abi: accountingContextsAbi, functionName: 'accountingContextsOf', args: [BigInt(state.projectId)] }).then(function (contexts) {
      if (gen !== tokenGeneration || state.selectedChain !== chainId) return;
      if (!contexts || !contexts.length) { settleCatalog(); return; }
      var catalog = getChainTokens(chainId);
      var tokens = contexts.map(function (context) {
        var known = catalog.filter(function (token) { return sameAddress(token.address, context.token); })[0];
        return { address: context.token, decimals: Number(context.decimals), symbol: known ? known.symbol : truncAddr(context.token) };
      });
      catalog.forEach(function (token) {
        if (!tokens.some(function (candidate) { return sameAddress(candidate.address, token.address); })) tokens.push(token);
      });
      var wanted = state._defaultToken || (state.selectedToken && state.selectedToken.address);
      settleToken(tokens, state._defaultToken ? truncAddr(state._defaultToken) : (state.tokenTouched || state.amount) && state.selectedToken && state.selectedToken.symbol, wanted);
      state._defaultToken = null;
      state.preview = null;
      updateUI(); schedulePreview();
    }).catch(settleCatalog);
  }

  var comp = createComponentWrapper('PAY', 'pay', state, function() {
    var params = {};
    if (state.projectId) params.projectId = state.projectId;
    if (state.selectedChain) params.chain = state.selectedChain;
    if (state.selectedToken) params.token = state.selectedToken.address;
    if (state.amount) params.amount = state.amount;
    if (state.decimals !== 18) params.decimals = state.decimals;
    if (state.beneficiary === 'custom' && state.customBeneficiary) params.beneficiary = state.customBeneficiary;
    if (state.memo) params.memo = state.memo;
    if (state.network === 'testnet') params.network = 'testnet';
    return params;
  }, { permissionNote: 'Anyone can pay a project unless payments are paused.' });

  var wrapper = comp.wrapper;
  var body = comp.body;

  function updateUI() {
    body.innerHTML = '';

    // 0. Project ID + chain — always visible in component view, paired so the
    // chain choice sits in the same field as the project ID it modifies.
    body.appendChild(createProjectAndChainInput(state, scheduleDiscovery, function(cid) {
      if (cid === null) cid = firstChainForNetwork(state);
      if (cid) {
        rememberToken();
        state.selectedChain = cid;
        state.error = null;
        showCatalog(cid);
        loadProjectTokens(cid);
      }
      state.preview = null;
      state.txStatus = null;
      updateUI();
      schedulePreview();
    }));

    // 1. Amount row: [amount] [ETH/token] [Pay] — project-page style
    var amountRow = el('div', 'pay-amount-row');

    var amtInput = el('input', 'pay-amount-input');
    amtInput.type = 'number'; amtInput.step = 'any'; // decimals valid; default step (1) would mark fractional amounts invalid
    amtInput.placeholder = '0';
    amtInput.value = state.amount;
    amtInput.disabled = !!state.droppedToken || !!state._defaultToken;
    amtInput.addEventListener('input', function() {
      state.amount = amtInput.value.trim();
      state.preview = null;
      schedulePreview();
    });
    amountRow.appendChild(amtInput);

    if (state.tokens && (state.tokens.length > 1 || (state.droppedToken && state.tokens.length))) {
      var tokenSelect = el('select', 'pay-currency-btn');
      if (!state.selectedToken) {
        var placeholder = document.createElement('option');
        placeholder.value = ''; placeholder.textContent = 'Choose token'; placeholder.disabled = true; placeholder.selected = true;
        tokenSelect.appendChild(placeholder);
      }
      for (var t = 0; t < state.tokens.length; t++) {
        var opt = document.createElement('option');
        opt.value = state.tokens[t].address;
        opt.textContent = state.tokens[t].symbol;
        if (state.selectedToken && sameAddress(state.selectedToken.address, state.tokens[t].address)) {
          opt.selected = true;
        }
        tokenSelect.appendChild(opt);
      }
      // Auto-size the select to fit ONLY the currently selected option (not the
      // widest one, which is the browser default). Uses canvas text measurement
      // so the width can be applied synchronously — no flash of the widest
      // option between renders.
      function measureToken(text) {
        if (!measureToken.ctx) {
          var canvas = document.createElement('canvas');
          measureToken.ctx = canvas.getContext('2d');
        }
        measureToken.ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
        return measureToken.ctx.measureText(text).width;
      }
      function resizeTokenSelect() {
        var current = tokenSelect.options[tokenSelect.selectedIndex];
        if (!current) return;
        var textW = measureToken(current.textContent);
        // padding-left (14) + text + padding-right (30, the caret room in style.css) + 4px buffer for sub-pixel rendering.
        tokenSelect.style.width = Math.ceil(textW + 14 + 30 + 4) + 'px';
      }
      resizeTokenSelect(); // synchronous — fires before the element appears
      tokenSelect.addEventListener('change', function() {
        resizeTokenSelect();
        var addr = tokenSelect.value;
        for (var ti = 0; ti < state.tokens.length; ti++) {
          if (state.tokens[ti].address === addr) {
            state.selectedToken = state.tokens[ti];
            state.tokenTouched = true;
            state.droppedToken = null;
            state._defaultToken = null;
            state.error = null;
            state.decimals = state.tokens[ti].decimals;
            state._decimalsUnknown = false;
            state.preview = null;
            updateUI();
            schedulePreview();
            if (state.tokens[ti].decimals == null && addr.toLowerCase() !== NATIVE_TOKEN.toLowerCase()) {
              lookupDecimals(addr);
            }
            break;
          }
        }
      });
      amountRow.appendChild(tokenSelect);
    } else {
      var currLabel = el('span', 'pay-currency-btn');
      currLabel.textContent = (state.selectedToken && state.selectedToken.symbol) || 'Checking…';
      amountRow.appendChild(currLabel);
    }

    var payBtn = el('button', 'pay-btn');
    payBtn.textContent = 'PAY';
    payBtn.disabled = !state.selectedToken;
    payBtn.addEventListener('click', function() {
      // A preview still loading never blocks Pay: executePay drops it and prepares the payment itself.
      if (state.phase === 'ready' || state.phase === 'idle' || state.phase === 'previewing') {
        executePay();
      } else {
        alert('Please wait for the current step to finish.');
      }
    });
    amountRow.appendChild(payBtn);
    body.appendChild(amountRow);

    // 2. "You get" preview — inline like project page
    var youGet = el('div', 'pay-you-get');
    var youLink = el('span', 'pay-you-link');
    youLink.textContent = (state.beneficiary === 'custom' && state.customBeneficiary)
      ? truncAddr(state.customBeneficiary)
      : 'You';
    youLink.title = 'Change who receives the tokens';
    var youGetText = el('span');

    if (state.preview && state.preview.beneficiaryTokens) {
      youGetText.textContent = (state.preview.minimumBasis === 'issuance' ? ' get: ' : ' get about ') + state.preview.beneficiaryTokens + ' tokens';
    } else if (state.phase === 'previewing') {
      youGetText.textContent = ' get: loading…';
    } else {
      youGetText.textContent = ' get: project tokens';
    }

    youGet.appendChild(youLink);
    youGet.appendChild(youGetText);
    // Routing tag (Issuance / AMM) when we have a preview.
    if (state.preview && state.preview.routing) {
      youGet.appendChild(renderRoutingTag(state.preview.routing));
    }
    body.appendChild(youGet);

    // AMM subtext (pool / quote) when the buyback route wins.
    if (state.preview && state.preview.routing === 'amm') {
      var ammSub = renderAmmSub(state.preview.amm);
      if (ammSub) body.appendChild(ammSub);
    }

    // "Splits get" line — the reserved portion.
    if (state.preview && state.preview.reservedTokens && state.preview.reservedTokens !== '0') {
      var splits = el('div', 'pay-splits-line');
      splits.textContent = 'Reserved tokens: ' + state.preview.reservedTokens;
      body.appendChild(splits);
    }

    // Beneficiary input (toggle via "You" click)
    var beneficiaryWrap = el('div', 'pay-beneficiary-wrap');
    beneficiaryWrap.style.display = (state._showBeneficiary) ? '' : 'none';
    var beneficiaryInput = el('input', 'pay-beneficiary-input');
    beneficiaryInput.type = 'text';
    beneficiaryInput.placeholder = '0x... recipient address';
    beneficiaryInput.value = state.customBeneficiary || '';
    beneficiaryInput.addEventListener('input', function() {
      state.customBeneficiary = beneficiaryInput.value.trim();
      state.beneficiary = state.customBeneficiary ? 'custom' : 'self';
      state.preview = null;
      updateUI();
      schedulePreview();
    });
    beneficiaryWrap.appendChild(beneficiaryInput);
    body.appendChild(beneficiaryWrap);

    youLink.addEventListener('click', function() {
      state._showBeneficiary = !state._showBeneficiary;
      beneficiaryWrap.style.display = state._showBeneficiary ? '' : 'none';
      if (state._showBeneficiary) beneficiaryInput.focus();
    });

    // 3. Memo
    var memo = el('input', 'pay-memo');
    memo.type = 'text';
    memo.placeholder = 'Add a note (optional)';
    memo.value = state.memo || '';
    memo.addEventListener('input', function() {
      state.memo = memo.value;
    });
    body.appendChild(memo);

    // 4. Decimals helper — only shown when an unknown-decimals ERC-20 is
    // picked. Chain selection now lives inline with the project ID, so the
    // old "[+] details" toggle isn't needed anymore.
    if (state._decimalsUnknown) {
      var decHelper = el('div', 'decimal-helper');
      var decLbl = el('span', 'decimal-label');
      decLbl.textContent = 'decimals';
      decHelper.appendChild(decLbl);
      var decPills = el('div', 'decimal-pills');
      [6, 8, 18].forEach(function(d) {
        var dp = el('button', 'decimal-pill' + (state.decimals === d ? ' selected' : ''));
        dp.textContent = String(d);
        dp.addEventListener('click', function() {
          state.decimals = d;
          state._decimalsUnknown = false;
          state.preview = null;
          updateUI();
          schedulePreview();
        });
        decPills.appendChild(dp);
      });
      decHelper.appendChild(decPills);
      var decInput = el('input', 'field decimal-input');
      decInput.type = 'text';
      decInput.value = String(state.decimals);
      decInput.addEventListener('input', function() {
        var d = parseInt(decInput.value);
        if (!isNaN(d) && d >= 0 && d <= 77) {
          state.decimals = d;
          state.preview = null;
          var pills = decPills.querySelectorAll('.decimal-pill');
          for (var pi = 0; pi < pills.length; pi++) {
            pills[pi].className = 'decimal-pill' + (parseInt(pills[pi].textContent) === d ? ' selected' : '');
          }
          schedulePreview();
        }
      });
      decHelper.appendChild(decInput);
      body.appendChild(decHelper);
    }

    // 5. Error + status
    if (state.droppedToken || state.error) body.appendChild(renderError(state.droppedToken || state.error));
    if (state.txStatus) {
      var txDiv = el('div', state.txStatus.success ? 'tx-success' : 'component-status');
      txDiv.textContent = state.txStatus.message;
      body.appendChild(txDiv);
    }
  }

  function scheduleDiscovery() {
    rememberToken();
    ++tokenGeneration;
    state.liveChains = [];
    state.selectedChain = null;
    state.tokens = [];
    state.selectedToken = null;
    state.preview = null;
    state.error = null;
    state.txStatus = null;

    discoverProject(function (chainId) {
      state.selectedChain = chainId;
      showCatalog(chainId);
    }, loadProjectTokens);
  }

  function schedulePreview() {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(loadPreview, 400);
  }

  function loadPreview() {
    if (!state.selectedChain || !state.selectedToken || !state.amount || !state.projectId) return;

    var amountParsed;
    try { amountParsed = parseAmount(state.amount, state.decimals); } catch (_) { return; }
    if (amountParsed === 0n) return;

    // Beneficiary doesn't affect the mint math; a placeholder lets the preview work pre-connect.
    var beneficiary = getBeneficiaryAddress(state) || undefined;

    state.phase = 'previewing';
    state.error = null;
    updateUI();

    var gen = ++previewGeneration;
    var request = {
      chainId: state.selectedChain,
      projectId: state.projectId,
      token: state.selectedToken.address,
      amount: amountParsed,
      beneficiary: beneficiary,
      payer: getAccount() || undefined,
    };
    // The preview shows with its routing tag in one render (as before); only the submit path skips the tag.
    resolveBestPayRoute(request).then(function (route) {
      if (!route || route.unavailable || !route.preview || route.preview.unavailable) return { route: route, labels: null };
      return payRouteLabels(request, route).then(function (labels) { return { route: route, labels: labels }; });
    }).then(function (found) {
      var route = found.route, labels = found.labels;
      if (gen !== previewGeneration) return;
      if (!route || route.unavailable) {
        state.phase = 'ready';
        state.preview = null;
        state.error = route ? route.reason : 'Juicebox contracts are unavailable on this chain';
        updateUI();
        return;
      }
      var p = route.preview;
      state.phase = 'ready';
      state.preview = (!p || p.unavailable) ? null : {
        beneficiaryTokens: formattedBeneficiaryTokens(p), minimumBasis: p.minimumBasis,
        reservedTokens: formatTokenCount(p.reserved),
        routing: labels ? labels.routing : null,
        amm: labels ? labels.amm : null,
        metadata: p.metadata,
        route: {
          address: route.address,
          contractName: route.contractName,
          viaRouter: route.viaRouter,
        },
      };
      state.error = null;
      updateUI();
    }).catch(function () {
      if (gen !== previewGeneration) return;
      state.preview = null;
      state.phase = 'ready';
      updateUI();
    });
  }

  function executePay() {
    state.error = null;
    state.txStatus = null;

    if (!state.selectedChain || !state.selectedToken) {
      state.error = 'Select a project and chain'; updateUI(); return;
    }
    if (!state.amount) {
      state.error = 'Enter an amount'; updateUI(); return;
    }

    var amountParsed;
    try { amountParsed = parseAmount(state.amount, state.decimals); } catch (error) {
      state.error = amountErrorText(error, 'Invalid amount'); updateUI(); return;
    }

    var beneficiary = getBeneficiaryAddress(state);
    if (!beneficiary) {
      state.error = state.beneficiary === 'custom' ? 'Enter a valid recipient address' : 'Connect a wallet to continue';
      updateUI(); return;
    }

    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = null;
    previewGeneration++;

    state.phase = 'confirming';
    updateUI();

    // The payment as it was when Pay was pressed: the route is prepared for it, and the review and calldata show it.
    var reviewed = {
      chainId: state.selectedChain, projectId: state.projectId, token: state.selectedToken.address,
      symbol: state.selectedToken.symbol || '', amountText: state.amount, decimals: state.decimals,
      memo: state.memo || '', beneficiary: beneficiary,
    };
    function unchanged() {
      return state.selectedChain === reviewed.chainId && state.projectId === reviewed.projectId
        && !!state.selectedToken && sameAddress(state.selectedToken.address, reviewed.token)
        && state.amount === reviewed.amountText && state.decimals === reviewed.decimals
        && (state.memo || '') === reviewed.memo && sameAddress(getBeneficiaryAddress(state), reviewed.beneficiary);
    }
    var CHANGED = 'The payment details changed. Review and try again.';
    // The review opens at the click; what you get and the minimum fill in once the route is prepared for this payment.
    var review = openPendingReview({ action: 'Pay project #' + String(reviewed.projectId), chain: chainNameFor(reviewed.chainId), rows: [
      ['Paying', reviewed.amountText + ' ' + reviewed.symbol], ['You get', null], ['Minimum', null], ['To', beneficiary],
      reviewed.memo ? ['Memo', reviewed.memo] : null,
    ].filter(Boolean) });
    if (review.closed) { state.phase = 'ready'; updateUI(); return; }

    resolveBestPayRoute({
      chainId: reviewed.chainId,
      projectId: reviewed.projectId,
      token: reviewed.token,
      amount: amountParsed,
      beneficiary: beneficiary,
      payer: getAccount() || undefined,
    }).then(function (route) {
      if (review.closed) { state.phase = 'ready'; updateUI(); return; }
      if (!unchanged()) { state.phase = 'ready'; state.error = CHANGED; review.fail(CHANGED); updateUI(); return; }
      if (!route || route.unavailable) {
        state.phase = 'ready';
        state.error = route ? route.reason : 'Juicebox contracts are unavailable on this chain';
        review.fail(state.error);
        updateUI();
        return;
      }
      if (route.preview && !route.preview.unavailable) {
        // The tag already shown stays only if it was read for exactly this route and metadata; display only.
        var prior = state.preview && state.preview.route && sameAddress(state.preview.route.address, route.address)
          && state.preview.metadata === route.preview.metadata ? state.preview : null;
        state.preview = {
          beneficiaryTokens: formattedBeneficiaryTokens(route.preview), minimumBasis: route.preview.minimumBasis,
          reservedTokens: formatTokenCount(route.preview.reserved),
          routing: prior ? prior.routing : null,
          amm: prior ? prior.amm : null,
          metadata: route.preview.metadata,
          route: {
            address: route.address,
            contractName: route.contractName,
            viaRouter: route.viaRouter,
          },
        };
      }

      executeTransaction(Object.assign(buildPayArgs({
        chainId: reviewed.chainId,
        projectId: reviewed.projectId,
        token: reviewed.token,
        amount: amountParsed,
        beneficiary: beneficiary,
        memo: reviewed.memo,
        route: route,
      }), {
        // One hold per payment to this project, whichever terminal or router the route picks.
        confirmSession: review,
        holdScope: payHoldScope(reviewed.projectId),
        holdLegacyTargets: payRouteCandidates(reviewed.chainId).map(function (candidate) { return candidate.address; }),
        assertWriteState: function () { if (!unchanged()) throw new Error(CHANGED); },
        // The confirm dialog shows why a pay reverted, when the revert says.
        describeFailure: function (error) { var failure = decodePayFailure(error); return failure && payFailureMessage(failure, route.preview.minimumBasis); },
        confirmSummary: { action: 'Pay project #' + String(reviewed.projectId), rows: [
          ['Paying', reviewed.amountText + ' ' + reviewed.symbol],
          [route.preview.minimumBasis === 'issuance' ? 'You get' : 'You get about', formattedBeneficiaryTokens(route.preview) + ' tokens' + (route.preview.reserved ? ' (' + formatTokenCount(route.preview.reserved) + ' reserved for the project)' : '')],
          route.preview.minimumBasis === 'issuance' ? null : ['Minimum', formatTokenMinimum(route.preview.minReturnedTokens) + ' tokens: fails if you receive less'],
          ['To', beneficiary],
          reviewed.memo ? ['Memo', reviewed.memo] : null,
        ].filter(Boolean) },
        // A lost receipt watch ends this send for the form; the write hold still guards a second send.
        onStatus: function(msg, kind, meta) { if (meta && meta.trackingError) state.phase = 'ready'; state.txStatus = { message: msg, success: false }; updateUI(); },
        onSuccess: function(msg) { state.phase = 'ready'; state.txStatus = { message: msg, success: true }; updateUI(); },
        onError: function(msg) { state.phase = 'ready'; state.error = msg; state.txStatus = null; updateUI(); },
      }));
    }).catch(function (err) {
      state.phase = 'ready';
      state.error = (err && (err.shortMessage || err.message)) || 'Could not find a payment route.';
      review.fail(state.error);
      updateUI();
    });
  }

  function lookupDecimals(tokenAddr) {
    if (!state.selectedChain) return;
    var chainId = state.selectedChain;
    function stillSelected() { return state.selectedChain === chainId && state.selectedToken && sameAddress(state.selectedToken.address, tokenAddr); }
    var client = createPublicClientForChain(chainId);
    if (!client) { state._decimalsUnknown = true; updateUI(); return; }
    client.readContract({ address: tokenAddr, abi: erc20DecimalsAbi, functionName: 'decimals', args: [] })
      .then(function(result) {
        if (stillSelected()) {
          state.decimals = Number(result);
          state.selectedToken.decimals = Number(result);
          state._decimalsUnknown = false;
          updateUI();
        }
      }).catch(function() { if (stillSelected()) { state._decimalsUnknown = true; updateUI(); } });
  }

  updateUI();
  if (state.projectId) scheduleDiscovery();

  return wrapper;
}
