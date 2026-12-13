export const JUICESCAN_SHARE_HOME = 'https://juicebox.center/inspect';

// Share the resolved deployment, even when the browser is on IPFS or reached it through a mutable handle.
export function projectShareUrl(chainId, projectId) {
  if (!Number.isSafeInteger(chainId) || chainId <= 0 ||
      !(typeof projectId === 'bigint' ? projectId > 0n : Number.isSafeInteger(projectId) && projectId > 0)) {
    throw new Error('Missing numeric project identity');
  }
  return JUICESCAN_SHARE_HOME + '/' + chainId + '/' + projectId;
}

export function shopItemKey(hook, id) {
  if (!/^0x[0-9a-f]{40}$/i.test(hook) || !/^[1-9][0-9]*$/.test(String(id))) return null;
  return hook.toLowerCase() + '-' + id;
}

// A feed row is one transaction on one chain: `activity=<chainId>:<txHash>`, as juicebox.money's src/lib/activity-link.ts.
export function activityQuery(chainId, txHash) {
  return 'activity=' + chainId + ':' + String(txHash).toLowerCase();
}

export function parseActivityLink(params) {
  var match = /^([1-9]\d{0,9}):(0x[\da-f]{64})$/i.exec(params.get('activity') || '');
  return match ? { chainId: Number(match[1]), txHash: match[2].toLowerCase() } : null;
}
