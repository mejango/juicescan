export const JUICESCAN_SHARE_HOME = 'https://juicebox.center/inspect';

// Share the resolved deployment, even when the browser is on IPFS or reached it through a mutable handle.
export function projectShareUrl(chainId, projectId) {
  if (!Number.isSafeInteger(chainId) || chainId <= 0 ||
      !(typeof projectId === 'bigint' ? projectId > 0n : Number.isSafeInteger(projectId) && projectId > 0)) {
    throw new Error('Missing numeric project identity');
  }
  return JUICESCAN_SHARE_HOME + '/' + chainId + '/' + projectId;
}
