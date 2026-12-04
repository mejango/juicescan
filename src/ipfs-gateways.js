// One list, one primary. discover.js races these when FETCHING metadata JSON; surfaces that
// can only emit a single URL (an <a href>, an <img src>) take the primary. Kept here, in a
// leaf module, because the copies that lived beside their callers drifted to a bare ipfs.io
// and went dark whenever that gateway 502'd while project pages kept working.
// ipfs.io and dweb.link stopped answering fetch() on 2026-09-14 (429, Sunset 2026-09-21: service-worker gateway
// only), so JB Center's cached gateway leads and Filebase (its first upstream) backs it.
export var IPFS_PATH_GATEWAYS = [
  'https://juicebox.center/ipfs/',
  'https://ipfs.filebase.io/ipfs/',
  'https://gateway.pinata.cloud/ipfs/',
];
