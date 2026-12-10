import { checkFeeBuyback, createFeeWatch, feeMessage, feeReceipt } from './fee-buyback.ts';
import { feeBuybackContext } from './fee-buyback-client.js';

export function mountFeeBuybackReview(host, call, changed) {
  var alive = true, waiting = false, busy = false, stopBlocks;
  var result = { status: 'unknown', fees: [] };
  var panel = document.createElement('section'); panel.setAttribute('aria-label', 'Fee token return');
  panel.className = 'tx-confirm-note'; host.appendChild(panel);
  function render() {
    if (!alive) return;
    panel.replaceChildren();
    var meaningful = result.status === 'fallback' || result.status === 'ready';
    var fees = result.fees.filter(function (fee) { return fee.route !== 'unknown'; });
    panel.hidden = !meaningful && !(result.status === 'unknown' && fees.length);
    changed({ busy: busy, label: meaningful ? (busy ? 'Checking fee return…' : result.status === 'fallback' ? 'Submit anyway' : 'Review and submit') : null });
    if (panel.hidden) return;
    var message = document.createElement('p'); message.setAttribute('role', 'status');
    message.textContent = feeMessage(result); if (message.textContent) panel.appendChild(message);
    fees.forEach(function (fee) {
      var row = document.createElement('p'); row.textContent = feeReceipt(fee); panel.appendChild(row);
    });
    if (!meaningful) return;
    var status = document.createElement('p');
    status.textContent = (waiting && result.status !== 'ready' ? 'Waiting. ' : '') + 'Checking new blocks automatically.' + (result.checkedAt ? ' Last checked ' + new Date(result.checkedAt).toLocaleTimeString() + '.' : '');
    panel.appendChild(status);
    if (result.status === 'fallback' && !waiting) {
      var button = document.createElement('button'); button.type = 'button'; button.className = 'create-btn ghost';
      button.textContent = 'Wait for better rate'; button.disabled = busy;
      button.addEventListener('click', function () {
        waiting = true; render();
      }); panel.appendChild(button);
    }
  }
  var context;
  try { if (call.from) context = feeBuybackContext(call.chainId, call.from); } catch (_) { /* Keep unknown. */ }
  var monitor = createFeeWatch(function () {
    return context ? checkFeeBuyback(context.client, call, context.options) : Promise.resolve({ status: 'unknown', fees: [] });
  }, function (next) { result = next; render(); });
  render(); void monitor.refresh();
  if (context) stopBlocks = context.client.watchBlockNumber({ pollingInterval: 4000,
    onBlockNumber: function () { void monitor.refresh(); },
    onError: function () { result = { status: 'unknown', fees: [] }; render(); },
  });
  return {
    confirm: async function () {
      if (!alive || busy) return false;
      if (result.status === 'unknown' || result.status === 'none') return true;
      busy = true; render();
      try { return await monitor.confirm(); } finally { busy = false; render(); }
    },
    stop: function () { alive = false; monitor.stop(); if (stopBlocks) stopBlocks(); },
  };
}
