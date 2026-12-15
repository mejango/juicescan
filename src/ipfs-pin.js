// src/ipfs-pin.js
// IPFS pinning for project and item metadata. Juicebox Center pins with no setup, under a budget per IP.
// A Pinata key stored in this browser (or built in) is used instead when present.
//
// A SCOPED, PUBLIC Pinata key is baked in at build time (from `PINATA_PUBLIC_JWT` via esbuild's
// `__PINATA_JWT__` define) so the Create flow pins on users' behalf without per-user setup. It is public/
// extractable by design — must be scoped to pinFileToIPFS + pinJSONToIPFS and rate-limited. A user's own JWT
// in localStorage ('jb-pinata-jwt', set via the create-flow inline field) still takes precedence if present.
//
// Endpoints (classic Pinata API, scoped-key friendly):
//   POST https://api.pinata.cloud/pinning/pinFileToIPFS   (multipart, for logo / NFT images)
//   POST https://api.pinata.cloud/pinning/pinJSONToIPFS   (json, for project + NFT metadata)
// Classic endpoints returned { IpfsHash: "Qm…", PinSize, Timestamp }; the v3 endpoint usually returns
// { data: { cid: "baf…" } }. We surface either as "ipfs://<cid>".

import { bytesToHex } from 'viem';

var JWT_KEY = 'jb-pinata-jwt';
// v3 uploads API (the only one a scoped `pinataKey`/JWT works on — the legacy /pinning endpoints return
// 403 NO_SCOPES_FOUND for these keys). Multipart `file` + `network: public`; response is { data: { cid } }.
var UPLOAD_URL = 'https://uploads.pinata.cloud/v3/files';

// No baked-in JWT in the public bundle (see header). Defined empty by esbuild; kept guarded for safety.
var BUILTIN_JWT = (typeof __PINATA_JWT__ === 'string' && __PINATA_JWT__) ? __PINATA_JWT__ : '';

function getPinataJwt() {
  try { var v = localStorage.getItem(JWT_KEY); if (v) return v; } catch (_) { /* private mode — fall through */ }
  return BUILTIN_JWT;
}


var CENTER_PINS = 'https://juicebox.center/v1/pins/';
var PIN_TIMEOUT_MS = 30_000;
// A large video on a slow connection needs minutes to upload.
var MEDIA_TIMEOUT_MS = 10 * 60_000;
// Center's limits: its image route takes images up to 25 MB, its media route everything else up to 500 MB.
var IMAGE_MAX_BYTES = 25 * 1024 * 1024;
export var MEDIA_MAX_MB = 500;
export var MEDIA_MAX_BYTES = MEDIA_MAX_MB * 1024 * 1024;
// The CID of zero bytes: a file that uploaded as empty.
var EMPTY_FILE_CID = 'QmbFMke1KXqnYyBBWxB74N4c5SBnJMVAiMNRcGu6x1AwQH';

function pinSignal(ms) {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms || PIN_TIMEOUT_MS)
    : undefined;
}

async function pinThroughCenter(path, init) {
  var res;
  try {
    var signal = init && init.signal ? init.signal : pinSignal();
    res = await fetch(CENTER_PINS + path, signal ? Object.assign({}, init, { signal: signal }) : init);
  }
  catch (_) { throw new Error('Could not reach Juicebox Center to pin. Nothing was sent. Try again.'); }
  if (res.status === 429) throw new Error('The pin limit is reached for now. Wait a few minutes and try again.');
  var body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  if (!res.ok) throw new Error('Juicebox Center could not pin this (' + res.status + ((body && body.error && body.error.message) ? ': ' + body.error.message : '') + ').');
  if (!body || typeof body.cid !== 'string' || !/^(Qm|b)/.test(body.cid)) throw new Error('Juicebox Center returned no CID');
  if (body.cid === EMPTY_FILE_CID) throw new Error('The file uploaded as empty. Choose it again and retry.');
  return 'ipfs://' + body.cid;
}

// Settings strip for the DATA tab — mirrors renderBendystrawSettings. Lets the user paste a Pinata
// JWT used by the Create flow to pin logos/metadata. Stored in this browser only.
// Pin a File/Blob. Returns "ipfs://<cid>". Throws on misconfig or HTTP error (caller shows the message).
export async function pinFile(file, name, timeoutMs) {
  var jwt = getPinataJwt();
  var fname = (file && file.name) || name || 'upload';
  if (file && file.size === 0) throw new Error('"' + fname + '" is empty (0 bytes). Choose the file again.');
  if (!jwt) {
    var centerForm = new FormData();
    centerForm.append('file', file, fname);
    return pinThroughCenter('file', { method: 'POST', body: centerForm });
  }
  var form = new FormData();
  form.append('file', file, fname);
  form.append('network', 'public');
  form.append('name', name || fname);
  var res = await fetch(UPLOAD_URL, { method: 'POST', headers: { Authorization: 'Bearer ' + jwt }, body: form, signal: pinSignal(timeoutMs) });
  return await readPinResponse(res);
}

// Pin a shop item's media: an image within the image limit as an image, anything else (video, audio, PDF, text or a
// larger image) through Center's media route.
export async function pinMedia(file, name) {
  if (file && /^image\//.test(file.type) && file.size <= IMAGE_MAX_BYTES) return pinFile(file, name);
  var jwt = getPinataJwt();
  var fname = (file && file.name) || name || 'upload';
  if (file && file.size === 0) throw new Error('"' + fname + '" is empty (0 bytes). Choose the file again.');
  if (!jwt) {
    var centerForm = new FormData();
    centerForm.append('file', file, fname);
    return pinThroughCenter('media', { method: 'POST', body: centerForm, signal: pinSignal(MEDIA_TIMEOUT_MS) });
  }
  return pinFile(file, name, MEDIA_TIMEOUT_MS);
}

// Pin a JSON object. Returns a CIDv0 URI which can safely be reduced to the bytes32 digest used by
// JB721TierConfig. Pinata's v3 endpoint stores a small upload as a raw CIDv1 block (`bafkrei…`). The 721 hook,
// however, only stores the multihash digest and later reconstructs it as DAG-PB/CIDv0 (`Qm…`). Uploading plain
// JSON therefore makes the reconstructed CID interpret JSON bytes as a PBNode and fail with an "invalid wireType"
// error. We upload a canonical single-block UnixFS file node instead. The v3 raw CID and the returned CIDv0 share
// the same multihash, while the CIDv0 codec correctly unwraps the node back to the original JSON.
export async function pinJson(obj, name) {
  var jwt = getPinataJwt();
  if (!jwt) {
    return pinThroughCenter('json', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
  }
  var base = name || obj.name || 'metadata';
  var block = unixFsFileBlock(new TextEncoder().encode(JSON.stringify(obj)));
  var blob = new Blob([block], { type: 'application/octet-stream' });
  var form = new FormData();
  form.append('file', blob, base + '.unixfs');
  form.append('network', 'public');
  form.append('name', base);
  var res = await fetch(UPLOAD_URL, { method: 'POST', headers: { Authorization: 'Bearer ' + jwt }, body: form, signal: pinSignal() });
  return dagPbUriFromRawUpload(await readPinResponse(res));
}

async function readPinResponse(res) {
  var text = '';
  try { text = (await res.text()) || ''; } catch (_) { text = ''; }
  if (!res.ok) throw new Error('Pinata HTTP ' + res.status + (text ? (': ' + text.slice(0, 200)) : ''));
  var body; try { body = JSON.parse(text); } catch (_) { body = null; }
  // v3 uploads API returns { data: { cid } }; tolerate the legacy { IpfsHash } shape too.
  var cid = body && ((body.data && body.data.cid) || body.IpfsHash);
  if (!cid) throw new Error('Pinata returned no CID');
  return 'ipfs://' + cid;
}

// --- CID helpers ---

var B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
var B32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function varintBytes(value) {
  value = Number(value);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid protobuf length');
  var out = [];
  do {
    var b = value & 0x7f;
    value = Math.floor(value / 128);
    out.push(value ? (b | 0x80) : b);
  } while (value);
  return new Uint8Array(out);
}

function concatBytes(parts) {
  var size = parts.reduce(function (n, p) { return n + p.length; }, 0);
  var out = new Uint8Array(size), at = 0;
  parts.forEach(function (p) { out.set(p, at); at += p.length; });
  return out;
}

// Canonical one-block UnixFS file:
//   PBNode.Data = UnixFS.Data { Type: File(2), Data: <bytes>, filesize: <length> }
// There are no PBLinks because project/tier JSON is intentionally small enough for one block.
export function unixFsFileBlock(content) {
  var data = content instanceof Uint8Array ? content : new Uint8Array(content || []);
  var unixFs = concatBytes([
    new Uint8Array([0x08, 0x02]), // field 1 (Type), varint File(2)
    new Uint8Array([0x12]), varintBytes(data.length), data, // field 2 (Data)
    new Uint8Array([0x18]), varintBytes(data.length), // field 3 (filesize)
  ]);
  return concatBytes([new Uint8Array([0x0a]), varintBytes(unixFs.length), unixFs]); // PBNode field 1 (Data)
}

// Decode a base58 (Bitcoin alphabet) string to a Uint8Array. Throws on a non-alphabet character.
export function base58Decode(str) {
  var bytes = [0];
  for (var i = 0; i < str.length; i++) {
    var value = B58_ALPHABET.indexOf(str[i]);
    if (value === -1) throw new Error('Invalid base58 character: ' + str[i]);
    var carry = value;
    for (var j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  // Leading '1's in base58 are leading zero bytes.
  for (var k = 0; k < str.length && str[k] === '1'; k++) bytes.push(0);
  return new Uint8Array(bytes.reverse());
}

function base58Encode(bytes) {
  var digits = [0];
  for (var i = 0; i < bytes.length; i++) {
    var carry = bytes[i];
    for (var j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry) { digits.push(carry % 58); carry = Math.floor(carry / 58); }
  }
  var out = '';
  for (var z = 0; z < bytes.length && bytes[z] === 0; z++) out += '1';
  for (var k = digits.length - 1; k >= 0; k--) out += B58_ALPHABET[digits[k]];
  return out;
}

// Decode a CIDv1 base32 multibase string ("baf…") to bytes.
function base32Decode(str) {
  var s = String(str || '').trim();
  if (!s || s[0].toLowerCase() !== 'b') throw new Error('Unsupported CIDv1 multibase: ' + s.slice(0, 8) + '…');
  s = s.slice(1).toLowerCase().replace(/=+$/, '');
  var out = [];
  var bits = 0, value = 0;
  for (var i = 0; i < s.length; i++) {
    var idx = B32_ALPHABET.indexOf(s[i]);
    if (idx === -1) throw new Error('Invalid base32 character: ' + s[i]);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

function readVarint(bytes, offset) {
  var value = 0, shift = 0;
  for (var i = offset; i < bytes.length; i++) {
    var b = bytes[i];
    value += (b & 0x7f) * Math.pow(2, shift);
    if ((b & 0x80) === 0) return { value: value, offset: i + 1 };
    shift += 7;
    if (shift > 49) throw new Error('CID varint is too large');
  }
  throw new Error('Truncated CID varint');
}

function cidV1Parts(cid) {
  var raw = base32Decode(cid);
  var v = readVarint(raw, 0);
  if (v.value !== 1) throw new Error('Unsupported CID version: ' + v.value);
  var codec = readVarint(raw, v.offset);
  var mhCode = readVarint(raw, codec.offset);
  var mhLen = readVarint(raw, mhCode.offset);
  if (mhCode.value !== 0x12 || mhLen.value !== 32) {
    throw new Error('Only sha2-256/32-byte IPFS hashes are supported; got multihash 0x' + mhCode.value.toString(16) + '/' + mhLen.value);
  }
  if (mhLen.offset + mhLen.value !== raw.length) throw new Error('Unexpected CIDv1 multihash length');
  return { codec: codec.value, digest: raw.slice(mhLen.offset, mhLen.offset + mhLen.value) };
}

function digestToCidV0(digest) {
  return base58Encode(concatBytes([new Uint8Array([0x12, 0x20]), digest]));
}

function dagPbUriFromRawUpload(uri) {
  var cid = bareCid(uri);
  if (!cid || cid[0].toLowerCase() !== 'b') throw new Error('Pinata v3 returned an unexpected CID for metadata.');
  var parts = cidV1Parts(cid);
  if (parts.codec !== 0x55) {
    throw new Error('Pinata v3 did not preserve the metadata block as a raw CID; refusing an unsafe onchain hash.');
  }
  return 'ipfs://' + digestToCidV0(parts.digest);
}

// Strip "ipfs://" / gateway prefixes and any path, returning the bare CID.
function bareCid(uri) {
  if (!uri) return '';
  var s = String(uri).trim();
  if (s.indexOf('ipfs://') === 0) s = s.slice('ipfs://'.length);
  else if (/^https?:\/\//i.test(s)) {
    try {
      var u = new URL(s);
      var m = u.pathname.match(/\/ipfs\/([^/?#]+)/i);
      if (m) return m[1];
      var sub = (u.hostname || '').split('.')[0];
      if (/^(Qm|ba)/i.test(sub)) return sub;
    } catch (_) {}
  }
  var slash = s.indexOf('/');
  if (slash !== -1) s = s.slice(0, slash);
  return s;
}

// Encode an IPFS URI into the bytes32 the 721 hook stores (JB721TierConfig.encodedIpfsUri).
// CIDv0 = base58(0x12 0x20 <32-byte sha256 digest>); CIDv1 = multibase + multicodec + the same multihash.
// In both cases the hook stores only the 32-byte sha2-256 digest and reconstructs a CIDv0-style URL onchain.
export function encodeIpfsUriToBytes32(uri) {
  var cid = bareCid(uri);
  if (!cid) return '0x0000000000000000000000000000000000000000000000000000000000000000';
  var digest;
  if (cid.slice(0, 2) === 'Qm') {
    var raw = base58Decode(cid);
    if (raw.length !== 34 || raw[0] !== 0x12 || raw[1] !== 0x20) {
      throw new Error('Unexpected CIDv0 multihash for: ' + cid.slice(0, 8) + '…');
    }
    digest = raw.slice(2);
  } else if (cid[0] && cid[0].toLowerCase() === 'b') {
    var parts = cidV1Parts(cid);
    // The hook cannot preserve a CIDv1 codec. It always reconstructs bytes32 as DAG-PB/CIDv0, so accepting a raw
    // file CID here creates a permanently malformed token URI. pinJson() returns a compatible Qm CID instead.
    if (parts.codec !== 0x70) {
      throw new Error('Raw CIDv1 metadata cannot be stored in the 721 bytes32 URI slot; pin it as DAG-PB/CIDv0 first.');
    }
    digest = parts.digest;
  } else {
    throw new Error('Only CIDv0 (Qm…) or CIDv1 base32 (baf…) IPFS hashes are supported; got: ' + cid.slice(0, 8) + '…');
  }
  return bytesToHex(digest); // 32-byte sha256 digest → 0x…
}
