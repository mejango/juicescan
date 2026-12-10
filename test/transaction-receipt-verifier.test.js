import { walletInvocationFor } from './wallet-invocation-fixture.js';
import {beforeEach,expect,it,vi} from 'vitest';
import './web-locks.js';
const h=vi.hoisted(()=>({wallet:null,client:null,safe:false,account:'0x1111111111111111111111111111111111111111',propose:vi.fn()}));
vi.mock('../src/wallet.js',async original=>({...await original(),invokeWallet:(...args)=>walletInvocationFor(h)(...args),getAccount:()=>h.account,getWalletClient:()=>h.wallet,createPublicClientForChain:()=>h.client,isSafeConnected:()=>h.safe,proposeSafeTransactions:(txs)=>h.propose(txs),waitForSafeInitialization:async()=>{}}));
import {setViewAs,clearViewAs} from '../src/view-as.js';
import {executeTransaction} from '../src/component-base.js';
import {buildPayTx, build721PayMetadata} from '../src/pay-prepare.js';
import {encodeFunctionData} from 'viem';
const hash='0x'+'a'.repeat(64),receipt={status:'success',blockNumber:10n,transactionHash:hash};
const args={chainId:8453,address:'0x2222222222222222222222222222222222222222',abi:[{type:'function',name:'noop',inputs:[],outputs:[],stateMutability:'nonpayable'}],functionName:'noop',args:[],skipConfirm:true};
beforeEach(()=>{clearViewAs();h.account='0x1111111111111111111111111111111111111111';h.safe=false;h.propose=vi.fn(async()=>hash);h.wallet={getChainId:vi.fn(async()=>8453),writeContract:vi.fn(async()=>hash)};h.client={simulateContract:vi.fn(async request=>({request})),estimateContractGas:vi.fn(async()=>100n),getTransactionReceipt:vi.fn(async()=>receipt)};});
it.each(['ordinary payment', 'shop purchase', 'held-fee processing'])('selects the fee-return review for %s', async action => {
 const token = '0x000000000000000000000000000000000000EEEe';
 const metadata = action === 'shop purchase' ? build721PayMetadata({metadataIdTarget: args.address, tierIdsToMint: [5]}) : '0x';
 const payment = buildPayTx({chainId: args.chainId, terminal: args.address, projectId: 4n, token, amount: 2n, beneficiary: h.account, metadata});
 const processFees = action === 'held-fee processing';
 const call = processFees ? {...payment, functionName: 'processHeldFeesOf', args: [4n, token, 1n], value: 0n} : payment;
 const showNext = vi.fn(async () => ({ok: false}));
 executeTransaction({...call, confirmSession: {showNext}});
 await vi.waitFor(() => expect(showNext).toHaveBeenCalledOnce());
 const [payload, options] = showNext.mock.calls[0];
 expect(payload.calldata).toBe(encodeFunctionData(call));
 if (processFees) expect(options.feeCall).toEqual({chainId: args.chainId, from: h.account, to: args.address, data: payload.calldata, value: 0n});
 else expect(options.feeCall).toBeUndefined();
 expect(h.wallet.writeContract).not.toHaveBeenCalled();
});
it('awaits optional effect verification before reporting success',async()=>{
 let finish;const verifyReceipt=vi.fn(()=>new Promise(resolve=>finish=resolve)),onSuccess=vi.fn();
 executeTransaction({...args,verifyReceipt,onSuccess});
 await vi.waitFor(()=>expect(verifyReceipt).toHaveBeenCalledWith(receipt));
 expect(onSuccess).not.toHaveBeenCalled();finish();
 await vi.waitFor(()=>expect(onSuccess).toHaveBeenCalledTimes(1));
 expect(onSuccess.mock.calls[0][1].receipt).toBe(receipt);
 expect(h.wallet.writeContract).toHaveBeenCalledTimes(1);
});
it('keeps a submitted action pending if receipt effects cannot be verified, without another send',async()=>{
 const onSuccess=vi.fn(),onError=vi.fn(),onStatus=vi.fn();
 executeTransaction({...args,verifyReceipt:async()=>{throw new Error('Receipt binding unavailable')},onSuccess,onError,onStatus});
 await vi.waitFor(()=>expect(onStatus).toHaveBeenCalledWith(expect.any(String),'pending',expect.objectContaining({hash,trackingError:true})));
 expect(onSuccess).not.toHaveBeenCalled();expect(onError).not.toHaveBeenCalled();expect(h.wallet.writeContract).toHaveBeenCalledTimes(1);
});
it('preserves ordinary execution when no receipt verifier is supplied',async()=>{
 const onSuccess=vi.fn();executeTransaction({...args,onSuccess});
 await vi.waitFor(()=>expect(onSuccess).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({phase:'done',hash})));
 expect(h.wallet.writeContract).toHaveBeenCalledTimes(1);
});

it('awaits durable reservation after simulation before the main wallet send',async()=>{
 let reserve;const onSending=vi.fn(()=>new Promise(resolve=>reserve=resolve)),onSuccess=vi.fn();
 executeTransaction({...args,onSending,onSuccess});
 await vi.waitFor(()=>expect(onSending).toHaveBeenCalledTimes(1));
 expect(h.client.simulateContract).toHaveBeenCalledTimes(1);expect(h.wallet.writeContract).not.toHaveBeenCalled();
 reserve();await vi.waitFor(()=>expect(onSuccess).toHaveBeenCalledTimes(1));
 expect(h.wallet.writeContract).toHaveBeenCalledTimes(1);
});
it('does not send when durable reservation refuses the reviewed attempt',async()=>{
 const onError=vi.fn();executeTransaction({...args,onSending:async()=>{throw new Error('Recovery storage unavailable')},onError});
 await vi.waitFor(()=>expect(onError).toHaveBeenCalledWith('Recovery storage unavailable',expect.any(Object)));
 expect(h.wallet.writeContract).not.toHaveBeenCalled();
});
it('awaits durable reservation before a Safe proposal and reports it as proposed, never as success',async()=>{
 h.safe=true;let reserve;const onSending=vi.fn(()=>new Promise(resolve=>reserve=resolve)),onSuccess=vi.fn(),onProposed=vi.fn();
 executeTransaction({...args,onSending,onSuccess,onProposed});
 await vi.waitFor(()=>expect(onSending).toHaveBeenCalledTimes(1));expect(h.propose).not.toHaveBeenCalled();
 reserve();await vi.waitFor(()=>expect(onProposed).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({phase:'proposed',safeTxHash:hash})));
 expect(h.propose).toHaveBeenCalledTimes(1);expect(h.wallet.writeContract).not.toHaveBeenCalled();expect(onSuccess).not.toHaveBeenCalled();
});
it('gives a caller without a proposal handler the proposal as a pending status',async()=>{
 h.safe=true;const onStatus=vi.fn(),onSuccess=vi.fn();
 executeTransaction({...args,onStatus,onSuccess});
 await vi.waitFor(()=>expect(onStatus).toHaveBeenCalledWith(expect.stringContaining('Proposed to your Safe'),'pending',expect.objectContaining({phase:'proposed',safeTxHash:hash})));
 expect(onSuccess).not.toHaveBeenCalled();
});
it('does not propose to a Safe when durable reservation fails',async()=>{
 h.safe=true;const onError=vi.fn();executeTransaction({...args,onSending:async()=>{throw new Error('Recovery storage unavailable')},onError});
 await vi.waitFor(()=>expect(onError).toHaveBeenCalledWith('Recovery storage unavailable',expect.any(Object)));expect(h.propose).not.toHaveBeenCalled();
});
it('reports a known pre-wallet abort after reservation when the network changed',async()=>{
 h.wallet.getChainId.mockResolvedValueOnce(8453).mockResolvedValueOnce(1);
 const onBeforeWriteAborted=vi.fn(),onError=vi.fn();executeTransaction({...args,onSending:async()=>{},onBeforeWriteAborted,onError});
 await vi.waitFor(()=>expect(onBeforeWriteAborted).toHaveBeenCalledWith(expect.objectContaining({chainId:8453,account:expect.any(String)})));
 expect(h.wallet.writeContract).not.toHaveBeenCalled();expect(onError).toHaveBeenCalled();
});
it('releases only explicit wallet refusal and retains an ambiguous wallet answer',async()=>{
 const onWriteRejected=vi.fn(),onError=vi.fn();h.wallet.writeContract.mockRejectedValueOnce(Object.assign(new Error('Rejected'),{code:4001}));
 executeTransaction({...args,onSending:async()=>{},onWriteRejected,onError});
 await vi.waitFor(()=>expect(onWriteRejected).toHaveBeenCalledTimes(1));
 h.wallet.writeContract.mockRejectedValueOnce(new Error('Wallet connection disappeared'));
 executeTransaction({...args,onSending:async()=>{},onWriteRejected,onError});
 await vi.waitFor(()=>expect(onError).toHaveBeenCalledTimes(2));expect(onWriteRejected).toHaveBeenCalledTimes(1);
});
it.each(['account','view','route'])('refuses %s changes while the final network read is pending',async(kind)=>{
 let finish;h.wallet.getChainId.mockResolvedValueOnce(8453).mockImplementationOnce(()=>new Promise(resolve=>finish=resolve));
 const onBeforeWriteAborted=vi.fn(),onError=vi.fn();executeTransaction({...args,onSending:async()=>{},onBeforeWriteAborted,onError});
 await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
 if(kind==='account')h.account=args.address;else if(kind==='view')setViewAs(args.address);else h.safe=true;
 finish(8453);await vi.waitFor(()=>expect(onBeforeWriteAborted).toHaveBeenCalledTimes(1));expect(h.wallet.writeContract).not.toHaveBeenCalled();expect(h.propose).not.toHaveBeenCalled();
});
it('does not propose a prepared call on a different Safe chain',async()=>{
 h.safe=true;h.wallet.getChainId.mockResolvedValue(1);const onBeforeWriteAborted=vi.fn(),onError=vi.fn();
 executeTransaction({...args,onSending:async()=>{},onBeforeWriteAborted,onError});
 await vi.waitFor(()=>expect(onBeforeWriteAborted).toHaveBeenCalledTimes(1));expect(h.propose).not.toHaveBeenCalled();expect(h.wallet.writeContract).not.toHaveBeenCalled();
});
it.each(['account','view','route'])('refuses Safe %s changes while the final network read is pending',async(kind)=>{
 h.safe=true;let finish;h.wallet.getChainId.mockImplementation(()=>new Promise(resolve=>finish=resolve));const onBeforeWriteAborted=vi.fn();
 executeTransaction({...args,onSending:async()=>{},onBeforeWriteAborted});await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
 if(kind==='account')h.account=args.address;else if(kind==='view')setViewAs(args.address);else h.safe=false;
 finish(8453);await vi.waitFor(()=>expect(onBeforeWriteAborted).toHaveBeenCalledTimes(1));expect(h.propose).not.toHaveBeenCalled();expect(h.wallet.writeContract).not.toHaveBeenCalled();
});
it('preserves ordinary Safe approval-plus-payment batches',async()=>{
 h.safe=true;const onProposed=vi.fn();executeTransaction({...args,tokenAddr:args.address,spenderAddr:args.address,approvalAmount:10n,onProposed});
 await vi.waitFor(()=>expect(onProposed).toHaveBeenCalledTimes(1));expect(h.propose.mock.calls[0][0]).toHaveLength(2);
});
it('proposes only the native requested call after sufficient separate approval',async()=>{
 h.safe=true;h.client.readContract=vi.fn(async()=>10n);const onProposed=vi.fn();
 executeTransaction({...args,expectedSafe:true,safeSingleCall:true,tokenAddr:args.address,spenderAddr:args.address,approvalAmount:10n,onProposed});
 await vi.waitFor(()=>expect(onProposed).toHaveBeenCalledTimes(1));expect(h.propose.mock.calls[0][0]).toHaveLength(1);
 expect(h.client.readContract).toHaveBeenCalledWith(expect.objectContaining({functionName:'allowance',args:[h.account,args.address]}));
});
it('does not reserve or propose native payment before the separate approval is verified',async()=>{
 h.safe=true;h.client.readContract=vi.fn(async()=>0n);const onSending=vi.fn(),onError=vi.fn();
 executeTransaction({...args,expectedSafe:true,safeSingleCall:true,tokenAddr:args.address,spenderAddr:args.address,approvalAmount:10n,onSending,onError});
 await vi.waitFor(()=>expect(onError).toHaveBeenCalled());expect(h.propose).not.toHaveBeenCalled();expect(onSending).not.toHaveBeenCalled();
});
it('does not change a saved direct route into a Safe proposal during review',async()=>{
 h.safe=true;const onError=vi.fn(),onSending=vi.fn();executeTransaction({...args,expectedSafe:false,onSending,onError});
 await vi.waitFor(()=>expect(onError).toHaveBeenCalledWith('Wallet route changed. Review the transaction again.'));expect(h.propose).not.toHaveBeenCalled();expect(onSending).not.toHaveBeenCalled();
});

it('rechecks reviewed context after a confirmed approval and refuses the NFT send if it changed',async()=>{
 h.client.readContract=vi.fn(async call=>call.blockNumber==null?0n:10n);
 const reverify=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Reviewed voting recipient changed'));
 const onError=vi.fn();
 executeTransaction({...args,tokenAddr:args.address,spenderAddr:args.address,approvalAmount:10n,reverify,onError});
 await vi.waitFor(()=>expect(onError).toHaveBeenCalledWith('Reviewed voting recipient changed',expect.any(Object)));
 expect(reverify).toHaveBeenCalledTimes(2);expect(h.wallet.writeContract).toHaveBeenCalledTimes(1);
 expect(h.wallet.writeContract.mock.calls[0][0].functionName).toBe('approve');
});
it('simulates at the newer verified snapshot after an approval instead of anchoring to older approval state',async()=>{
 h.client.readContract=vi.fn(async call=>call.blockNumber==null?0n:10n);
 const reverify=vi.fn().mockResolvedValueOnce({simulationBlockNumber:9n}).mockResolvedValueOnce({simulationBlockNumber:22n}),onSuccess=vi.fn();
 executeTransaction({...args,tokenAddr:args.address,spenderAddr:args.address,approvalAmount:10n,reverify,onSuccess});
 await vi.waitFor(()=>expect(onSuccess).toHaveBeenCalledTimes(1));
 expect(h.client.simulateContract.mock.calls.find(([call])=>call.functionName==='noop')[0].blockNumber).toBe(22n);
});

it.each([false,true])('rechecks native cart intent after the final wallet network await (Safe=%s)', async safe => {
 h.safe=safe;let finish;let valid=true;
 if(safe) h.wallet.getChainId.mockImplementation(()=>new Promise(resolve=>finish=resolve));
 else h.wallet.getChainId.mockResolvedValueOnce(8453).mockImplementationOnce(()=>new Promise(resolve=>finish=resolve));
 const onBeforeWriteAborted=vi.fn(),onError=vi.fn();
 executeTransaction({...args,onSending:async()=>{},assertWriteState:()=>{if(!valid)throw new Error('Cart or payment mode changed');},onBeforeWriteAborted,onError});
 await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));valid=false;finish(8453);
 await vi.waitFor(()=>expect(onBeforeWriteAborted).toHaveBeenCalledTimes(1));
 expect(h.wallet.writeContract).not.toHaveBeenCalled();expect(h.propose).not.toHaveBeenCalled();
});
it('guards a native prerequisite approval after its final wallet network await', async()=>{
 h.client.readContract=vi.fn(async()=>0n);let finish;let valid=true;
 h.wallet.getChainId.mockResolvedValueOnce(8453).mockImplementationOnce(()=>new Promise(resolve=>finish=resolve));
 const onError=vi.fn();
 executeTransaction({...args,tokenAddr:args.address,spenderAddr:args.address,approvalAmount:10n,assertWriteState:()=>{if(!valid)throw new Error('Cart changed');},onError});
 await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));valid=false;finish(8453);
 await vi.waitFor(()=>expect(onError).toHaveBeenCalled());expect(h.wallet.writeContract).not.toHaveBeenCalled();
});

it('invokes approval synchronously after the native intent guard without a promise gap', async()=>{
 h.client.readContract=vi.fn(async call=>call.blockNumber==null?0n:10n);let valid=true;let validAtApproval;
 h.wallet.writeContract.mockImplementation(async request=>{if(request.functionName==='approve')validAtApproval=valid;return hash;});
 const onError=vi.fn();
 executeTransaction({...args,tokenAddr:args.address,spenderAddr:args.address,approvalAmount:10n,assertWriteState:()=>{if(!valid)throw new Error('Changed');queueMicrotask(()=>{valid=false;});},onError});
 await vi.waitFor(()=>expect(validAtApproval).toBe(true));
 await vi.waitFor(()=>expect(onError).toHaveBeenCalled());expect(h.wallet.writeContract).toHaveBeenCalledTimes(1);
});
it('passes the failure itself to the caller, and never replays a mined revert at its block',async()=>{
 h.client.getTransactionReceipt=vi.fn(async()=>({...receipt,status:'reverted'}));
 const onError=vi.fn();executeTransaction({...args,onError});
 await vi.waitFor(()=>expect(onError).toHaveBeenCalledTimes(1));
 expect(onError.mock.lastCall[1].error.onchainRevert).toBe(true);
 expect(h.client.simulateContract).toHaveBeenCalledTimes(1);
 expect(h.wallet.writeContract).toHaveBeenCalledTimes(1);
});
it('names a failure with describeFailure in the open dialog and to the caller',async()=>{
 h.client.simulateContract=vi.fn(async()=>{throw Object.assign(new Error('Execution reverted.'),{data:'0x8dc14446'});});
 const onError=vi.fn(),describeFailure=vi.fn(error=>error.data==='0x8dc14446'?'Paused.':null);
 executeTransaction({...args,onError,describeFailure});
 await vi.waitFor(()=>expect(onError).toHaveBeenCalledWith('Paused.',expect.objectContaining({error:expect.any(Error)})));
 expect(h.wallet.writeContract).not.toHaveBeenCalled();
});

it('retains a semantic proof failure through held receipt recovery without a second send', async () => {
 localStorage.clear();
 h.client.getTransaction=vi.fn(async()=>({hash,from:h.account,nonce:7,blockNumber:10n}));
 h.client.getTransactionCount=vi.fn(async()=>8);
 const verifyReceipt=vi.fn(async()=>{const error=new Error('intermediate ruleset skipped');error.code='RULESET_ORDER_UNVERIFIED';throw error;});
 const onError=vi.fn(),onSuccess=vi.fn();
 executeTransaction({...args,verifyReceipt,onError,onSuccess});
 await vi.waitFor(()=>expect(onError).toHaveBeenCalledWith(expect.stringContaining('intermediate ruleset skipped'),expect.objectContaining({submittedHash:hash})));
 expect(onSuccess).not.toHaveBeenCalled();
 const retriedError=vi.fn();
 vi.resetModules();
 const {executeTransaction:recoveredExecute}=await import('../src/component-base.js');
 recoveredExecute({...args,verifyReceipt,onError:retriedError,onSuccess});
 await vi.waitFor(()=>expect(retriedError).toHaveBeenCalledWith(expect.stringContaining('effects are not verified'),expect.objectContaining({submittedHash:hash})));
 expect(onSuccess).not.toHaveBeenCalled();
 expect(verifyReceipt).toHaveBeenCalledTimes(2);
 expect(h.wallet.writeContract).toHaveBeenCalledTimes(1);
});

it('reports a proven no-send abort when schedule expiry crosses the final network await', async () => {
 localStorage.clear();
 let currentTime=Date.now(),finish;
 const clock=vi.spyOn(Date,'now').mockImplementation(()=>currentTime);
 const validUntil=Math.floor(currentTime/1000)+300;
 h.wallet.getChainId.mockResolvedValueOnce(8453).mockImplementationOnce(()=>new Promise(resolve=>finish=resolve));
 const {assertScheduleFresh}=await import('../src/ruleset-schedule.js');
 const onBeforeWriteAborted=vi.fn(),onError=vi.fn();
 try {
  executeTransaction({...args,onSending:async()=>{},assertWriteState:()=>assertScheduleFresh(validUntil),onBeforeWriteAborted,onError});
  await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
  currentTime+=400000;finish(8453);
  await vi.waitFor(()=>expect(onBeforeWriteAborted).toHaveBeenCalledTimes(1));
  expect(h.wallet.writeContract).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith(expect.stringContaining('schedule expired'),expect.objectContaining({submittedHash:null}));
 } finally {clock.mockRestore();}
});
