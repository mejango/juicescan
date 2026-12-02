// Why split hooks named by address cannot be saved, or null. A call to an address with no code reverts
// outside the payer's try/catch, so one such row stops every sale, payout or reserved-token distribution
// it is part of. `chains` is [{ id, name }]. Throws when a chain cannot be read, so the caller refuses.
export async function splitHookProblem(hooks, chains, clientFor) {
  var seen = {}, distinct = [];
  (hooks || []).forEach(function (hook) {
    var key = String(hook || '').toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(key) && !/^0x0{40}$/.test(key) && !seen[key]) { seen[key] = true; distinct.push(key); }
  });
  var checks = [];
  distinct.forEach(function (hook) {
    chains.forEach(function (chain) {
      checks.push(clientFor(chain.id).getCode({ address: hook }).then(function (code) {
        return !code || code === '0x' ? hook.slice(0, 6) + '…' + hook.slice(-4) + ' on ' + chain.name : null;
      }));
    });
  });
  var missing = (await Promise.all(checks)).filter(Boolean);
  return missing.length ? 'No hook contract at ' + missing.join(', ') + '. A hook recipient must be deployed on every chain it is used on.' : null;
}
