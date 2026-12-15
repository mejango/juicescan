// API status is not an onchain receipt. After the bundle/tx UUID and echoed-request bindings pass, fetch every
// reported destination transaction from its expected chain and match the exact outer `{to,input,value}` plus a
// successful receipt. A compromised status endpoint therefore cannot clear a paid receipt with invented hashes.
export async function verifyDestinationReceipts(expectedTransactions, records, clientFactory, {
  relayrRequestFingerprint, relayrDestinationHash, sanitizedRelayrSafeExecution,
  decodeSafeExecRelayrTx, hasExactSafeExecutionSuccess, readSafeUintBounded,
}) {
  var expected = Array.isArray(expectedTransactions) ? expectedTransactions : [];
  var results = Array.isArray(records) ? records : [];
  if (!expected.length || expected.length !== results.length) {
    throw new Error('Relayr completion does not match the submitted transaction count.');
  }
  var seenHashes = new Set();
  await Promise.all(results.map(async function (record, index) {
    var binding = expected[index];
    var request = record && record.request;
    if (!binding || !request || Number(binding.chain) !== Number(request.chain) || relayrRequestFingerprint(request) !== String(binding.requestHash || '').toLowerCase()) {
      throw new Error('The saved Relayr transaction binding does not match the reviewed request.');
    }
    var hash = String(relayrDestinationHash(record) || '');
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('Relayr did not return a valid destination transaction hash.');
    var receiptKey = Number(request.chain) + ':' + hash.toLowerCase();
    if (seenHashes.has(receiptKey)) throw new Error('Relayr returned the same destination transaction for multiple submitted entries.');
    seenHashes.add(receiptKey);
    var client = clientFactory(Number(request.chain));
    if (!client || typeof client.getTransaction !== 'function' || typeof client.getTransactionReceipt !== 'function' || typeof client.getBlock !== 'function') {
      throw new Error('The destination RPC cannot verify Relayr completion.');
    }
    var loaded = await Promise.all([
      client.getTransaction({ hash: hash }),
      client.getTransactionReceipt({ hash: hash }),
    ]);
    var transaction = loaded[0], receipt = loaded[1];
    if (!receipt || receipt.status !== 'success' || !transaction || !transaction.to
        || String(receipt.transactionHash).toLowerCase() !== hash.toLowerCase()
        || String(transaction.hash).toLowerCase() !== hash.toLowerCase()
        || typeof receipt.blockNumber !== 'bigint' || receipt.blockNumber !== transaction.blockNumber
        || !/^0x[0-9a-f]{64}$/i.test(receipt.blockHash) || String(transaction.blockHash).toLowerCase() !== receipt.blockHash.toLowerCase()
        || String(transaction.to).toLowerCase() !== String(request.target || '').toLowerCase()
        || String(transaction.input || transaction.data || '').toLowerCase() !== String(request.data || '0x').toLowerCase()
        || BigInt(transaction.value || 0) !== BigInt(request.value || 0)) {
      throw new Error('Relayr’s destination transaction does not match the reviewed request on chain ' + request.chain + '.');
    }
    var block = await client.getBlock({ blockNumber: receipt.blockNumber });
    if (!block || block.number !== receipt.blockNumber || String(block.hash).toLowerCase() !== receipt.blockHash.toLowerCase()) {
      throw new Error('The Relayr destination receipt is no longer on the canonical chain.');
    }
    // A forwarder batch (executeBatch) does not revert when one of its calls fails: every request must have logged
    // ExecutedForwardRequest(signer, nonce, success = true).
    var input = String(request.data || '').toLowerCase();
    if (input.slice(0, 10) === '0xccf96b4a') {
      var ran = (receipt.logs || []).filter(function (log) {
        return String(log.address).toLowerCase() === String(request.target).toLowerCase()
          && String(log.topics && log.topics[0]).toLowerCase() === '0x842fb24a83793558587a3dab2be7674da4a51d09c5542d6dd354e5d0ea70813c';
      });
      if (ran.length !== Number(BigInt('0x' + input.slice(138, 202)))
          || ran.some(function (log) { return !/1$/.test(String(log.data)); })) {
        throw new Error('A call inside the relayed batch failed on chain ' + request.chain + '.');
      }
    }
    var safeProof = sanitizedRelayrSafeExecution(binding.result);
    if (binding.result && !safeProof) throw new Error('The saved Relayr Safe execution proof is malformed.');
    if (safeProof) {
      if (String(request.target || '').toLowerCase() !== safeProof.safe || BigInt(request.value || 0) !== 0n) {
        throw new Error('The saved Relayr Safe execution proof does not match its outer request.');
      }
      var decoded = decodeSafeExecRelayrTx(Number(request.chain), safeProof.safe, request.data, safeProof.nonce);
      if (String(decoded.safeTxHash).toLowerCase() !== safeProof.safeTxHash) {
        throw new Error('The saved Relayr Safe transaction hash does not match its exact execution calldata.');
      }
      if (!hasExactSafeExecutionSuccess(receipt.logs, safeProof.safe, safeProof.safeTxHash)) {
        throw new Error('The Safe did not emit ExecutionSuccess for the reviewed transaction.');
      }
      var liveNonce = BigInt(await readSafeUintBounded(client, safeProof.safe, 'nonce'));
      if (liveNonce <= BigInt(safeProof.nonce)) throw new Error('The Safe nonce did not advance after Relayr execution.');
    }
  }));
  return true;
}
