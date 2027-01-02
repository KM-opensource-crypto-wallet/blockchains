import {ethers, FetchRequest, JsonRpcProvider, Transaction} from 'ethers';
import {signTypedData as metamaskSignTypedData} from '@metamask/eth-sig-util';
import {showToast} from 'utils/toast';
import {
  BATCH_TRANSACTION_CONTRACT_ADDRESS,
  CHAIN_CONFIG,
  CHAIN_ID,
  GAS_ORACLE_CONTRACT_ADDRESS,
  IS_SANDBOX,
} from 'dok-wallet-blockchain-networks/config/config';
import erc20Abi from 'dok-wallet-blockchain-networks/abis/erc20.json';
import bep20Abi from 'dok-wallet-blockchain-networks/abis/bep20.json';
import gasOracleAbi from 'dok-wallet-blockchain-networks/abis/opbnb_gas_oracle.json';
import BigNumber from 'bignumber.js';
import {EvmServices} from 'dok-wallet-blockchain-networks/service/evmServices';
import {parseEvmTypedDataParam} from 'dok-wallet-blockchain-networks/helper/evmTypedDataReview';
import {
  isPendingPaymentRecord,
  isSamePendingPayment,
  isSettledBy,
  getLocallySignedEvmTransaction,
  rememberLocallySignedEvmTransaction,
} from 'dok-wallet-blockchain-networks/helper/pendingPayment';
import {
  getFreeRPCUrl,
  getPremiumRPCUrl,
} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {
  getRpcSessionHeaders,
  isRpcProxyUrl,
  refreshSessionForReplay,
} from 'dok-wallet-blockchain-networks/rpcUrls/rpcSession';
import {
  convertToSmallAmount,
  deleteItemAtIndex,
  getExplorerTxUrl,
  isEip1559NotSupported,
  isEip7702SupportedChain,
  isLayer2Chain,
  isSwapBlockingError,
  isValidEVMTransactionHash,
  parseBalance,
  sleep,
  SWAP_QUOTE_EXPIRED_ERROR,
  validateNumber,
} from 'dok-wallet-blockchain-networks/helper';
import {
  PERMIT2_ABI,
  refuseSwapOutflows,
  refuseUnpaidEvmSwap,
  refuseUnsafeEvmSwap,
  requirePermit2,
  SWAP_REFUSED_PREFIX,
} from 'dok-wallet-blockchain-networks/helper/swapTxGuard';
import {parseEvmSimulation} from 'dok-wallet-blockchain-networks/helper/walletConnectAssetChanges';
import axios from 'axios';
import {ErrorDecoder} from 'ethers-decode-error';
import {
  isMaybeSent,
  markMaybeSent,
  notSentError,
  TOKEN_DECIMALS_CHANGED_MESSAGE,
  TOKEN_NOT_MOVED_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {logger} from 'services/logger';
import {
  BATCH_MAX_CALLS,
  toEthersTransactionRequest,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {
  isCallReverted,
  isFailedCall,
} from 'dok-wallet-blockchain-networks/helper/evmCallError';
import {
  decodeBatchExecuteCalls,
  describeBatchExecuteError,
} from 'dok-wallet-blockchain-networks/helper/evmCalldata';
import {toTokenTransferFee} from 'dok-wallet-blockchain-networks/helper/tokenTransferFee';
import {
  limitSiteFee,
  limitSwapGas,
} from 'dok-wallet-blockchain-networks/helper/shownFee';
import {serverNameOf} from 'dok-wallet-blockchain-networks/helper/rpcUrlFilter';
import contractABI from 'dok-wallet-blockchain-networks/abis/contractABI.json';
import {EvmStakingProvider} from 'dok-wallet-blockchain-networks/service/stakingProvider';
import {hasWaitingAmount} from 'dok-wallet-blockchain-networks/service/coinStaking';

// Created on first decode so merely loading this module doesn't load ethers.
let errorDecoderInstance;
const errorDecoder = {
  decode: e => (errorDecoderInstance ??= ErrorDecoder.create()).decode(e),
};

const BATCH_EXECUTE_SELECTOR = '0x3f707e6b';
// EIP-7702: an account delegated to X has the code 0xef0100 || X.
const EIP7702_DELEGATION_PREFIX = '0xef0100';
// Created on first batch estimate, like errorDecoderInstance.
let batchExecuteInterface;

// Placeholder 65-byte signature used only to size the tx for GasPriceOracle
// getL1Fee. Arbitrary high-entropy bytes; `s` kept in the low half so ethers
// accepts it as canonical.
const L1_FEE_PLACEHOLDER_SIGNATURE_R =
  '0x8a3d1f7e2b9c4056d7e1a2f3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7';
const L1_FEE_PLACEHOLDER_SIGNATURE_S =
  '0x1b6e9d2c5f8a3b7e4d1c0f9a8b7e6d5c4b3a29181706f5e4d3c2b1a09f8e7d6c';

const UNSTAKE_FUNCTION_KEYWORDS = [
  'unstake',
  'undelegate',
  'unfreeze',
  'withdraw',
  'exit',
  'redeem',
];
const STAKE_FUNCTION_KEYWORDS = [
  'stake',
  'delegate',
  'freeze',
  'supply',
  'authorizeanddeposit',
  'deposit',
  'approve',
];

// A name as "pay.alice.bnb": up to ten parts, the last one starts with no digit
// (0.0.1234 is an account). The services that look names up get nothing else,
// because anything can be typed or pasted into the field of the receiver.
const MAX_NAME_LENGTH = 255;
const NAME_RE =
  /^(?:[^\s.,;:@/\\?#&=]{1,63}\.){1,9}[^\s\d.,;:@/\\?#&=][^\s.,;:@/\\?#&=]{0,62}$/;

const NFT_TRANSFER_SELECTORS = new Set([
  '0x42842e0e', // ERC721 safeTransferFrom(address,address,uint256)
  '0xb88d4fde', // ERC721 safeTransferFrom(address,address,uint256,bytes)
  '0xf242432a', // ERC1155 safeTransferFrom(address,address,uint256,uint256,bytes)
  '0x2eb2c2d6', // ERC1155 safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)
]);

const ERC20_SELECTORS = new Set([
  '0xa9059cbb', // transfer(address,uint256)
  '0x095ea7b3', // approve(address,uint256)
  '0x23b872dd', // transferFrom(address,address,uint256) — ambiguous, treat as non-NFT
]);

const APPROVAL_WOULD_FAIL_MESSAGE =
  'This approval would fail on the network, so it was not prepared. Check the token and try again.';
// Fixed gas used when the node cannot estimate an approval.
const APPROVAL_FALLBACK_GAS = 60000n;

// Gas for an approval estimate. A token that must first be reset to zero
// reverts here by design, and a lost answer says nothing about the call:
// both get the fixed amount. Any other revert means the approval would fail
// on chain and burn its fee, so no fee is quoted for it.
async function estimateApprovalGas(estimate, {needsReset} = {}) {
  try {
    return await estimate();
  } catch (error) {
    if (needsReset || !isCallReverted(error)) {
      return APPROVAL_FALLBACK_GAS;
    }
    console.warn('Approval estimate reverted', error?.shortMessage);
    throw new Error(APPROVAL_WOULD_FAIL_MESSAGE);
  }
}

// Some tokens (e.g. mainnet USDT) revert approve(spender, amount) when the
// current allowance is already non-zero, requiring approve(spender, 0) first.
// Detected empirically per-token via simulation rather than hardcoding addresses,
// since forks/other chains' USDT-likes vary.
async function needsAllowanceReset({
  evmProvider,
  contractAddress,
  from,
  spenderAddress,
  amountInWei,
}) {
  if (amountInWei === 0n) return false;

  const blockTag = await evmProvider.getBlockNumber();
  const tokenContract = new ethers.Contract(
    contractAddress,
    erc20Abi,
    evmProvider,
  );
  const currentAllowance = await tokenContract.allowance(from, spenderAddress, {
    blockTag,
  });
  if (currentAllowance === 0n) return false;

  const erc20Iface = new ethers.Interface(erc20Abi);
  const simulate = value =>
    evmProvider.call({
      from,
      to: contractAddress,
      data: erc20Iface.encodeFunctionData('approve', [spenderAddress, value]),
      blockTag,
    });

  let ret;
  try {
    ret = await simulate(amountInWei);
  } catch (err) {
    if (!isCallReverted(err)) throw err;
    await simulate(0n); // throws if approve(0) also reverts — surfaced to caller
    return true;
  }

  if (!ret || ret === '0x') return false; // void approve (non-conforming token)
  try {
    const [ok] = erc20Iface.decodeFunctionResult('approve', ret);
    return ok === false; // returns false without reverting
  } catch {
    return false; // non-conforming returndata, treat as void
  }
}

function getEVMTransactionType(item, isBatch, chainName) {
  if (isBatch) {
    return 'batch';
  }

  const toAddress = item?.to?.toLowerCase();
  const fromAddress = item?.from?.toLowerCase();
  const functionName = (item?.functionName || '').toLowerCase();
  const input = item?.input || '';
  const selector =
    input?.startsWith('0x') && input?.length >= 10
      ? input.slice(0, 10).toLowerCase()
      : '';
  const chainContracts = CHAIN_CONFIG[chainName]?.staking_contracts || {};
  const contractType = chainContracts[toAddress];

  if (contractType) {
    if (UNSTAKE_FUNCTION_KEYWORDS.some(kw => functionName.includes(kw))) {
      return 'unstake';
    }
    if (STAKE_FUNCTION_KEYWORDS.some(kw => functionName.includes(kw))) {
      return 'stake';
    }
    return 'smartContract';
  }

  // For ERC20 token transfers: when a staking contract sends tokens back to
  // the user (item.from = DeFi contract), it's an unstake operation.
  if (chainContracts[fromAddress]) {
    return 'unstake';
  }

  // NFT transfer detection — by unambiguous function selectors or safeTransferFrom name
  if (
    (selector && NFT_TRANSFER_SELECTORS.has(selector)) ||
    functionName.includes('safetransferfrom') ||
    functionName.includes('safebatchtransferfrom')
  ) {
    return 'nftTransfer';
  }

  // Non-trivial input data that isn't a plain ERC20 call → smart contract interaction
  if (selector && !ERC20_SELECTORS.has(selector)) {
    return 'smartContract';
  }

  // EIP-7702 delegation change — self-to-self, zero value, empty input on supported chains.
  // Etherscan does not expose the tx type field, so this heuristic is the only way to identify
  // type-4 (EIP-7702) delegation grant/revoke transactions in the explorer history.
  if (
    isEip7702SupportedChain(chainName) &&
    fromAddress &&
    toAddress &&
    fromAddress === toAddress &&
    (!input || input === '0x') &&
    (!item?.value || item?.value === '0' || item?.value === '0x0')
  ) {
    return 'delegationChange';
  }

  return 'regular';
}

function decodeBatchTotalAmount(input) {
  return decodeBatchExecuteCalls(input)
    .reduce((sum, call) => sum + BigInt(call.value), 0n)
    .toString();
}

const TRANSFER_SELECTOR = '0xa9059cbb'; // transfer(address,uint256)
const BALANCE_OF_SELECTOR = '0x70a08231'; // balanceOf(address)
// Transfer(address,address,uint256)
const TRANSFER_EVENT =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
let erc20TransferIface;
const erc20TransferInterface = {
  parseTransaction: tx =>
    (erc20TransferIface ??= new ethers.Interface(erc20Abi)).parseTransaction(
      tx,
    ),
};

// A batch sub-call transferring tokens carries native `value` 0; the real token
// amount + recipient live inside the sub-call `data`. Sum the inner transfer
// amounts whose target is the coin being viewed so token batches don't show 0.
// `receiver`: only the payments to this one, when the batch has any.
function decodeBatchTokenTransfer(input, contractAddress, receiver) {
  try {
    if (!contractAddress) {
      return null;
    }
    const calls = decodeBatchExecuteCalls(input);
    const target = contractAddress.toLowerCase();
    const payments = [];
    for (const call of calls) {
      const to = call.to.toLowerCase();
      const {data} = call;
      if (
        to === target &&
        typeof data === 'string' &&
        data.slice(0, 10).toLowerCase() === TRANSFER_SELECTOR
      ) {
        const inner = erc20TransferInterface.parseTransaction({data});
        payments.push({to: inner.args[0], amount: BigInt(inner.args[1])});
      }
    }
    const own = payments.filter(
      ({to}) => to.toLowerCase() === receiver?.toLowerCase(),
    );
    const shown = own.length ? own : payments;
    return shown.length
      ? {
          amount: shown.reduce((sum, {amount}) => sum + amount, 0n).toString(),
          to: shown[0].to,
          receivers: [...new Set(shown.map(({to}) => to))],
        }
      : null;
  } catch (e) {
    return null;
  }
}

const FEES_BY_RPC_CHAINS = Object.keys(CHAIN_CONFIG).filter(
  name => CHAIN_CONFIG[name].fees_by_rpc,
);
const TIMEOUT = 45000;
// supportsInterface(bytes4) with the ERC-721 interface id 0x80ac58cd.
const SUPPORTS_ERC721_CALL =
  '0x01ffc9a780ac58cd00000000000000000000000000000000000000000000000000000000';
// Confirmation budget when a caller passes no retries/interval.
const DEFAULT_WAIT_MS = 60000;
// Poll step when a caller passes a non-positive interval.
const DEFAULT_WAIT_INTERVAL_MS = 5000;

// ethers codes for a request whose answer was lost (timeout, HTTP error,
// connection dropped): the node may still have taken the transaction.
const BROADCAST_TRANSPORT_ERROR_CODES = new Set([
  'TIMEOUT',
  'SERVER_ERROR',
  'NETWORK_ERROR',
]);
// A node turned the signed transaction itself down: every node judges the
// same bytes the same way, so it was not sent, whatever another node did.
// "Nonce too low" is not one of them: it is also what a node says once this
// very transaction, taken by a node whose answer was lost, is in a block.
const BROADCAST_REFUSAL_CODES = new Set([
  'INSUFFICIENT_FUNDS',
  'REPLACEMENT_UNDERPRICED',
]);
const BROADCAST_REFUSAL_RE =
  /insufficient funds|underpriced|less than block base fee|intrinsic gas too low|tip higher than fee cap|higher than max fee per gas|exceeds block gas limit|invalid sender|invalid chain id/;
const isBroadcastRefusal = (error, message) =>
  BROADCAST_REFUSAL_CODES.has(error?.code) ||
  BROADCAST_REFUSAL_RE.test(message);
// Whether a node may have taken the transaction although its answer was lost:
// a timeout, a dropped connection, no answer or a 5xx. A rate limit (429) or
// any other 4xx means the node did not process the request.
const BROADCAST_RATE_LIMIT_RE = /\b429\b|too many requests|rate limit/;
const mayHaveTakenBroadcast = (error, message) => {
  // ethers puts the HTTP answer of a failed request on `response`.
  const status = error?.response?.statusCode ?? error?.status;
  if (
    (typeof status === 'number' && status < 500) ||
    BROADCAST_RATE_LIMIT_RE.test(
      (error?.shortMessage ?? error?.message ?? '').toLowerCase(),
    )
  ) {
    return false;
  }
  return (
    message.includes('missing response for request') ||
    BROADCAST_TRANSPORT_ERROR_CODES.has(error?.code)
  );
};

// ethers asks for the block number beside the broadcast and fails both when
// only that one gets no answer, although the node took the transaction.
const broadcastRaw = async (evmProvider, signedRaw) => {
  let blockNumberError = null;
  const {getBlockNumber} = evmProvider;
  evmProvider.getBlockNumber = async () => {
    try {
      return await getBlockNumber.call(evmProvider);
    } catch (e) {
      blockNumberError = e;
      return 0;
    }
  };
  let resp;
  try {
    resp = await evmProvider.broadcastTransaction(signedRaw);
  } finally {
    // The answer waits with this provider: a made-up 0 there makes ethers go
    // through every block since the first one, and the app stands still.
    evmProvider.getBlockNumber = getBlockNumber;
  }
  // Without the block number ethers cannot wait for this answer: the caller
  // then goes on with the hash.
  return {resp, isTakenOnly: !!blockNumberError};
};

const SWAP_TEST_RUN_UNANSWERED_MESSAGE =
  'The network did not answer the test run of this swap. Please try again.';

const INVALID_RECEIVER_MESSAGE =
  'The receiving address is missing or not valid. Nothing was sent.';
// An address somebody can have the key of. The zero address is well-formed, but
// what is sent there is lost.
const isZeroAddress = address =>
  ethers.isAddress(address) &&
  ethers.getAddress(address) === ethers.ZeroAddress;
const isReceiver = address =>
  typeof address === 'string' &&
  ethers.isAddress(address) &&
  !isZeroAddress(address);
const requireReceiver = address => {
  if (!isReceiver(address)) {
    throw notSentError(INVALID_RECEIVER_MESSAGE);
  }
};
const SEND_BALANCE_SHORT_MESSAGE =
  'Your balance no longer covers this amount and the network fee. Nothing was sent. Check the amount and try again.';
const NETWORK_FEE_UP_MESSAGE =
  'The network fee went up. Check the new fee and try again.';

// What a Speed up / Cancel quote signs: its gas limit and fee caps, as text.
const toQuotedFields = tx => {
  const quoted = {gasLimit: tx.gasLimit.toString()};
  for (const key of ['maxFeePerGas', 'maxPriorityFeePerGas', 'gasPrice']) {
    if (tx[key] != null) {
      quoted[key] = tx[key].toString();
    }
  }
  return quoted;
};

// These chains count the cost of posting to L1 as gas, so their estimate moves
// from block to block. A quote leaves room for that.
const L1_COST_IN_GAS_CHAINS = new Set(['arbitrum', 'robinhood', 'zksync']);
const withQuoteMargin = (gasLimit, chain_name) =>
  L1_COST_IN_GAS_CHAINS.has(chain_name)
    ? (BigInt(gasLimit) * 110n) / 100n
    : gasLimit;

// The fee shown before a Speed up or Cancel is the most it may cost. The
// replacement is built again when it is signed; when it now needs more gas
// than shown, or a fee cap (`neededFeeCap`) above the one shown, nothing is
// signed. Otherwise the shown limit and cap are signed (the tip may follow
// the rebuilt one, never above the cap). The rebuilt cap itself is no reason
// to refuse: it follows the base fee, so it is higher about every second
// block. Without a quote the rebuilt transaction is signed, as before.
const signWithinQuote = ({tx, neededFeeCap}, quoted) => {
  if (!quoted) {
    return tx;
  }
  const capField = tx.maxFeePerGas != null ? 'maxFeePerGas' : 'gasPrice';
  if (
    quoted.gasLimit == null ||
    quoted[capField] == null ||
    BigInt(tx.gasLimit) > BigInt(quoted.gasLimit) ||
    neededFeeCap > BigInt(quoted[capField])
  ) {
    throw notSentError(NETWORK_FEE_UP_MESSAGE);
  }
  const signed = {
    ...tx,
    gasLimit: BigInt(quoted.gasLimit),
    [capField]: BigInt(quoted[capField]),
  };
  if (capField === 'maxFeePerGas') {
    const tips = [
      BigInt(tx.maxPriorityFeePerGas ?? 0),
      BigInt(quoted.maxPriorityFeePerGas ?? 0),
    ];
    const tip = tips[0] > tips[1] ? tips[0] : tips[1];
    signed.maxPriorityFeePerGas =
      tip > signed.maxFeePerGas ? signed.maxFeePerGas : tip;
  }
  return signed;
};

// RPC URLs (per chain) that answered eth_simulateV1 with "method not
// available": skipped for the rest of the session.
const SIMULATE_UNSUPPORTED_URLS = new Set();
// How long a swap waits for the nodes' simulation before it goes on with the
// call checks only.
const SIMULATION_TIMEOUT_MS = 8000;
// The same for the check whether a token moved at all.
const TOKEN_STAY_TIMEOUT_MS = 8000;
// How long one node has for itself. After that the next one is asked too, so
// a node that does not answer cannot use up the time of all.
const SIMULATION_NODE_TURN_MS = 3000;
// The node does not have the method. Only a message about the method counts,
// and not one about a block or its state ("header not found") or about a used
// up quota: that passes, and the node can run the next simulation.
const SIMULATE_UNSUPPORTED_MESSAGE =
  /(method|eth_simulateV1)\b.*(\bnot\b|n't\b|unsupported|disabled)|(unsupported|unknown|invalid) (rpc )?method/i;
const PASSING_NODE_MESSAGE =
  /\b(header|block|state|trie|quota|credits?|rate limit|too many requests)\b/i;

// The gas and fee fields of a transaction a simulation can be given, so the
// run sees the gas left and gas price the signed transaction will have.
const SIMULATED_CALL_FIELDS = [
  'gas',
  'gasPrice',
  'maxFeePerGas',
  'maxPriorityFeePerGas',
];

// Those fields of a call or a built transaction (its gasLimit as `gas`), as
// quantities.
const simulatedCallFieldsOf = tx =>
  Object.fromEntries(
    SIMULATED_CALL_FIELDS.map(field => [
      field,
      field === 'gas' ? tx?.gas ?? tx?.gasLimit : tx?.[field],
    ])
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([field, value]) => [field, ethers.toQuantity(BigInt(value))]),
  );

const isSimulateUnsupported = e => {
  const rpcError = e?.error ?? e?.info?.error;
  const code = rpcError?.code ?? e?.code;
  const message = String(rpcError?.message ?? e?.message ?? '');
  return (
    code === -32601 ||
    (SIMULATE_UNSUPPORTED_MESSAGE.test(message) &&
      !PASSING_NODE_MESSAGE.test(message))
  );
};

// When the user was last told that their own node does not answer, per
// network and node: every question makes a new EVMChain().
const rpcErrorToastAt = new Map();
const RPC_TOAST_COOLDOWN_MS = 15000;

export const EVMChain = (chain_name, _phrase, customRpcUrl) => {
  const premiumRpcUrl = customRpcUrl ? '' : getPremiumRPCUrl(chain_name);
  const freeRpcUrls = customRpcUrl ? [] : getFreeRPCUrl(chain_name);
  let allRpcUrls = customRpcUrl
    ? [customRpcUrl]
    : [premiumRpcUrl, ...freeRpcUrls].filter(Boolean);
  const chainId = CHAIN_ID[chain_name];
  const localErc20ABI =
    chain_name === 'binance_smart_chain' ? bep20Abi : erc20Abi;

  const extraEstimate = CHAIN_CONFIG[chain_name]?.additional_estimate_gas || 0n;

  async function createAuthorization(wallet, nonce, delegationContractAddress) {
    const batchContract = BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name];
    const isAllowedTarget =
      delegationContractAddress === ethers.ZeroAddress ||
      (!!batchContract &&
        delegationContractAddress?.toLowerCase() ===
          batchContract.toLowerCase());
    if (!chainId || !isAllowedTarget) {
      throw new Error('Refusing to sign this delegation');
    }
    return await wallet.authorize({
      address: delegationContractAddress,
      nonce,
      chainId,
    });
  }

  const encodeBatchCalls = calls => {
    batchExecuteInterface ??= new ethers.Interface(contractABI);
    return batchExecuteInterface.encodeFunctionData('execute', [calls]);
  };

  // What a rollup's L1 fee of a batch is worked out from: its call data and
  // the authorization that goes with it (address, r and s; the rest is a few
  // bytes).
  const withAuthorizationBytes = data =>
    ethers.concat([
      data,
      BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name],
      L1_FEE_PLACEHOLDER_SIGNATURE_R,
      L1_FEE_PLACEHOLDER_SIGNATURE_S,
    ]);
  const getBatchL1Data = calls =>
    withAuthorizationBytes(encodeBatchCalls(calls));

  // The L1 fee of a site's transaction, in wei as text; 0 off the rollups. The
  // number of the transaction and its fee fields take a few bytes only.
  const getSiteL1Fee = async (
    evmProvider,
    {to, amount, data, gasLimit, nonce, feeData},
  ) => {
    if (!isLayer2Chain(chain_name)) {
      return '0';
    }
    const gasFee = feeData?.maxFeePerGas ?? feeData?.gasPrice ?? 1n;
    const fee = await getL1Fee({
      to,
      amount: amount ?? 0n,
      data,
      estimateGas: gasLimit,
      gasFee,
      maxPriorityFeePerGas: feeData?.maxPriorityFeePerGas ?? gasFee,
      evmProvider,
      nonce: nonce ?? 1000,
    });
    return fee.toString();
  };

  // Gas for execute(calls) sent by `from`, estimated without the user signing
  // anything. A signed authorization sent to the RPC here could be submitted
  // by anyone once the account's nonce reaches it, delegating the account
  // without the user sending anything. Instead the node runs the call with the
  // account's code overridden to the EIP-7702 delegation designator, and the
  // request carries one authorization signed by a random throwaway key so the
  // node also prices an authorization: that cost is not a constant (the
  // Glamsterdam repricing changed it on Sepolia). The throwaway account gets
  // a balance so it is priced as an existing account, like the sender.
  async function estimateBatchGas(evmProvider, from, calls) {
    const batchContract = BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name];
    if (!chainId || !batchContract) {
      throw new Error('Batch sending is not available on this chain');
    }
    const throwaway = new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32)));
    const {signature} = await throwaway.authorize({
      address: batchContract,
      nonce: 0,
      chainId,
    });
    const request = {
      from,
      to: from,
      data: encodeBatchCalls(calls),
    };
    const overrides = {
      [from]: {code: EIP7702_DELEGATION_PREFIX + batchContract.slice(2)},
      [throwaway.address]: {balance: '0x1'},
    };
    // Both estimates run on one block: with 'latest' a load-balanced RPC can
    // answer them from different blocks, and the calls' own gas can change
    // between those, so the comparison below would no longer isolate the
    // authorization's cost.
    const block = ethers.toQuantity(
      await evmProvider.send('eth_blockNumber', []),
    );
    const [gas, gasWithoutAuthorization] = await Promise.all([
      evmProvider.send('eth_estimateGas', [
        {
          type: '0x4',
          ...request,
          authorizationList: [
            {
              chainId: ethers.toQuantity(chainId),
              address: batchContract,
              nonce: '0x0',
              yParity: ethers.toQuantity(signature.yParity),
              r: signature.r,
              s: signature.s,
            },
          ],
        },
        block,
        overrides,
      ]),
      evmProvider.send('eth_estimateGas', [request, block, overrides]),
    ]);
    // Some nodes (eth.drpc.org) drop authorizationList and answer the
    // execution cost alone, ~25k gas short, so the batch runs out of gas on
    // chain. An authorization always costs gas: an estimate no higher than
    // the one without it was not priced. Throwing moves retryFunc on to the
    // next RPC.
    if (BigInt(gas) <= BigInt(gasWithoutAuthorization)) {
      throw new Error(
        'The network node did not price the batch authorization. Please try again.',
      );
    }
    return BigInt(gas);
  }

  // The transaction only: createSendTransaction signs it once and sends it.
  async function buildRevokeTransaction(walletSigner, evmProvider) {
    try {
      // Counts the payments that still wait, as getNonce does: with the number
      // of one of them the removal would push that payment out.
      const currentNonce = await evmProvider.getTransactionCount(
        walletSigner.address,
        'pending',
      );
      const revokeAuth = await createAuthorization(
        walletSigner,
        currentNonce + 1,
        ethers.ZeroAddress,
      );
      const {gasPrice: finalGasPrice, maxPriorityFeePerGas} =
        await getEtherGasPrice('recommended', evmProvider);
      const revokeTx = {
        type: 4,
        from: walletSigner.address,
        to: walletSigner.address,
        value: 0n,
        data: '0x',
        nonce: currentNonce,
        authorizationList: [revokeAuth],
        maxFeePerGas: finalGasPrice,
        maxPriorityFeePerGas: maxPriorityFeePerGas || finalGasPrice,
        gasLimit: 50000n,
      };
      if (isEip1559NotSupported(chain_name)) {
        delete revokeTx.type;
        delete revokeTx.maxFeePerGas;
        delete revokeTx.maxPriorityFeePerGas;
        revokeTx.gasPrice = finalGasPrice;
      }
      return revokeTx;
    } catch (e) {
      console.error('Failed to revoke authorization:', e);
      // Never let a failed revoke read as success.
      throw e;
    }
  }

  function validatePriorityFee(maxPriorityFeePerGas, finalGasPrice) {
    if (!maxPriorityFeePerGas || !finalGasPrice) {
      return maxPriorityFeePerGas;
    }
    try {
      let maxPriorityFeePerGasBigInt = BigInt(maxPriorityFeePerGas);
      const finalGasPriceBigInt = BigInt(finalGasPrice);
      if (maxPriorityFeePerGasBigInt >= finalGasPriceBigInt) {
        maxPriorityFeePerGasBigInt = finalGasPrice - 1n;
      }
      return maxPriorityFeePerGasBigInt;
    } catch (e) {
      console.error('Error in convert to bigint', e);
      return maxPriorityFeePerGas;
    }
  }

  // The base fee of the latest block, 0n when it is not known or the chain has
  // none. ethers reports maxFeePerGas as `2 * baseFee + tip`, so it needs no
  // call of its own, but not on Polygon: there the figures come from its gas
  // station, which adds another margin. Without the block the whole rest is
  // taken there, which is never too little.
  const readBaseFee = async (evmProvider, feeData) => {
    if (
      feeData?.maxFeePerGas == null ||
      feeData?.maxPriorityFeePerGas == null
    ) {
      return 0n;
    }
    const aboveTip =
      BigInt(feeData.maxFeePerGas) - BigInt(feeData.maxPriorityFeePerGas);
    if (chain_name !== 'polygon') {
      return aboveTip / 2n;
    }
    const block = await evmProvider.getBlock('latest').catch(() => null);
    return block?.baseFeePerGas ?? aboveTip;
  };

  const getEtherGasPrice = async (feesType, evmProvider) => {
    let resp;
    if (!IS_SANDBOX && !FEES_BY_RPC_CHAINS.includes(chain_name)) {
      resp = await EvmServices?.[chain_name]?.getTransactionFeeData({
        chain_name,
      });
    }
    const feeData = await evmProvider.getFeeData();
    let data = resp?.data;

    const gasPrice = data && Number(data) > 0 ? data : feeData?.gasPrice;
    const gasPriceNumber = validateNumber(gasPrice);
    if (!gasPriceNumber) {
      throw new Error('Fee data not available');
    }
    const bnGasPrice = new BigNumber(gasPriceNumber);
    // Under EIP-1559 the cap is ethers' heuristic `2 * baseFee + tip`
    // (feeData.maxFeePerGas); the explorer/RPC gasPrice only raises it. No
    // flat multiplier: inflating maxFeePerGas does not speed inclusion, it
    // just overstates the displayed/reserved fee, so EVM chains expose a
    // single Recommended preset (plus Custom in the UI).
    const maxFeeWei =
      feeData?.maxFeePerGas != null ? BigInt(feeData.maxFeePerGas) : 0n;
    const floorToMaxFee = wei => (wei < maxFeeWei ? maxFeeWei : wei);
    const gasPriceWei = floorToMaxFee(BigInt(bnGasPrice.toFixed(0)));
    const feesOptions = [
      {
        title: 'Recommended',
        gasPrice: parseBalance(gasPriceWei.toString(), 9),
      },
    ];
    const finalGasPrice = gasPriceWei;

    let maxPriorityFeePerGas = feeData?.maxPriorityFeePerGas ?? null;
    if (maxPriorityFeePerGas == null && !isEip1559NotSupported(chain_name)) {
      // ethers' getFeeData() returns null EIP-1559 fields when the latest
      // block's baseFeePerGas is 0 (e.g. opBNB) even though the node serves
      // eth_maxPriorityFeePerGas. Leaving it null would make ethers sign a
      // type-2 tx with a 0 tip -> underpriced. Ask the node directly.
      try {
        maxPriorityFeePerGas = BigInt(
          await evmProvider.send('eth_maxPriorityFeePerGas', []),
        );
      } catch (e) {
        console.error('eth_maxPriorityFeePerGas unavailable', chain_name, e);
      }
    }

    if (maxPriorityFeePerGas) {
      maxPriorityFeePerGas = validatePriorityFee(
        maxPriorityFeePerGas,
        finalGasPrice,
      );
    }

    return {
      gasPrice: finalGasPrice,
      feesOptions,
      maxPriorityFeePerGas,
      baseFeePerGas: await readBaseFee(evmProvider, feeData),
    };
  };

  // geth (and every major client) only accepts a replacement for a pending
  // nonce when BOTH maxFeePerGas and maxPriorityFeePerGas (or gasPrice on
  // legacy chains) are >= 110% of the original tx. Pricing off the current
  // market alone fails with "replacement transaction underpriced" whenever
  // fees have dropped since the original was sent, so the original tx is the
  // reference and the market is only a floor.
  const REPLACEMENT_BUMP_NUMERATOR = 1125n; // 12.5% — headroom over the 10% rule
  const REPLACEMENT_BUMP_DENOMINATOR = 1000n;
  const getReplacementFees = async ({evmProvider, feesType, pendingTxHash}) => {
    const market = await getEtherGasPrice(feesType, evmProvider);
    let original = null;
    if (pendingTxHash) {
      try {
        original = await evmProvider.getTransaction(pendingTxHash);
      } catch (e) {
        console.error('Unable to load pending tx for replacement', e);
      }
    }
    const bump = value =>
      (BigInt(value) * REPLACEMENT_BUMP_NUMERATOR) /
      REPLACEMENT_BUMP_DENOMINATOR;
    const maxBn = (a, b) => (a > b ? a : b);

    if (isEip1559NotSupported(chain_name)) {
      const originalPrice =
        original?.gasPrice != null ? bump(original.gasPrice) : 0n;
      const gasPrice = maxBn(BigInt(market.gasPrice), originalPrice);
      return {gasPrice, neededFeeCap: gasPrice};
    }

    // A legacy original on a 1559 chain has gasPrice acting as both fields.
    const originalMax =
      original?.maxFeePerGas != null
        ? bump(original.maxFeePerGas)
        : original?.gasPrice != null
        ? bump(original.gasPrice)
        : 0n;
    const originalTip =
      original?.maxPriorityFeePerGas != null
        ? bump(original.maxPriorityFeePerGas)
        : original?.gasPrice != null
        ? bump(original.gasPrice)
        : 0n;
    const marketMax = BigInt(market.gasPrice);
    const marketTip =
      market.maxPriorityFeePerGas != null
        ? BigInt(market.maxPriorityFeePerGas)
        : 0n;

    let maxFeePerGas = maxBn(marketMax, originalMax);
    const maxPriorityFeePerGas = maxBn(marketTip, originalTip);
    if (maxPriorityFeePerGas >= maxFeePerGas) {
      // Keep the same base-fee headroom the market cap had above its tip.
      maxFeePerGas = maxPriorityFeePerGas + (marketMax - marketTip);
    }
    // The least the cap can be: enough to replace the original and to pay the
    // highest base fee the next block can have (12.5 % up). Without a known
    // base fee it is the cap itself.
    const baseFee = BigInt(market.baseFeePerGas ?? 0);
    const nextBlockCap = (baseFee * 1125n) / 1000n + maxPriorityFeePerGas;
    const neededFeeCap =
      baseFee > 0n && nextBlockCap < maxFeePerGas
        ? maxBn(originalMax, nextBlockCap)
        : maxFeePerGas;
    return {
      neededFeeCap,
      maxFeePerGas,
      maxPriorityFeePerGas: validatePriorityFee(
        maxPriorityFeePerGas,
        maxFeePerGas,
      ),
    };
  };

  // The transaction that replaces a pending one at the same nonce: a Speed up
  // sends the same payment again, a Cancel sends nothing to the wallet
  // itself. The fee shown before a Speed up or Cancel and the transaction
  // then signed both come from here, so the user sees the cap that is signed.
  // `neededFeeCap` is the least fee cap that still does the job.
  const buildReplacementTransaction = async ({
    evmProvider,
    from,
    to,
    value,
    data,
    nonce,
    feesType,
    pendingTxHash,
    isCancelTransaction,
  }) => {
    const call = isCancelTransaction
      ? {from, to: from, data: '0x'}
      : {from, to, data, value};
    const gasLimit = await evmProvider.estimateGas(call);
    const fees = await getReplacementFees({
      evmProvider,
      feesType,
      pendingTxHash,
    });
    const builtTx = {...call, gasLimit, nonce};
    if (isEip1559NotSupported(chain_name)) {
      builtTx.gasPrice = fees.gasPrice;
    } else {
      builtTx.type = 2;
      builtTx.maxFeePerGas = fees.maxFeePerGas;
      builtTx.maxPriorityFeePerGas = fees.maxPriorityFeePerGas;
    }
    return {tx: builtTx, neededFeeCap: fees.neededFeeCap};
  };

  const parseTransaction = input => {
    try {
      const iface = new ethers.Interface(localErc20ABI);

      const decodeTx = iface.parseTransaction({data: input});

      return (
        {
          value: decodeTx?.args?.[1]?.toString(),
          toAddress: decodeTx?.args?.[0]?.toString(),
        } || null
      );
    } catch (e) {
      console.warn('warning in parse tx', e);
      return null;
    }
  };

  // What a receiver got of a token in this transaction, by the token's own
  // Transfer events: a token that takes a fee moves less than the call asks
  // for. Null when there is no such event.
  const getReceivedAmount = (receipt, contractAddress, receivers) => {
    const ends = receivers.map(receiver => receiver?.slice(-40).toLowerCase());
    const events = (receipt?.logs ?? []).filter(
      log =>
        log?.address?.toLowerCase() === contractAddress.toLowerCase() &&
        log.topics?.length === 3 &&
        log.topics[0] === TRANSFER_EVENT &&
        ends.includes(log.topics[2]?.slice(-40).toLowerCase()),
    );
    try {
      return events.length
        ? events.reduce((sum, log) => sum + BigInt(log.data), 0n).toString()
        : null;
    } catch {
      return null;
    }
  };

  // Whether the token answers "false" to this transfer on the state before the
  // block, and the sender's balance did not fall in it. The balance alone is no
  // proof: another payment in the same block can bring as much back.
  const isTransferRefused = async ({from, to, data}, own, block) => {
    for (const url of allRpcUrls) {
      try {
        const provider = createRpcProvider(url);
        const balanceAt = blockTag =>
          provider.call({
            to,
            data: `${BALANCE_OF_SELECTOR}${own.padStart(64, '0')}`,
            blockTag,
          });
        const [before, after, answer] = await Promise.all([
          balanceAt(block - 1),
          balanceAt(block),
          provider.call({from, to, data, blockTag: block - 1}),
        ]);
        return BigInt(after) >= BigInt(before) && /^0x0{64}$/.test(answer);
      } catch (e) {
        console.warn('A token balance could not be read', e?.shortMessage);
      }
    }
    return false;
  };

  // Some token contracts answer "false" instead of failing: the transaction
  // succeeds and nothing moves. Certain only when the token wrote no transfer
  // out of the sender's account and isTransferRefused says so. Without an
  // answer in 8 s the payment counts as sent, as its receipt says. `sent`:
  // {from, to, data} of the transaction.
  const didTokenStay = async (sent, receipt) => {
    const {from, to: token, data} = sent ?? {};
    // transfer(address,uint256) of more than 0, and nothing else.
    if (
      !data?.toLowerCase().startsWith(TRANSFER_SELECTOR) ||
      data.length !== 138 ||
      /^0*$/.test(data.slice(74)) ||
      !Array.isArray(receipt?.logs)
    ) {
      return false;
    }
    const own = from.slice(-40).toLowerCase();
    const hasLeft = receipt.logs.some(
      log =>
        log?.address?.toLowerCase() === token.toLowerCase() &&
        log.topics?.[0] === TRANSFER_EVENT &&
        // Old tokens write all fields into the data.
        (
          log.topics[1]?.slice(-40) ?? log.data?.slice(26, 66)
        )?.toLowerCase() === own &&
        !/^0x0*$/.test(log.data),
    );
    if (hasLeft) {
      return false;
    }
    let timer;
    try {
      return await Promise.race([
        isTransferRefused(sent, own, Number(receipt.blockNumber)),
        new Promise(resolve => {
          timer = setTimeout(() => resolve(false), TOKEN_STAY_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  // The amount is scaled by the decimals the wallet shows the token with. A
  // contract that now reports others would make the same number mean a
  // different amount, so nothing is signed or put into a batch.
  const refuseChangedDecimals = async (contractAddress, decimal) => {
    const decimals = Number(decimal);
    const onChainDecimals = await retryFunc(async evmProvider =>
      new ethers.Contract(
        contractAddress,
        localErc20ABI,
        evmProvider,
      ).decimals(),
    );
    if (
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      BigInt(decimals) !== BigInt(onChainDecimals)
    ) {
      throw notSentError(TOKEN_DECIMALS_CHANGED_MESSAGE);
    }
  };

  const createRpcProvider = (url, isTransaction) => {
    const finalUrl =
      isTransaction && isRpcProxyUrl(url) ? `${url}?isTransaction=true` : url;
    const fetchRequest = new FetchRequest(finalUrl);
    fetchRequest.timeout = TIMEOUT;
    fetchRequest.retryFunc = async () => null;
    if (isRpcProxyUrl(url)) {
      fetchRequest.preflightFunc = async request => {
        const sessionHeaders = await getRpcSessionHeaders(url);
        Object.entries(sessionHeaders || {}).forEach(([key, value]) =>
          request.setHeader(key, value),
        );
        return request;
      };
      // Mint a new token so call failed premium rpc again
      fetchRequest.processFunc = async (request, response) => {
        if (response.statusCode !== 401) {
          return response;
        }
        const sentToken = request.getHeader('x-rpc-session');
        if (await refreshSessionForReplay(sentToken)) {
          const replay = new Error(
            'RPC session expired, replaying with a fresh token',
          );
          replay.throttle = true;
          replay.stall = 0;
          throw replay;
        }
        return response;
      };
    }
    return new JsonRpcProvider(fetchRequest, chainId, {staticNetwork: true});
  };

  // `isUnread`: no node gave an answer, which is not "unknown".
  const readTransaction = async txHash => {
    let isUnread = true;
    for (const url of allRpcUrls) {
      try {
        const tx = await createRpcProvider(url).getTransaction(txHash);
        isUnread = false;
        if (tx) {
          return {tx, isUnread};
        }
      } catch (e) {
        // The next one is asked.
      }
    }
    return {tx: null, isUnread};
  };

  const safeGetTransactionData = async txHash =>
    (await readTransaction(txHash)).tx;

  const safeGetTransactionStatus = async txHash => {
    const isLastIndex = allRpcUrls.length - 1;
    for (let i = 0; i < allRpcUrls.length; i++) {
      try {
        const retryEvmProvider = createRpcProvider(allRpcUrls[i]);
        const resp = await retryEvmProvider.getTransactionReceipt(txHash);
        if (resp || i === isLastIndex) {
          return resp;
        }
      } catch (e) {
        if (i === isLastIndex) {
          return null;
        }
      }
    }
  };

  // The saved payments as rows: `waiting`, and `done` for those a node has a
  // receipt of (`doneHashes`). `unknown` are those no node has, which get no
  // row: one whose answer was lost may never have arrived anywhere.
  // `unreadHashes` are those no node gave an answer for.
  const fetchPendingTransactions = async ({pendingTransactions}) => {
    const waiting = [];
    const done = [];
    const doneHashes = [];
    const unknown = [];
    let unreadHashes = [];
    const tempPendingTransactions = Array.isArray(pendingTransactions)
      ? pendingTransactions
      : [];
    if (tempPendingTransactions.length) {
      const statuses = await Promise.all(
        tempPendingTransactions.map(item =>
          safeGetTransactionStatus(item?.hash),
        ),
      );
      const receipts = {};
      statuses.forEach((receipt, i) => {
        const hash = tempPendingTransactions[i]?.hash;
        if (receipt) {
          doneHashes.push(hash);
          receipts[String(hash).toLowerCase()] = receipt;
        }
      });
      const transactionDataArray = tempPendingTransactions;
      const fetchTransactionsData = transactionDataArray.map(item =>
        readTransaction(item?.hash),
      );

      if (fetchTransactionsData.length) {
        const answers = await Promise.all(fetchTransactionsData);
        unreadHashes = transactionDataArray
          .filter((_, i) => answers[i].isUnread)
          .map(({hash}) => hash);
        let transactionResp = answers.map(({tx}) => tx);
        transactionDataArray.forEach((saved, i) => {
          if (!transactionResp[i] && isPendingPaymentRecord(saved?.sent)) {
            unknown.push({txHash: saved.hash, nonce: saved.sent.nonce});
          }
        });
        transactionResp = transactionResp.sort((a, b) => {
          const aNonce = a?.nonce;
          const bNonce = b?.nonce;
          if (aNonce === null || aNonce === undefined) {
            return 1;
          } // If 'a' has null or undefined nonce, move it to the end
          if (bNonce === null || bNonce === undefined) {
            return -1;
          }
          return aNonce - bNonce;
        });
        for (let i = 0; i < transactionResp.length; i++) {
          const item = transactionResp[i];
          // The node answers were sorted by nonce above, so the stored entry
          // of a transaction is found by its hash, not by its position.
          const storedByHash = transactionDataArray.find(
            stored =>
              typeof stored?.hash === 'string' &&
              stored.hash.toLowerCase() === item?.hash?.toLowerCase?.(),
          );
          const transactionData = storedByHash ?? transactionDataArray[i];
          if (item) {
            const txHash = item.hash;
            // The app's own record of what it signed, when it has one, is
            // what is shown and what "Speed up" re-signs; the node's copy is
            // only used for a transaction saved without one.
            const saved = isPendingPaymentRecord(storedByHash?.sent)
              ? storedByHash.sent
              : null;
            const fromNode = {
              nonce: item?.nonce,
              data: item?.data,
              value: item?.value?.toString(),
              from: item?.from,
              to: item?.to,
            };
            if (saved && !isSamePendingPayment(saved, fromNode)) {
              console.warn(
                'Pending transaction: the node copy differs from the saved one',
              );
            }
            const source = saved ?? fromNode;
            const decodeTx = parseTransaction(source.data);
            const amount = decodeTx?.value || source.value?.toString();
            const toAddress = decodeTx?.toAddress || source.to;

            const receipt = receipts[txHash?.toLowerCase?.()];
            const row = {
              amount: amount,
              link: txHash,
              url: getExplorerTxUrl(chain_name, txHash),
              date: transactionData.date, //new Date(transaction.raw_data.timestamp),
              from: source.from,
              to: toAddress,
            };
            if (receipt) {
              const isFailed =
                Number(receipt.status) === 0 ||
                (await didTokenStay(source, receipt));
              done.push({...row, status: isFailed ? 'FAIL' : 'SUCCESS'});
              continue;
            }
            waiting.push({
              ...row,
              status: waiting.length ? 'QUEUE' : 'PENDING',
              extraPendingTransactionData: {
                txHash: txHash,
                nonce: source.nonce,
                data: source.data,
                value: source.value?.toString(),
                from: source.from,
                to: source.to,
                isLocallyVerified: !!saved,
              },
            });
          }
        }
      }
    }
    return {waiting, done, doneHashes, unknown, unreadHashes};
  };

  const getPendingTransactions = async ({pendingTransactions, key}) => {
    const {store} = require('redux/store');
    const {
      removePendingTransactions,
    } = require('dok-wallet-blockchain-networks/redux/wallets/walletsSlice');
    // Takes one payment off the saved list as it is then: the list given here
    // can be older, and writing it back would lose a payment sent meanwhile.
    const removePending = hash => {
      store.dispatch(removePendingTransactions({key, value: hash}));
    };
    const {waiting, done, doneHashes, unknown, unreadHashes} =
      await fetchPendingTransactions({pendingTransactions});
    return {
      pendingTransactionsData: waiting,
      // What is shown while the history cannot be read: without them it would
      // look as if nothing was sent.
      savedPayments: [...waiting, ...done],
      unreadHashes,
      doneHashes,
      // Those of `unknown` that this history settles.
      getSettledUnknown: (history, options) =>
        unknown
          .filter(saved =>
            history.some(item => isSettledBy(saved, item, options)),
          )
          .map(({txHash}) => txHash),
      removePending,
    };
  };
  const retryWithUrls = async (cb, defaultResponse) => {
    for (let i = 0; i < allRpcUrls.length; i++) {
      try {
        return await cb(allRpcUrls[i]);
      } catch (e) {
        console.error(
          'Error for EVM rpc',
          serverNameOf(allRpcUrls[i]),
          'Errors:',
          e,
        );
        if (isSwapBlockingError(e?.message) || e?.isPoolRefusal) {
          // A swap simulation revert is deterministic — retrying it on the
          // next RPC only repeats the estimateGas call, and a later RPC's
          // transport error would replace this message, breaking the
          // toast/return-to-Exchange handling keyed on it in sendFunds.
          throw e;
        }
        if (i === allRpcUrls.length - 1) {
          const now = Date.now();
          const node = `${chain_name} ${customRpcUrl}`;
          if (
            customRpcUrl &&
            now - (rpcErrorToastAt.get(node) ?? 0) > RPC_TOAST_COOLDOWN_MS
          ) {
            rpcErrorToastAt.set(node, now);
            showToast({
              type: 'rpcError',
              props: {
                chain_name,
                hasCustomRpc: !!customRpcUrl,
                customRpcUrl,
              },
              visibilityTime: 8000,
              autoHide: true,
            });
          }
          if (defaultResponse !== undefined) {
            return defaultResponse;
          } else {
            throw e;
          }
        }
      }
    }
  };

  const retryFunc = (cb, defaultResponse) =>
    retryWithUrls(url => cb(createRpcProvider(url)), defaultResponse);

  // A site's transaction, filled in for signing: see limitSiteFee. Undefined
  // `shownFee`: not the request of a site.
  const keepToShownFee = async (populated, {shownFee, isGasSet}) =>
    shownFee === undefined
      ? populated
      : limitSiteFee({
          tx: populated,
          shown: shownFee,
          isGasSet,
          // 12.5 % above the one of now. Null when the node gives none.
          getNextBaseFee: () =>
            retryFunc(async evmProvider => {
              const feeData = await evmProvider.getFeeData();
              return feeData?.maxFeePerGas == null
                ? null
                : ((await readBaseFee(evmProvider, feeData)) * 1125n) / 1000n;
            }),
          getL1Fee: () =>
            retryFunc(async evmProvider => {
              const {to, value, data, gasLimit, nonce} = populated;
              const fee = await getSiteL1Fee(evmProvider, {
                to,
                amount: value,
                data: populated.authorizationList?.length
                  ? withAuthorizationBytes(data)
                  : data,
                gasLimit,
                nonce,
                feeData: populated,
              });
              return BigInt(fee);
            }, null),
        });

  const createSendTransaction = async (wallet, tx, siteFee = {}) => {
    // Populate and sign ONCE so every RPC receives byte-identical raw bytes.
    // Signing per-RPC lets each endpoint resolve its own pending nonce when
    // the caller left it unset — a lagging node then signs a divergent
    // sibling tx, and the hash returned here may belong to the sibling that
    // never mines instead of the one that does.
    const populated = await keepToShownFee(
      await retryFunc(async evmProvider =>
        wallet.connect(evmProvider).populateTransaction(tx),
      ),
      siteFee,
    );
    const signedRaw = await wallet.signTransaction(populated);
    const canonicalHash = Transaction.from(signedRaw).hash;
    // Kept so the send flow can store, with the pending transaction, what
    // was signed (read from the signed bytes, never from a node).
    try {
      rememberLocallySignedEvmTransaction(Transaction.from(signedRaw));
    } catch (e) {
      // A transaction that cannot be read back simply has no local record.
    }

    const broadcastToAll = async rpcUrls => {
      const allResp = await Promise.allSettled(
        rpcUrls.map(async rpcUrl => {
          try {
            const {resp, isTakenOnly} = await broadcastRaw(
              createRpcProvider(rpcUrl, true),
              signedRaw,
            );
            return {resp, isTakenOnly, error: null};
          } catch (e) {
            return {resp: null, error: e};
          }
        }),
      );
      let response = null;
      let submitted = false;
      let maybeSubmitted = false;
      let nonceTooLow = false;
      let firstError = null;
      let refusal = null;
      for (const item of allResp) {
        const value = item?.value;
        if (value?.isTakenOnly && value.resp?.hash) {
          submitted = true;
          continue;
        }
        if (value?.resp?.hash && !response) {
          response = value.resp;
          continue;
        }
        const message = value?.error?.message?.toLowerCase() || '';
        if (
          message.includes('already known') ||
          message.includes('already_exists')
        ) {
          // The node explicitly recognized these exact signed bytes, so
          // canonicalHash is the tx's only possible hash.
          submitted = true;
        } else if (mayHaveTakenBroadcast(value?.error, message)) {
          // Transport timeout after the request went out — the tx may or
          // may not have reached the node; require visibility below.
          maybeSubmitted = true;
        } else if (message.includes('nonce too low')) {
          nonceTooLow = true;
        }
        if (value?.error && !firstError) {
          firstError = value.error;
        }
        if (
          value?.error &&
          !refusal &&
          isBroadcastRefusal(value.error, message)
        ) {
          refusal = value.error;
        }
      }
      return {
        response,
        submitted,
        maybeSubmitted,
        nonceTooLow,
        firstError,
        refusal,
      };
    };

    let submitted = false;
    let maybeSubmitted = false;
    let nonceTooLow = false;
    let firstError = null;
    let refusal = null;

    // Phase 1: Try premium RPCs first (skipped when customRpcUrl is set)
    if (!customRpcUrl && premiumRpcUrl) {
      const premium = await broadcastToAll([premiumRpcUrl]);
      if (premium.response) {
        return premium.response;
      }
      ({submitted, maybeSubmitted, nonceTooLow, firstError, refusal} = premium);
      // All premium RPCs failed — fall through to free RPCs
    }

    // Phase 2: Free RPCs (or sole customRpcUrl)
    const fallbackUrls = customRpcUrl ? [customRpcUrl] : freeRpcUrls;
    const fallback = await broadcastToAll(fallbackUrls);
    if (fallback.response) {
      return fallback.response;
    }
    submitted = submitted || fallback.submitted;
    maybeSubmitted = maybeSubmitted || fallback.maybeSubmitted;
    nonceTooLow = nonceTooLow || fallback.nonceTooLow;
    firstError = firstError || fallback.firstError;
    refusal = refusal || fallback.refusal;

    if (submitted || maybeSubmitted || nonceTooLow) {
      // Neither 'nonce too low' nor a transport timeout proves submission —
      // the populate provider may have handed out a stale nonce, or the
      // request may never have reached the node. Only 'already known' lets
      // the hash be returned without a node actually seeing the tx.
      const existing = await safeGetTransactionData(canonicalHash);
      if (existing) {
        return existing;
      }
      if (submitted) {
        console.log(
          `[EVM] Transaction already in mempool, hash: ${canonicalHash}`,
        );
        return canonicalHash;
      }
    }

    if (firstError) {
      console.error(
        '[EVM] All RPC endpoints failed, throwing error:',
        firstError.message,
      );
      // A request whose answer was lost may have reached its node, and that
      // node may still get it mined, whatever another node said: the payment
      // may be on its way. Otherwise a node's refusal is the answer.
      if (refusal && !maybeSubmitted) {
        throw refusal;
      }
      throw maybeSubmitted
        ? markMaybeSent(firstError, canonicalHash)
        : firstError;
    }
  };

  const isValidNameEth = async ({name}) =>
    retryFunc(async evmProvider => {
      try {
        return await ethers.resolveAddress(name, evmProvider);
      } catch (e) {
        if (
          e?.message?.includes('UNCONFIGURED_NAME') ||
          e?.code === 'INVALID_ARGUMENT'
        ) {
          return null;
        }
        throw e;
      }
    }, false);

  const isValidNameBNB = async ({name}) => {
    try {
      const resp = await axios.get('https://api.prd.space.id/v1/getAddress', {
        params: {
          domain: name,
          tld: name.substring(name.lastIndexOf('.') + 1),
        },
      });
      const address = resp?.data?.address;
      return address === '0x0000000000000000000000000000000000000000'
        ? null
        : address;
    } catch (e) {
      return null;
    }
  };

  const validNameChain = {
    ethereum: isValidNameEth,
    binance_smart_chain: isValidNameBNB,
  };

  const getL1Fee = async ({
    to,
    amount,
    estimateGas,
    gasFee,
    maxPriorityFeePerGas,
    evmProvider,
    erc20TokenContract,
    additionalL1FeePercentage = 0,
    nonce,
    data,
  }) => {
    const tx = new Transaction();
    let transaction;
    if (erc20TokenContract) {
      const options = {
        gasLimit: estimateGas, // 100000
        maxFeePerGas: gasFee,
        maxPriorityFeePerGas,
      };
      transaction = await erc20TokenContract.transfer.populateTransaction(
        to,
        amount,
        options,
      );
    }
    tx.type = 2;
    tx.to = transaction?.to || to;
    tx.gasLimit = estimateGas;
    tx.maxFeePerGas = gasFee;
    tx.maxPriorityFeePerGas = maxPriorityFeePerGas;
    tx.nonce = nonce;
    if (!erc20TokenContract) {
      tx.value = amount;
    }
    // `data`: the call data of a transaction built elsewhere (a Speed up).
    if (transaction?.data || data) {
      tx.data = transaction?.data || data;
    }
    // The sequencer charges the L1 data fee on the *signed* tx bytes, so
    // estimate on a serialization that carries a signature-sized placeholder.
    // Non-repeating bytes: Fjord's FastLZ size estimate would compress a run
    // of 0x00/0xff far below what a real 65-byte signature costs.
    tx.signature = {
      r: L1_FEE_PLACEHOLDER_SIGNATURE_R,
      s: L1_FEE_PLACEHOLDER_SIGNATURE_S,
      yParity: 1,
    };
    const str = tx.serialized;
    const contractAddress = GAS_ORACLE_CONTRACT_ADDRESS[chain_name];
    const contract = new ethers.Contract(
      contractAddress,
      gasOracleAbi,
      evmProvider,
    );
    const l1Fees = await contract.getL1Fee(str);
    // The L1 data fee is charged at inclusion time and is not capped by
    // maxFeePerGas (EIP-1559 covers L2 execution gas only). The L1 base fee /
    // blob base fee can each move up to 12.5% per L1 block between our
    // estimate and inclusion, so reserve a proportional margin on top.
    const percentageBn = new BigNumber(additionalL1FeePercentage || 0);
    const percentageBuffer = BigInt(
      new BigNumber(l1Fees.toString())
        .multipliedBy(percentageBn)
        .dividedBy(100)
        .toFixed(0, BigNumber.ROUND_CEIL),
    );
    return l1Fees + percentageBuffer;
  };

  const calculateTotalFees = async ({
    feesType,
    evmProvider,
    fromAddress,
    toAddress,
    estimateGas,
    // Approvals pay no coin; the L1 fee of a rollup needs the number.
    value = 0n,
    erc20TokenContract,
    twiceFee,
    additionalL1FeePercentage,
    isFetchNonce,
    existingNonce,
    ignoreFetchingNonce,
    // The call data of an approval, for the L1 fee of a rollup.
    data,
  }) => {
    const {gasPrice, feesOptions, maxPriorityFeePerGas, baseFeePerGas} =
      await getEtherGasPrice(feesType, evmProvider);
    let level1Fees = 0n;

    let finalGasPrice = gasPrice;
    if (twiceFee) {
      finalGasPrice = finalGasPrice * 2n;
    }
    let currentNonce;
    if (!ignoreFetchingNonce && (isFetchNonce || existingNonce == null)) {
      currentNonce = await EVMChain(
        chain_name,
        undefined,
        customRpcUrl,
      ).getNonce({
        address: fromAddress,
      });
    } else if (existingNonce != null) {
      currentNonce = existingNonce;
    }
    if (isLayer2Chain(chain_name)) {
      level1Fees = await getL1Fee({
        to: toAddress,
        estimateGas,
        maxPriorityFeePerGas,
        gasFee: finalGasPrice,
        amount: value,
        evmProvider,
        erc20TokenContract,
        additionalL1FeePercentage,
        nonce: currentNonce,
        data,
      });
    }
    const safeEstimateGas = estimateGas != null ? BigInt(estimateGas) : 0n;
    // `fee` is the worst case the wallet must reserve: gasLimit * maxFeePerGas.
    // `estimatedFee` is what the sender will actually pay under EIP-1559:
    // gasLimit * min(baseFee + tip, maxFeePerGas). On legacy chains both are
    // the same because gasPrice is paid in full.
    const transactionFee = safeEstimateGas * finalGasPrice + level1Fees;
    const totalTransactionFee = parseBalance(transactionFee.toString(), 18);
    let effectiveGasPrice = finalGasPrice;
    if (!isEip1559NotSupported(chain_name) && maxPriorityFeePerGas != null) {
      const marketPrice =
        BigInt(baseFeePerGas ?? 0n) + BigInt(maxPriorityFeePerGas);
      effectiveGasPrice =
        marketPrice < finalGasPrice ? marketPrice : finalGasPrice;
    }
    const estimatedFeeWei = safeEstimateGas * effectiveGasPrice + level1Fees;
    const estimatedFee = parseBalance(estimatedFeeWei.toString(), 18);

    return {
      fee: totalTransactionFee,
      estimatedFee,
      gasFee: finalGasPrice,
      estimateGas: estimateGas,
      maxPriorityFeePerGas,
      baseFeePerGas,
      feesOptions,
      l1Fees: level1Fees,
      nonce: currentNonce,
    };
  };

  // eth_simulateV1 of `calls` from `from` over the chain's RPC list. Null
  // when no node of the chain has the method, throws when nodes failed for
  // other reasons (rate limit, timeout, an answer without calls), never shows
  // a toast. With `likeLatestBlock`, each node first runs the calls in a
  // block with its latest block's base fee and prevRandao, and with the gas
  // and fee fields the calls carry (SIMULATED_CALL_FIELDS), so a contract
  // cannot tell the run from the real transaction by those; a node that
  // refuses that run gets the plain one.
  // With `timeUp` (a promise), the order of the nodes counts until it
  // resolves: see `pickAnswer`.
  const simulateCalls = async ({
    from,
    calls,
    likeLatestBlock = false,
    timeUp = null,
  }) => {
    const paramsWith = blockOverrides => [
      {
        blockStateCalls: [
          {
            ...(blockOverrides ? {blockOverrides} : {}),
            calls: calls.map(call => ({
              from,
              to: call.to,
              data: call.data,
              value: call.value,
              ...(blockOverrides ? simulatedCallFieldsOf(call) : {}),
            })),
          },
        ],
        traceTransfers: true,
        validation: false,
      },
      'latest',
    ];
    // One block, with a result for every call sent.
    const isFullAnswer = answer =>
      Array.isArray(answer) &&
      answer.length === 1 &&
      Array.isArray(answer[0]?.calls) &&
      answer[0].calls.length === calls.length;
    const runLikeLatestBlock = async provider => {
      try {
        const block = await provider.send('eth_getBlockByNumber', [
          'latest',
          false,
        ]);
        const answer = await provider.send(
          'eth_simulateV1',
          paramsWith({
            ...(block?.baseFeePerGas
              ? {baseFeePerGas: block.baseFeePerGas}
              : {}),
            ...(block?.mixHash ? {prevRandao: block.mixHash} : {}),
          }),
        );
        return isFullAnswer(answer) ? answer : null;
      } catch (e) {
        return null;
      }
    };
    let lastError = null;
    // The node's answer, or null when it has none. Never throws.
    const askNode = async url => {
      try {
        const provider = createRpcProvider(url);
        const likeBlock = likeLatestBlock
          ? await runLikeLatestBlock(provider)
          : null;
        if (likeBlock) {
          return likeBlock;
        }
        const answer = await provider.send('eth_simulateV1', paramsWith(null));
        if (isFullAnswer(answer)) {
          return answer;
        }
        lastError = new Error('eth_simulateV1 answer without calls');
      } catch (e) {
        if (isSimulateUnsupported(e)) {
          SIMULATE_UNSUPPORTED_URLS.add(`${chain_name}|${url}`);
        } else {
          lastError = e;
        }
      }
      return null;
    };
    // One node after the other. A slow one keeps running while the next is
    // asked, and the first answer counts. A run where a call failed counts
    // only when no node asked before it is still busy: a node that is behind
    // may not know the approval yet, so its run fails.
    // With `timeUp` that is so for a good run too, until the time is up: a
    // faster node must not decide about a swap while a preferred one may
    // still show why to refuse it. Once that one's run failed, it shows nothing:
    // the nodes already asked have until then to show something.
    let isTimeUp = false;
    timeUp?.then(() => {
      isTimeUp = true;
    });
    let onAnswer;
    const answered = new Promise(resolve => {
      onAnswer = resolve;
    });
    const isGoodRun = answer =>
      answer[0].calls.every(call => Number(call?.status) === 1);
    const runs = [];
    const findGoodRun = () =>
      runs.find(run => run.answer && isGoodRun(run.answer));
    const pickAnswer = () => {
      const first = runs.find(run => run.answer || !run.isDone);
      const mayBeLater = !timeUp || isTimeUp || first?.answer;
      const good = mayBeLater && findGoodRun();
      if (!good && timeUp && !isTimeUp && runs.some(run => !run.isDone)) {
        return null;
      }
      return (good || first)?.answer ?? null;
    };
    const stopWaiting = timeUp ? [answered, timeUp] : [answered];
    for (const url of allRpcUrls) {
      if (SIMULATE_UNSUPPORTED_URLS.has(`${chain_name}|${url}`)) {
        continue;
      }
      // Enough is known once the nodes asked before have had their time.
      if (isTimeUp || findGoodRun()) {
        break;
      }
      const run = {answer: null, isDone: false};
      runs.push(run);
      run.finished = askNode(url).then(answer => {
        run.answer = answer;
        run.isDone = true;
        if (pickAnswer()) {
          onAnswer();
        }
      });
      let timer;
      const turnOver = new Promise(resolve => {
        timer = setTimeout(resolve, SIMULATION_NODE_TURN_MS);
      });
      await Promise.race([run.finished, turnOver, ...stopWaiting]);
      clearTimeout(timer);
      const answer = pickAnswer();
      if (answer) {
        return answer;
      }
    }
    await Promise.race([
      Promise.all(runs.map(run => run.finished)),
      ...stopWaiting,
    ]);
    const answer = pickAnswer();
    if (!answer && lastError) {
      throw lastError;
    }
    return answer;
  };

  // What a provider's swap would move, from the same simulation, for the
  // wallet's account, run like the transaction `tx` that will be signed (its
  // gas limit and fees, in a block like the latest). Null when no node can
  // run it, the nodes fail or do not answer within 8 s: the call checks
  // still apply. The nodes decide in their order; what a later one showed
  // counts when the 8 s are over.
  // {result, paid}: the run as the wallet sees it, and as the address the swap
  // pays out to does (`payoutAddress`, when it pays on this network).
  const simulateSwap = async ({from, swapData, tx, payoutAddress}) => {
    let timer;
    try {
      const answer = await simulateCalls({
        from,
        calls: [
          {
            to: swapData.to,
            data: swapData.data,
            value: ethers.toQuantity(BigInt(swapData.value || 0)),
            ...simulatedCallFieldsOf(tx),
          },
        ],
        likeLatestBlock: true,
        timeUp: new Promise(resolve => {
          timer = setTimeout(resolve, SIMULATION_TIMEOUT_MS);
        }),
      });
      return {
        result: answer ? parseEvmSimulation(answer, {account: from}) : null,
        paid:
          answer && payoutAddress
            ? parseEvmSimulation(answer, {account: payoutAddress})
            : null,
      };
    } catch (e) {
      return {result: null, paid: null};
    } finally {
      clearTimeout(timer);
    }
  };

  // What a token itself takes on a transfer (a fee of the token, not of the
  // network): {tokenFee, receiverGets} in the token's own units, or null when
  // it takes nothing or no exact answer can be had. Runs the transfer on a
  // node and reads both balances before and after it, because some tokens
  // report only what arrives in their transfer event.
  const getTokenTransferFee = async ({
    from,
    to,
    contractAddress,
    amount,
    decimal,
  }) => {
    let timer;
    try {
      const decimals = Number(decimal ?? NaN);
      if (
        !ethers.isAddress(to) ||
        !ethers.isAddress(from) ||
        to.toLowerCase() === from.toLowerCase() ||
        !Number.isInteger(decimals)
      ) {
        return null;
      }
      const value = BigInt(convertToSmallAmount(amount, decimals));
      if (value <= 0n) {
        return null;
      }
      const token = new ethers.Interface(localErc20ABI);
      const balanceOf = address => ({
        to: contractAddress,
        data: token.encodeFunctionData('balanceOf', [address]),
        value: '0x0',
      });
      const answer = await Promise.race([
        simulateCalls({
          from,
          calls: [
            balanceOf(from),
            balanceOf(to),
            {
              to: contractAddress,
              data: token.encodeFunctionData('transfer', [to, value]),
              value: '0x0',
            },
            balanceOf(from),
            balanceOf(to),
          ],
          likeLatestBlock: true,
        }),
        new Promise(resolve => {
          timer = setTimeout(() => resolve(null), SIMULATION_TIMEOUT_MS);
        }),
      ]);
      const results = answer?.[0]?.calls;
      if (!results?.every(result => BigInt(result?.status ?? 0) === 1n)) {
        return null;
      }
      // Throws for an answer that is not one number.
      const balanceAt = index =>
        ethers.AbiCoder.defaultAbiCoder().decode(
          ['uint256'],
          results[index].returnData,
        )[0];
      return toTokenTransferFee({
        left: balanceAt(0) - balanceAt(3),
        received: balanceAt(4) - balanceAt(1),
        decimals,
      });
    } catch (e) {
      console.error('Error in getTokenTransferFee', e?.message);
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    getTokenTransferFee,
    isValidAddress: ({address}) => isReceiver(address),
    isZeroAddress: ({address}) => isZeroAddress(address),
    isValidName: async ({name}) => {
      if (!NAME_RE.test(name) || name.length > MAX_NAME_LENGTH) {
        return null;
      }
      const address = await validNameChain[chain_name]({name});
      return isReceiver(address) ? address : null;
    },
    getWallet: ({privateKey}) => {
      return new ethers.Wallet(privateKey);
    },
    isValidPrivateKey: ({privateKey}) => {
      try {
        const wallet = new ethers.Wallet(privateKey);
        return !!wallet?.address;
      } catch (e) {
        return false;
      }
    },
    createWalletByPrivateKey: ({privateKey}) => {
      const wallet = new ethers.Wallet(privateKey);
      return {
        address: wallet.address,
        privateKey: privateKey,
      };
    },
    getContract: async ({contractAddress}) =>
      retryFunc(async evmProvider => {
        try {
          const contract = new ethers.Contract(
            contractAddress,
            localErc20ABI,
            evmProvider,
          );
          if (!contract) {
            console.error('no ether contract found');
          }
          const name = await contract.name();
          const decimals = await contract.decimals();
          const symbol = await contract.symbol();
          return {
            name,
            symbol,
            decimals,
          };
        } catch (e) {
          console.error(`error getting contract for ether ${e}`);
          throw e;
        }
      }, {}),
    // ERC-165 supportsInterface(ERC-721). ERC-20 and ERC-721 share the
    // approve selector, so an approval amount is offered for editing only
    // when this is false. A revert means "not an NFT"; when no node answers
    // the contract counts as one.
    isNftContract: async ({contractAddress}) =>
      retryFunc(async evmProvider => {
        try {
          const answer = await evmProvider.call({
            to: contractAddress,
            data: SUPPORTS_ERC721_CALL,
          });
          return /^0x0{63}1$/.test(String(answer));
        } catch (e) {
          if (isFailedCall(e)) {
            return false;
          }
          throw e;
        }
      }, true),
    getBalance: async ({address}) =>
      retryFunc(async evmProvider => {
        try {
          const balanceWei = await evmProvider.getBalance(address);
          return balanceWei.toString();
        } catch (e) {
          console.error('error in get balance from ether', e);
          throw e;
        }
      }),
    // Signs nothing with the user's key: see estimateBatchGas.
    getEstimateFeeForBatchTransaction: async ({
      calls,
      privateKey,
      feesType,
      additionalL1FeePercentage,
      isFetchNonce,
      existingNonce,
    }) => {
      if (calls?.length > BATCH_MAX_CALLS) {
        throw new Error(
          `The batch has ${calls.length} calls; at most ${BATCH_MAX_CALLS} can be sent together. Remove some and try again.`,
        );
      }
      return retryFunc(async evmProvider => {
        try {
          const wallet = new ethers.Wallet(privateKey);
          let currentNonce;
          if (isFetchNonce || existingNonce == null) {
            currentNonce = await EVMChain(
              chain_name,
              undefined,
              customRpcUrl,
            ).getNonce({
              address: wallet.address,
            });
          } else if (existingNonce) {
            currentNonce = existingNonce;
          }

          const estimateGas = await estimateBatchGas(
            evmProvider,
            wallet.address,
            calls,
          );
          return await calculateTotalFees({
            evmProvider,
            feesType,
            estimateGas,
            toAddress: wallet.address,
            data: isLayer2Chain(chain_name) ? getBatchL1Data(calls) : undefined,
            additionalL1FeePercentage,
            isFetchNonce,
            existingNonce: currentNonce,
            ignoreFetchingNonce: true,
          });
        } catch (e) {
          console.error('error in get token fees for batch transaction', e);
          const batchError = describeBatchExecuteError(e);
          throw batchError ? new Error(batchError) : e;
        }
      });
    },
    getEstimateFeeForToken: async ({
      fromAddress,
      toAddress,
      contractAddress,
      amount,
      decimals,
      privateKey,
      feesType,
      additionalL1FeePercentage,
      isFetchNonce,
      existingNonce,
    }) =>
      retryFunc(async evmProvider => {
        try {
          const wallet = new ethers.Wallet(privateKey);
          let walletSigner = wallet.connect(evmProvider);
          const contract = new ethers.Contract(
            contractAddress,
            localErc20ABI,
            walletSigner,
          );

          const value = convertToSmallAmount(amount, decimals);
          const estimateGas = await contract[
            'transfer(address,uint256)'
          ].estimateGas(toAddress, value);

          return await calculateTotalFees({
            evmProvider,
            feesType,
            value,
            estimateGas,
            fromAddress,
            toAddress,
            erc20TokenContract: contract,
            additionalL1FeePercentage,
            isFetchNonce,
            existingNonce,
          });
        } catch (e) {
          console.error('error in get token fees for ether', e);
          throw e;
        }
      }),

    getEstimateFee: async ({
      fromAddress,
      toAddress,
      amount,
      feesType,
      additionalL1FeePercentage,
      isFetchNonce,
      existingNonce,
    }) =>
      retryFunc(async evmProvider => {
        try {
          const value = convertToSmallAmount(amount, 18);
          const payload = {
            from: fromAddress,
            to: toAddress,
            value,
          };
          const estimateGas = await evmProvider.estimateGas(payload);
          return await calculateTotalFees({
            estimateGas,
            evmProvider,
            fromAddress,
            toAddress,
            value,
            feesType,
            additionalL1FeePercentage,
            isFetchNonce,
            existingNonce,
          });
        } catch (e) {
          console.error('Error in gas fee', e);
          throw e;
        }
      }),
    getEstimateSwapFee: async ({
      fromAddress,
      swapData,
      feesType,
      additionalL1FeePercentage,
      isFetchNonce,
      existingNonce,
      amount,
      contractAddress,
      decimal,
    }) => {
      // Checked before pricing too, so the screen says why before Confirm.
      if (swapData) {
        refuseUnsafeEvmSwap({
          swapData,
          from: fromAddress,
          amount,
          contractAddress,
          decimal,
        });
      }
      return retryFunc(async evmProvider => {
        try {
          if (!swapData) {
            // Callers must route transfers without swap calldata to
            // getEstimateFee/getEstimateFeeForToken. Estimating anything here
            // would silently price the wrong transaction.
            throw new Error('getEstimateSwapFee requires swapData');
          }
          let estimateGas;
          const value = swapData.value || '0x0';
          const finalToAddress = swapData.to;

          try {
            estimateGas = await evmProvider.estimateGas({
              from: fromAddress,
              to: swapData.to,
              value: swapData.value || '0x0',
              data: swapData.data || '0x',
            });
            estimateGas = (BigInt(estimateGas) * 140n) / 100n;
          } catch (estimateError) {
            // This only runs after approvals are settled (calculateExchange
            // defers the swap estimate for approval-flow quotes), so a revert
            // means the quote itself is bad or expired — never price the fee
            // off a fallback gas limit that hides it. A node that did not run
            // it says nothing about the quote: the next one is asked.
            console.error('Swap fee simulation failed', estimateError);
            throw new Error(
              isFailedCall(estimateError)
                ? SWAP_QUOTE_EXPIRED_ERROR
                : SWAP_TEST_RUN_UNANSWERED_MESSAGE,
            );
          }

          return await calculateTotalFees({
            estimateGas,
            evmProvider,
            fromAddress,
            toAddress: finalToAddress,
            value,
            data: swapData.data,
            feesType,
            additionalL1FeePercentage,
            isFetchNonce,
            existingNonce,
          });
        } catch (e) {
          console.error('Error in getEstimateSwapFee', e);
          throw e;
        }
      });
    },
    createCall: async ({toAddress, amount, decimals}) => {
      try {
        requireReceiver(toAddress);
        return [toAddress, convertToSmallAmount(amount, decimals ?? 18), '0x'];
      } catch (e) {
        console.error('Error in createCall', e);
        throw e;
      }
    },
    createTokenCall: async ({contractAddress, toAddress, amount, decimals}) => {
      try {
        requireReceiver(toAddress);
        await refuseChangedDecimals(contractAddress, decimals);
        const erc20Interface = new ethers.Interface(erc20Abi);
        const finalAmount = convertToSmallAmount(amount, decimals);
        return [
          contractAddress,
          '0',
          erc20Interface.encodeFunctionData('transfer', [
            toAddress,
            finalAmount,
          ]),
        ];
      } catch (e) {
        console.error('Error in createTokenCall', e);
        throw e;
      }
    },
    // The most the Speed up or Cancel can cost: the gas limit times the fee
    // cap of the very transaction cancelTransaction / accelerateTransaction
    // sign.
    getEstimateFeeForPendingTransaction: async ({
      fromAddress,
      toAddress,
      value,
      feesType,
      data,
      nonce,
      pendingTxHash,
      isCancelTransaction,
      additionalL1FeePercentage,
    }) =>
      retryFunc(async evmProvider => {
        try {
          const {tx: builtTx} = await buildReplacementTransaction({
            evmProvider,
            from: fromAddress,
            to: toAddress,
            value,
            data,
            nonce,
            feesType,
            pendingTxHash,
            isCancelTransaction: !!isCancelTransaction,
          });
          const tx = {
            ...builtTx,
            gasLimit: withQuoteMargin(builtTx.gasLimit, chain_name),
          };
          const gasPrice = BigInt(tx.maxFeePerGas ?? tx.gasPrice);
          const maxFee = BigInt(tx.gasLimit) * gasPrice;
          // A rollup also charges the L1 data fee, which the signed fields
          // do not cap: it is added to what is shown, never to what is signed.
          const l1Fee = isLayer2Chain(chain_name)
            ? await getL1Fee({
                to: tx.to,
                amount: tx.value ?? 0n,
                data: tx.data,
                estimateGas: tx.gasLimit,
                gasFee: gasPrice,
                maxPriorityFeePerGas: tx.maxPriorityFeePerGas ?? gasPrice,
                evmProvider,
                additionalL1FeePercentage,
                nonce: tx.nonce,
              })
            : 0n;
          return {
            fee: parseBalance((maxFee + l1Fee).toString(), 18),
            estimateGas: tx.gasLimit,
            gasFee: gasPrice,
            // Signed as the most this replacement may cost.
            quoted: toQuotedFields(tx),
          };
        } catch (e) {
          const {reason} = await errorDecoder.decode(e);
          console.error('Error in getEstimateFeeForPendingTransaction', reason);
          throw new Error(reason);
        }
      }),
    getTokenBalance: async ({address, contractAddress}) => {
      // An address without this token's code answers too: with nothing, or a
      // refused call. Only when all nodes say so is there no balance. ethers
      // also reports an answer that belongs to no request as BAD_DATA: there
      // `value` is that answer, not the bytes the call returned.
      let isNoToken = true;
      try {
        return await retryFunc(async evmProvider => {
          try {
            const contract = new ethers.Contract(
              contractAddress,
              localErc20ABI,
              evmProvider,
            );
            const balance = await contract.balanceOf(address);
            return balance.toString();
          } catch (e) {
            console.error(`error getting token balance for ether ${e}`);
            isNoToken =
              isNoToken &&
              ((e?.code === 'BAD_DATA' && typeof e?.value === 'string') ||
                isCallReverted(e));
            throw e;
          }
        });
      } catch (e) {
        if (isNoToken) {
          return '0';
        }
        throw e;
      }
    },
    getTransactions: async ({address, pendingTransactions, key}) => {
      let savedPayments;
      let unreadHashes;
      try {
        const pending = await getPendingTransactions({
          pendingTransactions,
          key,
        });
        ({savedPayments, unreadHashes} = pending);
        let tempPendingTransactions = pending.pendingTransactionsData;
        const transactions = await EvmServices[chain_name]?.getTransactions({
          chain_name,
          address,
        });
        const settledHashes = [...pending.doneHashes];
        if (Array.isArray(transactions?.data)) {
          const batchContractAddress =
            BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name];
          const transactionsData = transactions?.data.map(item => {
            const bnValue = BigInt(item?.value);
            const txHash = item?.hash;
            const foundIndex = tempPendingTransactions.findIndex(
              pendingTransaction =>
                isSettledBy(
                  pendingTransaction?.extraPendingTransactionData,
                  item,
                  {address},
                ),
            );

            if (foundIndex !== -1) {
              const {deletedObject, updatedArray} = deleteItemAtIndex(
                tempPendingTransactions,
                foundIndex,
              );
              if (deletedObject && Array.isArray(updatedArray)) {
                settledHashes.push(
                  deletedObject?.extraPendingTransactionData?.txHash,
                );
                tempPendingTransactions = updatedArray;
              }
            }
            const toAddress = item?.to?.toLowerCase();
            const fromAddress = item?.from?.toLowerCase();
            const normalizedAddress = address?.toLowerCase();
            const isBatch =
              (batchContractAddress &&
                toAddress === batchContractAddress.toLowerCase()) ||
              (toAddress === normalizedAddress &&
                fromAddress === normalizedAddress &&
                item?.input?.startsWith(BATCH_EXECUTE_SELECTOR));
            const amount = isBatch
              ? decodeBatchTotalAmount(item?.input)
              : bnValue.toString();
            return {
              amount,
              link: txHash,
              url: getExplorerTxUrl(chain_name, txHash),
              status: Number(item?.txreceipt_status) ? 'SUCCESS' : 'FAIL',
              date: item?.timeStamp * 1000, //new Date(transaction.raw_data.timestamp),
              from: item?.from,
              to: item?.to,
              totalCourse: '0$',
              transactionType: getEVMTransactionType(item, isBatch, chain_name),
              blockNumber: item?.blockNumber ?? null,
              confirmations: item?.confirmations ?? null,
            };
          });
          // Only now: after an unreadable row above the payment is still shown
          // from the saved list, so it must also stay in it.
          settledHashes
            .concat(pending.getSettledUnknown(transactions.data, {address}))
            .forEach(pending.removePending);
          const finalTransactions = [
            ...tempPendingTransactions,
            ...transactionsData,
          ];
          return finalTransactions.sort(
            (a, b) => new Date(b.date) - new Date(a.date),
          );
        }
        // The explorer gave no list. The caller keeps the history it knows and
        // adds the payments saved here.
        if (EvmServices[chain_name] || unreadHashes.length) {
          throw new Error('The history could not be read');
        }
        return savedPayments;
      } catch (e) {
        console.error(`error getting transactions for ether ${e}`);
        throw Object.assign(new Error('The history could not be read'), {
          savedPayments,
          unreadHashes,
        });
      }
    },
    getTransaction: async ({txHash, contractAddress, address}) => {
      try {
        const [tx, receipt] = await Promise.all([
          safeGetTransactionData(txHash),
          safeGetTransactionStatus(txHash),
        ]);
        if (!tx) {
          return {data: null};
        }
        let blockTimestamp = null;
        let confirmations = null;
        if (receipt?.blockNumber) {
          try {
            const [block, conf] = await Promise.all([
              receipt.getBlock(),
              receipt.confirmations(),
            ]);
            blockTimestamp = block?.timestamp
              ? `0x${block.timestamp.toString(16)}`
              : null;
            confirmations = conf;
          } catch (e) {
            console.warn('Could not fetch block info', e);
          }
        }
        const blockNumber = tx.blockNumber
          ? parseInt(String(tx.blockNumber), 10)
          : null;
        const status =
          receipt === null
            ? 'PENDING'
            : receipt.status === 1
            ? 'SUCCESS'
            : 'FAILED';
        const batchContractAddress =
          BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name];
        const toAddr = tx.to?.toLowerCase();
        const fromAddr = tx.from?.toLowerCase();
        const isBatchTx =
          (batchContractAddress &&
            toAddr === batchContractAddress.toLowerCase()) ||
          (toAddr === fromAddr && tx.data?.startsWith(BATCH_EXECUTE_SELECTOR));
        // For ERC20/BEP20 token transfers the native `value` is 0 and the real
        // amount + recipient live in the `transfer(address,uint256)` calldata.
        // A token's page reads only a transfer call to that token's own
        // contract; a coin's page reads only the coin amount. Anything else (a
        // stake, a claim, another token) is not a transfer of the coin shown:
        // only how it ended is returned, never an amount or a receiver.
        const selector =
          typeof tx.data === 'string' && tx.data.length >= 10
            ? tx.data.slice(0, 10).toLowerCase()
            : '';
        const erc20Transfer =
          contractAddress &&
          !isBatchTx &&
          selector === TRANSFER_SELECTOR &&
          toAddr === contractAddress.toLowerCase()
            ? parseTransaction(tx.data)
            : null;
        // For a token batch, the per-token amount + recipient live inside the
        // sub-calls; the native batch total (decodeBatchTotalAmount) would be 0.
        const batchTokenTransfer =
          isBatchTx && contractAddress
            ? decodeBatchTokenTransfer(
                tx.data,
                contractAddress,
                // The page of somebody the batch paid.
                address?.toLowerCase() === fromAddr ? undefined : address,
              )
            : null;
        if (
          contractAddress &&
          !batchTokenTransfer &&
          erc20Transfer?.value == null
        ) {
          return {
            data: {
              isStatusOnly: true,
              link: tx.hash,
              status,
              blockNumber,
              blockTimestamp,
              confirmations,
            },
          };
        }
        const txAmount = batchTokenTransfer
          ? getReceivedAmount(
              receipt,
              contractAddress,
              batchTokenTransfer.receivers,
            ) ?? batchTokenTransfer.amount
          : erc20Transfer
          ? getReceivedAmount(receipt, contractAddress, [
              erc20Transfer.toAddress,
            ]) ?? erc20Transfer.value
          : isBatchTx
          ? decodeBatchTotalAmount(tx.data)
          : tx.value.toString();
        const isNotMoved =
          !!erc20Transfer &&
          status === 'SUCCESS' &&
          (await didTokenStay(tx, receipt));
        return {
          data: {
            link: tx.hash,
            from: tx.from,
            to: erc20Transfer?.toAddress || batchTokenTransfer?.to || tx.to,
            url: getExplorerTxUrl(chain_name, txHash),
            amount: txAmount,
            blockNumber,
            blockTimestamp,
            confirmations,
            input: tx.data,
            gasPrice: tx.gasPrice ? `0x${tx.gasPrice.toString(16)}` : null,
            gasUsed: receipt?.gasUsed
              ? `0x${receipt.gasUsed.toString(16)}`
              : null,
            status: isNotMoved ? 'FAILED' : status,
          },
        };
      } catch (e) {
        console.error(`error getting transaction for ether ${e}`);
        return {data: null};
      }
    },
    // `saved`: the app's own record of this payment (helper/pendingPayment),
    // when it has one. It then replaces the node's copy for everything that
    // is shown and re-signed; the node is only asked whether the transaction
    // is still pending.
    getTransactionForUpdate: async ({from, txHash, decimals, saved}) => {
      const foundTransactions = await safeGetTransactionStatus(txHash);
      if (foundTransactions) {
        throw new Error('Transaction is already succeed');
      }
      const nodeCopy = await safeGetTransactionData(txHash);
      if (!nodeCopy) {
        throw new Error('Transaction not found');
      }
      const savedRecord = isPendingPaymentRecord(saved) ? saved : null;
      const tr = savedRecord
        ? {
            hash: nodeCopy.hash,
            nonce: savedRecord.nonce,
            data: savedRecord.data,
            value: savedRecord.value,
            from: savedRecord.from,
            to: savedRecord.to,
          }
        : nodeCopy;
      // Only the wallet's own pending payment can be sped up or cancelled.
      if (
        typeof from === 'string' &&
        tr?.from?.toLowerCase?.() !== from.toLowerCase()
      ) {
        throw new Error('This transaction was not sent from this wallet');
      }

      const pendingNonce = await EVMChain(
        chain_name,
        undefined,
        customRpcUrl,
      ).getSafelyLatestNonce({
        address: from,
      });
      if (pendingNonce !== tr?.nonce) {
        throw new Error(
          'Transaction is in queue, Please update first pending transactions.',
        );
      }
      const hash = tr.hash;
      const decodeTx = parseTransaction(tr.data);
      let contractDetails = null;
      if (decodeTx?.toAddress) {
        contractDetails = await EVMChain(
          chain_name,
          undefined,
          customRpcUrl,
        ).getContract({
          contractAddress: tr?.to,
        });
        if (contractDetails?.decimals != null) {
          contractDetails = {
            ...contractDetails,
            decimals: Number(contractDetails?.decimals),
          };
        }
      }

      const amount = decodeTx?.value || tr?.value?.toString();
      const toAddress = decodeTx?.toAddress || tr?.to;
      const localDecimals = contractDetails?.decimals ?? decimals;
      const formatAmount = parseBalance(amount, localDecimals);
      return {
        amount: formatAmount,
        link: hash,
        url: getExplorerTxUrl(chain_name, txHash),
        status: 'PENDING',
        from: tr?.from,
        to: toAddress,
        contractDetails,
        extraPendingTransactionData: {
          txHash: hash,
          nonce: tr?.nonce,
          data: tr?.data,
          value: tr?.value?.toString(),
          from: tr?.from,
          to: tr?.to,
          isLocallyVerified: !!savedRecord,
        },
      };
    },

    getTokenTransactions: async ({
      address,
      contractAddress,
      decimal,
      pendingTransactions,
      key,
    }) => {
      let savedPayments;
      let unreadHashes;
      try {
        const pending = await getPendingTransactions({
          pendingTransactions,
          key,
        });
        ({savedPayments, unreadHashes} = pending);
        let tempPendingTransactions = pending.pendingTransactionsData;
        const transactions = await EvmServices[chain_name]?.getTransactions({
          address,
          contractAddress,
          decimals: decimal,
          chain_name,
        });
        const settledHashes = [...pending.doneHashes];
        if (Array.isArray(transactions?.data)) {
          const batchContractAddress =
            BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name];
          const transactionsData = transactions?.data.map(item => {
            const bnValue = BigInt(item?.value);
            const txHash = item?.hash;
            const foundIndex = tempPendingTransactions.findIndex(
              pendingTransaction =>
                isSettledBy(
                  pendingTransaction?.extraPendingTransactionData,
                  item,
                  {address, isToken: true},
                ),
            );

            if (foundIndex !== -1) {
              const {deletedObject, updatedArray} = deleteItemAtIndex(
                tempPendingTransactions,
                foundIndex,
              );
              if (deletedObject && Array.isArray(updatedArray)) {
                settledHashes.push(
                  deletedObject?.extraPendingTransactionData?.txHash,
                );
                tempPendingTransactions = updatedArray;
              }
            }
            const toAddress = item?.to?.toLowerCase();
            const fromAddress = item?.from?.toLowerCase();
            const normalizedAddress = address?.toLowerCase();
            const isBatch =
              (batchContractAddress &&
                toAddress === batchContractAddress.toLowerCase()) ||
              (toAddress === normalizedAddress &&
                fromAddress === normalizedAddress &&
                item?.input?.startsWith(BATCH_EXECUTE_SELECTOR));
            return {
              amount: bnValue.toString(),
              link: txHash,
              url: getExplorerTxUrl(chain_name, txHash),
              // A failed transaction writes no transfer: a listed one happened,
              // also while the explorer counts no confirmations yet.
              status: 'SUCCESS',
              date: item?.timeStamp * 1000, //new Date(transaction.raw_data.timestamp),
              from: item?.from,
              to: item?.to,
              contractAddress: item?.contractAddress,
              totalCourse: '0$',
              transactionType: getEVMTransactionType(item, isBatch, chain_name),
              blockNumber: item?.blockNumber ?? null,
              confirmations: item?.confirmations ?? null,
            };
          });
          // Only now: after an unreadable row above the payment is still shown
          // from the saved list, so it must also stay in it.
          settledHashes
            .concat(
              pending.getSettledUnknown(transactions.data, {
                address,
                isToken: true,
              }),
            )
            .forEach(pending.removePending);
          const finalTransactions = [
            ...tempPendingTransactions,
            // Anyone can make a token write a transfer of 0 "from" this wallet
            // to an address that looks like a known one.
            ...transactionsData.filter(({amount}) => amount !== '0'),
          ];
          return finalTransactions.sort(
            (a, b) => new Date(b.date) - new Date(a.date),
          );
        }
        // The explorer gave no list. The caller keeps the history it knows and
        // adds the payments saved here.
        if (EvmServices[chain_name] || unreadHashes.length) {
          throw new Error('The history could not be read');
        }
        return savedPayments;
      } catch (e) {
        console.error(`error getting token transactions for ether ${e}`);
        throw Object.assign(new Error('The history could not be read'), {
          savedPayments,
          unreadHashes,
        });
      }
    },
    // WalletConnect eth_signTransaction / eth_sendTransaction. The payload's
    // transactionData is the canonical allow-listed tx the user reviewed
    // (helper/evmTxReview, re-derived from the store by the walletConnect
    // thunk); only its fields reach the signer, with chainId and the EIP-1559
    // fees carried through. KIML-002. `shownFee`: the highest fee of the
    // request screen, null when it had none.
    signRawTransaction: async ({payload, privateKey, shownFee}) => {
      try {
        const wallet = new ethers.Wallet(privateKey);
        const request = toEthersTransactionRequest(
          payload?.transactionData || {},
        );
        // Populate first so the raw tx handed back to the dApp is
        // broadcastable (nonce / gas / chainId filled in when the request
        // left them out); explicit fields from the request are kept.
        const populated = await retryFunc(async evmProvider =>
          wallet.connect(evmProvider).populateTransaction(request),
        );
        return await wallet.signTransaction(
          await keepToShownFee(populated, {
            shownFee,
            isGasSet: request.gasLimit != null,
          }),
        );
      } catch (e) {
        const {reason} = await errorDecoder.decode(e);
        console.error('Error in sign raw ether transaction', reason);
        throw e;
      }
    },
    sendRawTransaction: async ({payload, privateKey, shownFee}) => {
      try {
        const request = toEthersTransactionRequest(
          payload?.transactionData || {},
        );
        const res = await createSendTransaction(
          new ethers.Wallet(privateKey),
          request,
          {shownFee, isGasSet: request.gasLimit != null},
        );
        // eth_sendTransaction's JSON-RPC result is the 32-byte tx hash.
        // createSendTransaction resolves an ethers TransactionResponse on the
        // broadcast and "already in mempool" paths and a bare hash only on its
        // fallback path; the dApp (viem/wagmi) dereferences the result as a
        // hash, so a serialised object makes its receipt wait throw.
        return typeof res === 'string' ? res : res?.hash;
      } catch (e) {
        const {reason} = await errorDecoder.decode(e);
        console.error('Error in send raw ether transaction', reason);
        throw e;
      }
    },
    // Read-only figures for the WalletConnect review screen: the network's
    // current fee data, and the gas the node estimates for the canonical tx
    // when the site gave no limit. Each value is a decimal string, or null
    // when the node could not provide it; null when no node answered at all.
    // Nothing here is signed.
    // Read-only preview of a WalletConnect request (eth_simulateV1 with
    // traced coin transfers, no nonce or fee checks; see simulateCalls).
    // Display only.
    simulateWalletConnectCalls: simulateCalls,
    estimateWalletConnectTx: async ({tx}) =>
      retryFunc(async evmProvider => {
        const request = toEthersTransactionRequest(tx);
        // A node that cannot give fee data is skipped for the next one.
        const feeData = await evmProvider.getFeeData();
        // An estimate that reverts is an answer, not a node failure.
        const gasLimit =
          request.gasLimit == null
            ? await evmProvider
                .estimateGas({
                  from: request.from,
                  to: request.to,
                  data: request.data,
                  value: request.value,
                })
                .catch(() => null)
            : null;
        // The account's next nonce, counting its pending transactions
        // (what Advanced starts from); null when the node cannot read it.
        const nonce = request.from
          ? await evmProvider
              .getTransactionCount(request.from, 'pending')
              .catch(() => null)
          : null;
        const text = value => (value == null ? null : value.toString());
        return {
          gasLimit: text(gasLimit),
          gasPrice: text(feeData?.gasPrice),
          maxFeePerGas: text(feeData?.maxFeePerGas),
          maxPriorityFeePerGas: text(feeData?.maxPriorityFeePerGas),
          baseFeePerGas: text(
            (await readBaseFee(evmProvider, feeData)) || null,
          ),
          nonce: text(nonce),
        };
      }, null),
    // Read-only figures behind the request screen's network fee
    // (helper/evmNetworkFee): the node's gas estimate (always, so a site
    // limit below it shows), its fee data, the sender's balance and what a
    // rollup charges on top for the bytes. Each a decimal string or null; null
    // when no node gave fee data.
    estimateWalletConnectFee: async ({tx}) =>
      retryFunc(async evmProvider => {
        const request = toEthersTransactionRequest(tx);
        const feeData = await evmProvider.getFeeData();
        const gasNeeded = await evmProvider
          .estimateGas({
            from: request.from,
            to: request.to,
            data: request.data,
            value: request.value,
          })
          .catch(() => null);
        const balance = request.from
          ? await evmProvider.getBalance(request.from).catch(() => null)
          : null;
        const l1FeeWei = await getSiteL1Fee(evmProvider, {
          to: request.to,
          amount: request.value,
          data: request.data,
          gasLimit: request.gasLimit ?? gasNeeded ?? 21000n,
          nonce: request.nonce,
          feeData,
        });
        const text = value => (value == null ? null : value.toString());
        return {
          l1FeeWei,
          gasNeeded: text(gasNeeded),
          gasPrice: text(feeData?.gasPrice),
          maxFeePerGas: text(feeData?.maxFeePerGas),
          maxPriorityFeePerGas: text(feeData?.maxPriorityFeePerGas),
          baseFeePerGas: text(
            (await readBaseFee(evmProvider, feeData)) || null,
          ),
          balanceWei: text(balance),
        };
      }, null),
    // The same figures for a WalletConnect wallet_sendCalls batch, the one
    // execute() transaction the wallet sends to its own account: the gas of
    // estimateBatchGas (nothing signed with the user's key) and, under
    // `signer`, the gas limit and price sendBatchTransaction sets, so the
    // balance check uses what is sent. Null when no node priced it.
    estimateWalletConnectBatchFee: async ({batch}) => {
      if (!BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name]) {
        return null;
      }
      const calls = batch.calls.map(call => ({
        ...call,
        value: BigInt(call.value),
      }));
      return retryFunc(async evmProvider => {
        const gas = await estimateBatchGas(evmProvider, batch.from, calls);
        const feeData = await evmProvider.getFeeData();
        const price = await getEtherGasPrice(undefined, evmProvider);
        const balance = await evmProvider
          .getBalance(batch.from)
          .catch(() => null);
        const l1FeeWei = await getSiteL1Fee(evmProvider, {
          to: batch.from,
          data: isLayer2Chain(chain_name) ? getBatchL1Data(calls) : undefined,
          gasLimit: gas,
          feeData,
        });
        const text = value => (value == null ? null : value.toString());
        const gasLimit = text(gas + extraEstimate);
        return {
          l1FeeWei,
          gasNeeded: text(gas),
          gasPrice: text(feeData?.gasPrice),
          maxFeePerGas: text(feeData?.maxFeePerGas),
          maxPriorityFeePerGas: text(feeData?.maxPriorityFeePerGas),
          baseFeePerGas: text(price.baseFeePerGas || null),
          balanceWei: text(balance),
          signer: isEip1559NotSupported(chain_name)
            ? {gasLimit, gasPrice: text(price.gasPrice)}
            : {
                gasLimit,
                maxFeePerGas: text(price.gasPrice),
                maxPriorityFeePerGas: text(
                  validatePriorityFee(
                    price.maxPriorityFeePerGas,
                    price.gasPrice,
                  ),
                ),
              },
        };
      }, null);
    },
    personalSign: async ({signTypeData, privateKey}) =>
      retryFunc(async evmProvider => {
        try {
          const message = signTypeData;
          // Only text is signed: a hex string as raw bytes, any other string
          // as UTF-8 (the same reading as evmSignReview on the screen).
          if (typeof message !== 'string') {
            throw new Error('The message to sign must be text');
          }
          const walletSigner = new ethers.Wallet(privateKey).connect(
            evmProvider,
          );
          return await walletSigner.signMessage(
            ethers.isHexString(message) ? ethers.getBytes(message) : message,
          );
        } catch (e) {
          const {reason} = await errorDecoder.decode(e);
          console.error('Error in personal sign ether transaction', reason);
          return Promise.reject(reason);
        }
      }),
    signTypedData: async ({privateKey, signTypeData}) => {
      try {
        // Imported keys may carry a 0x prefix (ethers accepts both), but
        // Buffer.from(..., 'hex') stops decoding at the 'x' and would yield
        // an empty buffer, so strip it and require a full 32-byte key.
        const rawPrivateKey = privateKey?.toLowerCase()?.startsWith('0x')
          ? privateKey.substring(2)
          : privateKey;
        // eslint-disable-next-line no-undef
        const buffer = Buffer.from(rawPrivateKey, 'hex');
        if (buffer.length !== 32) {
          throw new Error('Invalid private key length for sign typed data');
        }
        // The same reading as the review screen (evmTypedDataReview), so
        // what is signed is what was shown.
        const parsed = parseEvmTypedDataParam(signTypeData);
        if (!parsed) {
          throw new Error('Typed data could not be read');
        }
        return metamaskSignTypedData({
          privateKey: buffer,
          data: parsed.data,
          version: parsed.version,
        });
      } catch (e) {
        const {reason} = await errorDecoder.decode(e);
        console.error('Error in sign typed data transaction', reason);
        return Promise.reject(reason);
      }
    },
    send: async ({
      to,
      from,
      amount,
      privateKey,
      estimateGas,
      gasFee,
      feesType,
      maxPriorityFeePerGas,
      isMax,
      nonce,
    }) => {
      // Without a valid receiver the transaction would create a contract
      // with the amount in it.
      requireReceiver(to);
      try {
        const {builtTx: tx, isShort} = await retryFunc(async evmProvider => {
          let finalEstimateGas = estimateGas;

          if (typeof finalEstimateGas !== 'bigint') {
            finalEstimateGas = await evmProvider.estimateGas({
              from: from,
              to: to,
              value: convertToSmallAmount(amount, 18),
            });
          }
          let finalGasPrice = gasFee;
          let finalMaxPriorityFeePerGas = maxPriorityFeePerGas;
          if (typeof finalGasPrice !== 'bigint') {
            const gasFeeData = await getEtherGasPrice(feesType, evmProvider);
            finalGasPrice = gasFeeData?.gasPrice;
            finalMaxPriorityFeePerGas = gasFeeData?.maxPriorityFeePerGas;
          }

          const balanceWei = await evmProvider.getBalance(from);
          const balanceEther = parseBalance(balanceWei, 18);
          const transactionFee = finalEstimateGas * finalGasPrice;
          const estimateFee = parseBalance(transactionFee, 18);
          let finalAmount = amount;
          const feeBN = new BigNumber(estimateFee);
          const totalAmount = new BigNumber(finalAmount).plus(feeBN);
          const balanceBN = new BigNumber(balanceEther);
          // Only Max follows the balance. Any other amount is signed as the
          // user confirmed it, or not at all.
          const isShortBalance = balanceBN.lt(totalAmount);
          if (isShortBalance && isMax) {
            finalAmount = balanceBN.minus(feeBN).toString();
          }
          const builtTx = {
            type: 2,
            from: from,
            to: to,
            value: convertToSmallAmount(finalAmount, 18),
            gasLimit: finalEstimateGas,
            maxFeePerGas: finalGasPrice,
            // Tip stays a tip even on max-send. Setting tip = cap would make
            // the whole maxFeePerGas the effective price (~2x a normal send);
            // the amount clamp already reserves gasLimit * maxFee, so the
            // unspent cap is refunded as a few wei of dust instead.
            maxPriorityFeePerGas: validatePriorityFee(
              finalMaxPriorityFeePerGas,
              finalGasPrice,
            ),
            nonce,
          };
          if (isEip1559NotSupported(chain_name)) {
            delete builtTx.type;
            delete builtTx.maxPriorityFeePerGas;
            delete builtTx.maxFeePerGas;
            builtTx.gasPrice = finalGasPrice;
          }
          return {builtTx, isShort: isShortBalance && !isMax};
        });
        if (isShort) {
          throw notSentError(SEND_BALANCE_SHORT_MESSAGE);
        }
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
        console.error('Error in send ether transaction', e);
        if (e?.userTitle || isMaybeSent(e)) {
          throw e;
        }
        const {reason} = await errorDecoder.decode(e);
        throw new Error(reason);
      }
    },

    cancelTransaction: async ({
      from,
      nonce,
      privateKey,
      feesType,
      pendingTxHash,
      quoted,
    }) => {
      try {
        const replacement = await retryFunc(evmProvider =>
          buildReplacementTransaction({
            evmProvider,
            from,
            nonce,
            feesType,
            pendingTxHash,
            isCancelTransaction: true,
          }),
        );
        return await createSendTransaction(
          new ethers.Wallet(privateKey),
          signWithinQuote(replacement, quoted),
        );
      } catch (e) {
        if (e?.userTitle || isMaybeSent(e)) {
          throw e;
        }
        const {reason} = await errorDecoder.decode(e);
        console.error('Error in cancel ether transaction', reason);
        throw new Error(reason);
      }
    },
    accelerateTransaction: async ({
      from,
      to,
      nonce,
      value,
      privateKey,
      feesType,
      data,
      pendingTxHash,
      quoted,
    }) => {
      try {
        const replacement = await retryFunc(evmProvider =>
          buildReplacementTransaction({
            evmProvider,
            from,
            to,
            value,
            data,
            nonce,
            feesType,
            pendingTxHash,
            isCancelTransaction: false,
          }),
        );
        return await createSendTransaction(
          new ethers.Wallet(privateKey),
          signWithinQuote(replacement, quoted),
        );
      } catch (e) {
        if (e?.userTitle || isMaybeSent(e)) {
          throw e;
        }
        const {reason} = await errorDecoder.decode(e);
        console.error(
          'Error in accelerate ether Transaction  transaction',
          reason,
        );
        throw new Error(reason);
      }
    },
    sendBatchTransaction: async ({
      calls,
      privateKey,
      estimateGas,
      gasFee,
      feesType,
      maxPriorityFeePerGas,
      nonce,
      // WalletConnect only: the highest fee of the request screen.
      shownFee,
    }) => {
      try {
        const tx = await retryFunc(async evmProvider => {
          const walletSigner = new ethers.Wallet(privateKey).connect(
            evmProvider,
          );
          const delegatedContract = new ethers.Contract(
            walletSigner.address,
            contractABI,
            walletSigner,
          );

          // Create authorization with incremented nonce for same-wallet transactions
          const auth = await createAuthorization(
            walletSigner,
            Number(nonce) + 1,
            BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name],
          );
          let finalEstimateGas = estimateGas;
          if (typeof finalEstimateGas !== 'bigint') {
            // Without `auth`: it goes only into the transaction that is sent.
            finalEstimateGas = await estimateBatchGas(
              evmProvider,
              walletSigner.address,
              calls,
            );
          }
          let finalGasPrice = gasFee;
          let finalMaxPriorityFeePerGas = maxPriorityFeePerGas;
          if (typeof finalGasPrice !== 'bigint') {
            const gasFeeData = await getEtherGasPrice(feesType, evmProvider);
            finalGasPrice = gasFeeData?.gasPrice;
            finalMaxPriorityFeePerGas = gasFeeData?.maxPriorityFeePerGas;
          }

          const options = {
            type: 4,
            gasLimit: finalEstimateGas + extraEstimate,
            maxFeePerGas: finalGasPrice,
            maxPriorityFeePerGas: validatePriorityFee(
              finalMaxPriorityFeePerGas,
              finalGasPrice,
            ),
            nonce,
            authorizationList: [auth],
          };

          if (isEip1559NotSupported(chain_name)) {
            delete options.maxPriorityFeePerGas;
            delete options.maxFeePerGas;
            delete options.type;
            options.gasPrice = finalGasPrice;
          }
          return await delegatedContract[
            'execute((address,uint256,bytes)[])'
          ].populateTransaction(calls, options);
        });
        return await createSendTransaction(new ethers.Wallet(privateKey), tx, {
          shownFee,
        });
      } catch (e) {
        console.error('Error in send ether batch transaction', e);
        // A refusal written for the user, or a batch that may have been
        // sent, keeps its meaning.
        if (e?.userTitle || isMaybeSent(e)) {
          throw e;
        }
        const batchError = describeBatchExecuteError(e);
        if (batchError) {
          throw new Error(batchError);
        }
        const {reason} = await errorDecoder.decode(e);
        throw new Error(reason);
      }
    },
    sendToken: async ({
      to,
      amount,
      privateKey,
      estimateGas,
      gasFee,
      contractAddress,
      decimal,
      feesType,
      maxPriorityFeePerGas,
      nonce,
    }) => {
      try {
        requireReceiver(to);
        await refuseChangedDecimals(contractAddress, decimal);
        const decimals = Number(decimal);
        const tx = await retryFunc(async evmProvider => {
          const walletSigner = new ethers.Wallet(privateKey).connect(
            evmProvider,
          );
          const contract = new ethers.Contract(
            contractAddress,
            localErc20ABI,
            walletSigner,
          );
          let finalEstimateGas = estimateGas;
          const value = convertToSmallAmount(amount, decimals);
          if (typeof finalEstimateGas !== 'bigint') {
            finalEstimateGas = await contract[
              'transfer(address,uint256)'
            ].estimateGas(to, value);
          }
          let finalGasPrice = gasFee;
          let finalMaxPriorityFeePerGas = maxPriorityFeePerGas;
          if (typeof finalGasPrice !== 'bigint') {
            const gasFeeData = await getEtherGasPrice(feesType, evmProvider);
            finalGasPrice = gasFeeData?.gasPrice;
            finalMaxPriorityFeePerGas = gasFeeData?.maxPriorityFeePerGas;
          }
          const options = {
            type: 2,
            gasLimit: finalEstimateGas, // 100000
            maxFeePerGas: finalGasPrice,
            maxPriorityFeePerGas: validatePriorityFee(
              finalMaxPriorityFeePerGas,
              finalGasPrice,
            ),
            nonce,
          };
          if (isEip1559NotSupported(chain_name)) {
            delete options.type;
            delete options.maxPriorityFeePerGas;
            delete options.maxFeePerGas;
            options.gasPrice = finalGasPrice;
          }

          return await contract.transfer.populateTransaction(
            to,
            value,
            options,
          );
        });
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
        console.error('Error in send ether token transaction', e);
        if (e?.userTitle || isMaybeSent(e)) {
          throw e;
        }
        const {reason} = await errorDecoder.decode(e);
        throw new Error(reason);
      }
    },

    getNonce: async ({address}) => {
      let nonce = await EVMChain(
        chain_name,
        undefined,
        customRpcUrl,
      ).getSafelyPendingNonce({
        address,
      });
      if (nonce === 'not_found_pending_nonce') {
        nonce = await EVMChain(
          chain_name,
          undefined,
          customRpcUrl,
        ).getSafelyLatestNonce({
          address,
        });
        if (nonce === 'not_found_latest_nonce') {
          throw new Error('Not found node');
        }
      }
      return nonce;
    },
    getSafelyPendingNonce: ({address}) =>
      retryFunc(async evmProvider => {
        try {
          return await evmProvider.getTransactionCount(address, 'pending');
        } catch (e) {
          console.error(`error getSafelyPendingNonce ${e}`);
          throw e;
        }
      }, 'not_found_pending_nonce'),
    getSafelyLatestNonce: ({address}) =>
      retryFunc(async evmProvider => {
        try {
          return await evmProvider.getTransactionCount(address);
        } catch (e) {
          console.error(`error getSafelyPendingNonce ${e}`);
          throw e;
        }
      }, 'not_found_latest_nonce'),
    // Resolves to the receipt, {status:'failed', hash} for an on-chain revert
    // (with a `message` when a token payment moved nothing, didTokenStay), or
    // 'pending' — but 'pending' only once the whole `retries × interval`
    // budget is spent. A transient RPC failure (proxy 5xx/429, network blip)
    // while observing the tx is retried within the budget, never reported as
    // "took too long": the send flow shows that verdict to the user.
    waitForConfirmation: async ({
      transaction,
      retries = 15,
      interval = 5000,
    }) => {
      const normalizeResult = async result => {
        if (
          result &&
          typeof result === 'object' &&
          (result.status === 0 || result.status === 0n)
        ) {
          return {status: 'failed', hash: result.hash || null};
        }
        const signed = getLocallySignedEvmTransaction(result?.hash);
        if (await didTokenStay(signed, result)) {
          return {
            status: 'failed',
            hash: result.hash,
            message: TOKEN_NOT_MOVED_MESSAGE,
          };
        }
        return result;
      };
      const budgetMs =
        retries > 0 && interval > 0 ? retries * interval : DEFAULT_WAIT_MS;
      // A non-positive interval (0/null) must not turn the loop into a hot
      // spin of RPC calls for the whole budget.
      const stepMs = interval > 0 ? interval : DEFAULT_WAIT_INTERVAL_MS;
      const deadline = Date.now() + budgetMs;
      const remaining = () => deadline - Date.now();
      const pause = async () => {
        const ms = Math.min(stepMs, remaining());
        if (ms > 0) {
          await sleep(ms);
        }
      };
      // ethers also uses code TIMEOUT for a transport request timeout
      // ("timeout"); only wait()'s own deadline is a verdict, anything else
      // is transient and goes on to the receipt lookup.
      const isWaitTimeout = async e => {
        const {reason} = await errorDecoder.decode(e);
        return reason === 'wait for transaction timeout';
      };
      // A rejection from wait() is either a verdict (returned) or transient
      // (null): keep observing within the budget.
      const settleWaitError = async e => {
        if (e?.code === 'TRANSACTION_REPLACED') {
          if (e?.cancelled) {
            // An answer, not a lost one: helper/sendErrors waitForSent.
            throw Object.assign(new Error('transaction was cancelled'), {
              isOutcome: true,
            });
          }
          // Tx was sped up (higher gas) — replacement confirmed successfully
          return (await normalizeResult(e?.receipt)) || 'pending';
        }
        // Confirmed on-chain revert — return as failure, don't keep polling.
        if (e?.code === 'CALL_EXCEPTION' && e?.receipt) {
          return normalizeResult(e.receipt);
        }
        if (await isWaitTimeout(e)) {
          return 'pending';
        }
        return null;
      };
      // First non-null receipt across every RPC url (a lagging node answers
      // null before the others); throws only when every url failed.
      const lookupReceipt = async hash => {
        let lastError = null;
        let answered = false;
        for (const url of allRpcUrls) {
          try {
            const receipt = await createRpcProvider(url).getTransactionReceipt(
              hash,
            );
            answered = true;
            if (receipt) {
              return receipt;
            }
          } catch (e) {
            lastError = e;
          }
        }
        if (!answered && lastError) {
          throw lastError;
        }
        return null;
      };

      if (transaction?.wait) {
        const hash = transaction?.hash;
        console.log('wait for transaction', hash);
        while (remaining() > 0) {
          try {
            return normalizeResult(await transaction.wait(null, remaining()));
          } catch (e) {
            const settled = await settleWaitError(e);
            if (settled) {
              return settled;
            }
            // wait() is pinned to the provider that broadcast (ethers polls
            // this.provider); ask the other RPC urls before trying it again.
            console.warn(
              'transient error while waiting for transaction',
              hash,
              e?.shortMessage || e?.message,
            );
            if (isValidEVMTransactionHash(hash)) {
              try {
                const receipt = await lookupReceipt(hash);
                if (receipt) {
                  return normalizeResult(receipt);
                }
              } catch (lookupError) {
                console.warn(
                  'receipt lookup failed',
                  hash,
                  lookupError?.shortMessage || lookupError?.message,
                );
              }
            }
          }
          await pause();
        }
        return 'pending';
      }

      if (
        typeof transaction === 'string' &&
        isValidEVMTransactionHash(transaction)
      ) {
        // Bare hash: either already confirmed internally (e.g. AAVE staking)
        // or just broadcast and only known via "already known" (see
        // createSendTransaction) — so the receipt has to be polled for.
        console.log('wait for transaction by hash');
        while (remaining() > 0) {
          try {
            const receipt = await lookupReceipt(transaction);
            if (receipt) {
              return normalizeResult(receipt);
            }
          } catch (e) {
            console.warn(
              'receipt lookup failed',
              transaction,
              e?.shortMessage || e?.message,
            );
          }
          await pause();
        }
        return 'pending';
      }

      if (Array.isArray(transaction)) {
        console.log('wait multiples transaction');
        // Handle transactions that were already in the mempool
        const candidates = transaction.filter(isValidEVMTransactionHash);
        while (remaining() > 0) {
          try {
            // Try to find the transaction by the hash we extracted
            for (const txHash of candidates) {
              const tx = await retryFunc(evmProvider =>
                evmProvider.getTransaction(txHash),
              );
              if (tx) {
                return normalizeResult(await tx.wait(null, remaining()));
              }
            }
          } catch (e) {
            const settled = await settleWaitError(e);
            if (settled) {
              return settled;
            }
            console.warn(
              'transient error while waiting for mempool candidates',
              e?.shortMessage || e?.message,
            );
          }
          await pause();
        }
        return 'pending';
      }

      return 'pending';
    },
    // wallet_getCallsStatus (EIP-5792): the batch id is the hash of the
    // execute() transaction, so its receipt is the batch status. First
    // receipt across every RPC url (a lagging node answers null before the
    // others); throws only when every url failed.
    getBatchCallsStatus: async ({txHash}) => {
      let lastError = null;
      let answered = false;
      for (const url of allRpcUrls) {
        try {
          const receipt = await createRpcProvider(url).getTransactionReceipt(
            txHash,
          );
          answered = true;
          if (receipt) {
            return {receipt};
          }
        } catch (e) {
          lastError = e;
        }
      }
      if (!answered && lastError) {
        throw lastError;
      }
      return {receipt: null};
    },
    checkDelegation: ({address}) =>
      retryFunc(
        async evmProvider => {
          try {
            const code = await evmProvider.getCode(address);
            if (
              code &&
              code.toLowerCase().startsWith('0xef0100') &&
              code.length === 48
            ) {
              return {isDelegated: true, contractAddress: '0x' + code.slice(8)};
            }
            return {isDelegated: false, contractAddress: null};
          } catch (e) {
            console.error('Error checking delegation', e);
            throw e;
          }
        },
        // `error` tells "could not read" apart from "not delegated".
        {isDelegated: false, contractAddress: null, error: true},
      ),
    revokeDelegation: async ({privateKey}) => {
      const wallet = new ethers.Wallet(privateKey);
      const tx = await retryFunc(evmProvider =>
        buildRevokeTransaction(wallet.connect(evmProvider), evmProvider),
      );
      return createSendTransaction(wallet, tx);
    },
    // Network fee of buildRevokeTransaction (50000 gas limit).
    estimateRevokeDelegationFee: ({address}) =>
      retryFunc(async evmProvider => {
        const {fee, estimatedFee} = await calculateTotalFees({
          feesType: 'recommended',
          evmProvider,
          fromAddress: address,
          toAddress: address,
          estimateGas: 50000n,
          value: 0n,
          ignoreFetchingNonce: true,
        });
        return {fee, estimatedFee};
      }),
    createStaking: async ({
      from,
      amount,
      privateKey,
      contractAddress,
      decimals,
      stakingProviderName,
      estimateGas,
      gasFee,
      feesType,
      maxPriorityFeePerGas,
      isMax,
      nonce,
    }) => {
      const tx = await retryFunc(async evmProvider => {
        const walletSigner = new ethers.Wallet(privateKey).connect(evmProvider);
        const tokenContract = new ethers.Contract(
          contractAddress,
          erc20Abi,
          walletSigner,
        );
        const amountInWei = BigInt(
          convertToSmallAmount(amount.toString(), decimals),
        );
        const tokenBalance = await tokenContract.balanceOf(from);
        let finalGasPrice = gasFee;
        let finalMaxPriorityFeePerGas = maxPriorityFeePerGas;
        if (typeof finalGasPrice !== 'bigint') {
          const gasFeeData = await getEtherGasPrice(feesType, evmProvider);
          finalGasPrice = gasFeeData?.gasPrice;
          finalMaxPriorityFeePerGas = gasFeeData?.maxPriorityFeePerGas;
        }
        const builtTx = await EvmStakingProvider.createStaking({
          from,
          amountInWei,
          tokenBalance,
          contractAddress,
          walletSigner,
          stakingProviderName,
          estimateGas,
          nonce,
        });
        if (typeof estimateGas === 'bigint') {
          builtTx.gasLimit = estimateGas;
        }
        builtTx.maxFeePerGas = finalGasPrice;
        // Tip stays a tip on max-send (see `send`): tip = cap would pay the
        // whole maxFeePerGas instead of baseFee + tip.
        builtTx.maxPriorityFeePerGas = validatePriorityFee(
          finalMaxPriorityFeePerGas,
          finalGasPrice,
        );
        if (isEip1559NotSupported(chain_name)) {
          delete builtTx.maxFeePerGas;
          delete builtTx.maxPriorityFeePerGas;
          builtTx.gasPrice = finalGasPrice;
        }
        return builtTx;
      });
      return await createSendTransaction(new ethers.Wallet(privateKey), tx);
    },
    deactivateStaking: async ({
      from,
      privateKey,
      contractAddress,
      stakingProviderName,
      estimateGas,
      gasFee,
      feesType,
      maxPriorityFeePerGas,
      isMax,
      nonce,
      amount,
      tokenDecimals,
      isMaxCheckbox,
    }) => {
      const tx = await retryFunc(async evmProvider => {
        const walletSigner = new ethers.Wallet(privateKey).connect(evmProvider);

        let finalGasPrice = gasFee;
        let finalMaxPriorityFeePerGas = maxPriorityFeePerGas;
        if (typeof finalGasPrice !== 'bigint') {
          const gasFeeData = await getEtherGasPrice(feesType, evmProvider);
          finalGasPrice = gasFeeData?.gasPrice;
          finalMaxPriorityFeePerGas = gasFeeData?.maxPriorityFeePerGas;
        }

        const amountInWei = isMaxCheckbox
          ? ethers.MaxUint256
          : amount && tokenDecimals
          ? BigInt(convertToSmallAmount(amount.toString(), tokenDecimals))
          : undefined;

        const builtTx = await EvmStakingProvider.unStaking({
          from,
          contractAddress,
          stakingProviderName,
          walletSigner,
          evmProvider,
          estimateGas,
          amountInWei,
        });

        if (typeof estimateGas === 'bigint') {
          builtTx.gasLimit = estimateGas;
        }
        builtTx.maxFeePerGas = finalGasPrice;
        // Tip stays a tip on max-send (see `send`): tip = cap would pay the
        // whole maxFeePerGas instead of baseFee + tip.
        builtTx.maxPriorityFeePerGas = validatePriorityFee(
          finalMaxPriorityFeePerGas,
          finalGasPrice,
        );
        builtTx.nonce = nonce;
        if (isEip1559NotSupported(chain_name)) {
          delete builtTx.maxFeePerGas;
          delete builtTx.maxPriorityFeePerGas;
          builtTx.gasPrice = finalGasPrice;
        }

        return builtTx;
      });
      return await createSendTransaction(new ethers.Wallet(privateKey), tx);
    },
    getStakingValidators: async ({address, contractAddress}) =>
      retryFunc(
        async evmProvider => {
          const providerList = await EvmStakingProvider.getlistOfProviders({
            contractAddress,
            walletAddress: address,
            evmProvider,
          });
          const validators = providerList.map(provider => ({
            name: provider.name,
            image: provider.icon,
            apy_estimate: parseFloat(provider.apy) || 0,
            activated_stake: parseFloat(provider.stakedAmount) || 0,
            totalStaked: provider.totalStaked ?? null,
          }));
          return {validators, selectedVotes: null};
        },
        {validators: [], selectedVotes: null},
      ),
    getEstimateFeeForStaking: async ({
      fromAddress,
      amount,
      contractAddress,
      decimals,
      privateKey,
      feesType,
      additionalL1FeePercentage,
      isFetchNonce,
      existingNonce,
      stakingProviderName,
    }) =>
      retryFunc(async evmProvider => {
        try {
          const wallet = new ethers.Wallet(privateKey);
          const walletSigner = wallet.connect(evmProvider);
          const amountInWei = BigInt(
            convertToSmallAmount(amount.toString(), decimals),
          );
          const {estimateGas, toAddress, value} =
            await EvmStakingProvider.getEstimateFeeForStaking({
              from: fromAddress,
              amountInWei,
              contractAddress,
              stakingProviderName,
              walletSigner,
            });
          const finalEstimateGas = (estimateGas * 110n) / 100n;
          return await calculateTotalFees({
            evmProvider,
            feesType,
            value,
            estimateGas: finalEstimateGas,
            fromAddress,
            toAddress,
            additionalL1FeePercentage,
            isFetchNonce,
            existingNonce,
          });
        } catch (e) {
          console.error('Error in EVMChain getEstimateFeeForStaking', e);
          throw e;
        }
      }),
    getEstimateFeeForDeactivateStaking: async ({
      fromAddress,
      contractAddress,
      privateKey,
      feesType,
      stakingProviderName,
      additionalL1FeePercentage,
      isFetchNonce,
      existingNonce,
      amount,
      tokenDecimals,
      isMaxCheckbox,
    }) =>
      retryFunc(async evmProvider => {
        try {
          const wallet = new ethers.Wallet(privateKey);
          const walletSigner = wallet.connect(evmProvider);
          const amountInWei = isMaxCheckbox
            ? ethers.MaxUint256
            : amount && tokenDecimals
            ? BigInt(convertToSmallAmount(amount.toString(), tokenDecimals))
            : undefined;
          const {estimateGas, value, toAddress} =
            await EvmStakingProvider.getEstimateFeeForDeactivateStaking({
              from: fromAddress,
              contractAddress,
              stakingProviderName,
              walletSigner,
              evmProvider,
              amountInWei,
            });
          const finalEstimateGas = (estimateGas * 110n) / 100n;
          return await calculateTotalFees({
            evmProvider,
            feesType,
            value,
            estimateGas: finalEstimateGas,
            fromAddress,
            toAddress,
            additionalL1FeePercentage,
            isFetchNonce,
            existingNonce,
          });
        } catch (e) {
          console.error(
            'Error in EVMChain getEstimateFeeForDeactivateStaking',
            e,
          );
          throw e;
        }
      }),
    getEstimateFeeForStakingRewards: async ({
      fromAddress,
      contractAddress,
      feesType,
      stakingProviderName,
      additionalL1FeePercentage,
      isFetchNonce,
      existingNonce,
    }) =>
      retryFunc(async evmProvider => {
        try {
          const feeData =
            await EvmStakingProvider.getEstimateFeeForClaimRewards({
              from: fromAddress,
              contractAddress,
              stakingProviderName,
              evmProvider,
            });
          if (!feeData) {
            throw new Error(
              `[EVMChain] No claim rewards fee estimator for provider: ${stakingProviderName}`,
            );
          }
          let currentNonce;
          if (isFetchNonce || existingNonce == null) {
            currentNonce = await EVMChain(
              chain_name,
              undefined,
              customRpcUrl,
            ).getNonce({
              address: fromAddress,
            });
          } else if (existingNonce) {
            currentNonce = existingNonce;
          }
          const {estimateGas, toAddress, value} = feeData;
          const finalEstimateGas = (estimateGas * 110n) / 100n;
          return await calculateTotalFees({
            evmProvider,
            feesType,
            value,
            estimateGas: finalEstimateGas,
            fromAddress,
            toAddress,
            additionalL1FeePercentage,
            isFetchNonce,
            existingNonce: currentNonce,
          });
        } catch (e) {
          console.error('Error in EVMChain getEstimateFeeForStakingRewards', e);
          throw e;
        }
      }),
    stakingRewards: async ({
      from,
      contractAddress,
      stakingProviderName,
      privateKey,
      nonce,
      estimateGas,
      maxPriorityFeePerGas,
      gasFee,
      feesType,
    }) => {
      const tx = await retryFunc(async evmProvider => {
        // getEstimateFeeForStakingRewards already added the 10 % margin: the
        // fee shown is for this limit.
        const finalEstimateGas = BigInt(estimateGas);

        let finalGasPrice = gasFee;
        let finalMaxPriorityFeePerGas = maxPriorityFeePerGas;
        if (typeof finalGasPrice !== 'bigint') {
          const gasFeeData = await getEtherGasPrice(feesType, evmProvider);
          finalGasPrice = gasFeeData?.gasPrice;
          finalMaxPriorityFeePerGas = gasFeeData?.maxPriorityFeePerGas;
        }
        let options = {
          type: 2,
          gasLimit: finalEstimateGas,
          maxFeePerGas: finalGasPrice,
          maxPriorityFeePerGas: validatePriorityFee(
            finalMaxPriorityFeePerGas,
            finalGasPrice,
          ),
          nonce,
        };
        const unSignedTrx = await EvmStakingProvider.claimRewards({
          from,
          contractAddress,
          stakingProviderName,
          privateKey,
          evmProvider,
          options,
        });
        return unSignedTrx;
      });
      return await createSendTransaction(new ethers.Wallet(privateKey), tx);
    },
    getStaking: async ({address, contractAddress, tokenDecimals}) =>
      retryFunc(async evmProvider => {
        const providerList = await EvmStakingProvider.getlistOfProviders({
          contractAddress,
          walletAddress: address,
          tokenDecimals,
          evmProvider,
        });
        if (
          providerList.length &&
          providerList.every(provider => provider?.isUnread)
        ) {
          // The node, not one of the providers: ask the next one.
          throw new Error('No staking provider could be read');
        }
        return providerList
          .filter(
            provider =>
              provider?.isUnread ||
              (provider?.stakedAmountRaw &&
                provider?.stakedAmountRaw !== '0') ||
              hasWaitingAmount(provider),
          )
          .map(provider => ({
            isUnread: provider.isUnread,
            staking_address: provider.poolContractAddress,
            amount: provider?.stakedAmountRaw,
            waitingAmount: provider?.waitingAmount,
            validator_address: contractAddress,
            owner_address: address,
            validatorInfo: {
              name: provider.name,
              image: provider.icon,
            },
            apy: provider.apy,
            stakedAmount: provider.stakedAmount,
            totalStaked: provider.totalStaked ?? null,
            reward: provider.reward ?? null,
          }));
      }),
    getStakingInfo: async ({staking, symbol}) => {
      try {
        const tempStaking = Array.isArray(staking) ? staking : [];
        const totalStaked = tempStaking.reduce((acc, item) => {
          return acc.plus(new BigNumber(item?.amount || 0));
        }, new BigNumber(0));
        const info = [
          {
            label: 'Stake',
            value: `${totalStaked.toFixed(6)} ${symbol || ''}`.trim(),
          },
        ];
        return info;
      } catch (error) {
        console.log(error);
        return [];
      }
    },
    approve: async ({
      spenderAddress,
      contractAddress,
      amountInWei,
      allowance,
      nonce,
      estimateGas,
      gasFee,
      maxPriorityFeePerGas,
      feesType,
      needsReset,
      from,
      privateKey,
    }) => {
      try {
        // The nonce arrives from the UI as a string; the needsReset path derives
        // the second transaction's nonce arithmetically, where a string would
        // concatenate ('5' + 1 === '51') and undefined would yield NaN.
        const baseNonce =
          nonce != null && nonce !== '' ? Number(nonce) : undefined;
        const approveResult = await retryFunc(async evmProvider => {
          const walletSigner = new ethers.Wallet(privateKey, evmProvider);

          const tokenContract = new ethers.Contract(
            contractAddress,
            localErc20ABI,
            walletSigner,
          );

          let finalAllowance = allowance;

          // == null, not falsy: a genuine 0n allowance is a known value and
          // must not trigger a redundant on-chain read.
          if (finalAllowance == null) {
            finalAllowance = await tokenContract.allowance(
              from,
              spenderAddress,
            );
          }

          if (finalAllowance >= amountInWei) {
            console.log('Already approved');
            // Discriminated so the caller can tell "nothing to do" apart from a
            // populated transaction pair. Returning a bare `true` here used to
            // destructure into two undefined transactions, which were then sent
            // and surfaced to the user as a failed approval.
            return {alreadyApproved: true};
          }

          let finalEstimateGas =
            estimateGas != null ? BigInt(estimateGas) : undefined;
          if (typeof finalEstimateGas !== 'bigint') {
            finalEstimateGas = await tokenContract[
              'approve(address,uint256)'
            ].estimateGas(spenderAddress, amountInWei);
          }
          let finalGasPrice = gasFee != null ? BigInt(gasFee) : undefined;
          let finalMaxPriorityFeePerGas =
            maxPriorityFeePerGas != null
              ? BigInt(maxPriorityFeePerGas)
              : undefined;
          if (typeof finalGasPrice !== 'bigint') {
            const gasFeeData = await getEtherGasPrice(feesType, evmProvider);
            finalGasPrice = gasFeeData?.gasPrice;
            finalMaxPriorityFeePerGas = gasFeeData?.maxPriorityFeePerGas;
          }
          let options = {
            type: 2,
            gasLimit: finalEstimateGas,
            maxFeePerGas: finalGasPrice,
            maxPriorityFeePerGas: validatePriorityFee(
              finalMaxPriorityFeePerGas,
              finalGasPrice,
            ),
            nonce: baseNonce,
          };
          if (isEip1559NotSupported(chain_name)) {
            delete options.type;
            delete options.maxPriorityFeePerGas;
            delete options.maxFeePerGas;
            options.gasPrice = finalGasPrice;
          }

          const resetTrx = needsReset
            ? await tokenContract.approve.populateTransaction(
                spenderAddress,
                0n,
                options,
              )
            : undefined;
          const approveTx = await tokenContract.approve.populateTransaction(
            spenderAddress,
            amountInWei,
            // The reset consumes `baseNonce`, so the real approve takes N+1. With
            // no nonce supplied, leave it unset for the node to fill in.
            needsReset && baseNonce != null
              ? {...options, nonce: baseNonce + 1}
              : options,
          );
          return {
            firstTrx: resetTrx,
            secondTrx: approveTx,
          };
        });
        if (approveResult?.alreadyApproved) {
          return {
            confirmTransaction: null,
            alreadyApproved: true,
          };
        }
        if (!approveResult) {
          throw new Error('Failed to build approve transaction');
        }
        const {firstTrx, secondTrx} = approveResult;
        let trx1, trx2;
        if (needsReset) {
          console.log('Resetting allowance to 0...');
          const approveHash = await createSendTransaction(
            new ethers.Wallet(privateKey),
            firstTrx,
          );
          const approveTxHash = approveHash.hash || approveHash;

          console.log('Approve first submitted:', approveTxHash);
          trx1 = await EVMChain(
            chain_name,
            undefined,
            customRpcUrl,
          ).waitForConfirmation({
            transaction: approveHash,
            interval: 5000,
            retries: 15,
          });

          console.log('Approved first confirmed');
        }

        const approveHash = await createSendTransaction(
          new ethers.Wallet(privateKey),
          secondTrx,
        );

        const approveTxHash = approveHash.hash || approveHash;

        console.log('Approve second submitted:', approveTxHash);
        trx2 = await EVMChain(
          chain_name,
          undefined,
          customRpcUrl,
        ).waitForConfirmation({
          transaction: approveHash,
          interval: 5000,
          retries: 15,
        });

        console.log('Approved second confirmed');
        return {
          confirmTransaction: trx2,
          transaction1: trx1,
          transaction2: trx2,
        };
      } catch (error) {
        console.error('Error in approve transaction', error);
        // As it is: it says whether the approval may have been sent.
        throw error;
      }
    },
    getEstimateFeForAllowanceApprove: async ({
      existingNonce,
      from,
      contractAddress,
      spenderAddress,
      amountInWei,
      feesType,
      nonce,
      allowance,
      needsReset,
    }) =>
      retryFunc(async evmProvider => {
        const tokenContract = new ethers.Contract(
          contractAddress,
          erc20Abi,
          evmProvider,
        );
        let estimateGas = await estimateApprovalGas(
          () =>
            tokenContract.approve.estimateGas(spenderAddress, amountInWei, {
              from,
            }),
          {needsReset},
        );

        if (allowance > 0n && allowance < amountInWei) {
          estimateGas += 20000n;
        }

        const finalEstimateGas = (estimateGas * 110n) / 100n;
        const obj = await calculateTotalFees({
          feesType,
          evmProvider,
          fromAddress: from,
          toAddress: contractAddress,
          estimateGas: finalEstimateGas,
          isFetchNonce: nonce == null,
          existingNonce: existingNonce,
          data: tokenContract.interface.encodeFunctionData('approve', [
            spenderAddress,
            amountInWei,
          ]),
        });
        return {
          ...obj,
          allowance,
          // needsReset sends two transactions, so the quoted fee covers both.
          // obj.fee is a decimal string from parseBalance; double it with
          // BigNumber so this stays a string like every other fee we return.
          fee: needsReset
            ? new BigNumber(obj.fee).multipliedBy(2).toString()
            : obj.fee,
        };
      }),
    readAllowance: async ({
      from,
      spenderAddress,
      contractAddress,
      amountInWei,
    }) =>
      retryFunc(async evmProvider => {
        const tokenContract = new ethers.Contract(
          contractAddress,
          erc20Abi,
          evmProvider,
        );
        let allowance;
        allowance = await tokenContract.allowance(from, spenderAddress);
        const isApproved = allowance >= amountInWei;
        const needsReset =
          !isApproved &&
          allowance > 0n &&
          (await needsAllowanceReset({
            evmProvider,
            contractAddress,
            from,
            spenderAddress: spenderAddress,
            amountInWei,
          }));
        const required = isApproved ? 0n : amountInWei - allowance;
        return {
          allowance,
          isApproved,
          needsReset,
          required,
        };
      }),
    swap: async ({
      swapData,
      to,
      from,
      amount,
      privateKey,
      estimateGas,
      gasFee,
      feesType,
      maxPriorityFeePerGas,
      isMax,
      nonce,
      contractAddress,
      decimal,
      payout,
    }) => {
      // Outside the try: the error decoder below would rewrite the reason.
      if (swapData) {
        refuseUnsafeEvmSwap({swapData, from, amount, contractAddress, decimal});
      }
      try {
        const tx = await retryFunc(async evmProvider => {
          let finalEstimateGas = estimateGas;

          let finalTo = to;
          let txValue;
          let txData;

          if (swapData) {
            // Always re-estimate at broadcast time: the stored estimate is at
            // least a poll interval old, and an under-provisioned gas limit
            // ends as on-chain OUT_OF_GAS (seen at 98.5% of the limit on
            // multi-leg routes). The simulation doubles as the expired-quote
            // gate below.
            let freshEstimate;
            try {
              freshEstimate = await evmProvider.estimateGas({
                from: from,
                to: swapData.to,
                value: swapData.value,
                data: swapData.data,
              });
            } catch (estimateError) {
              // Simulation reverts ⇒ the on-chain tx would revert too and
              // burn the fee. Most common cause: the quote expired while the
              // approval was confirming. A node that did not run it says
              // nothing about the quote: the next one is asked.
              throw isFailedCall(estimateError)
                ? new Error(SWAP_QUOTE_EXPIRED_ERROR)
                : notSentError(SWAP_TEST_RUN_UNANSWERED_MESSAGE);
            }
            // The send-time estimate is authoritative — the stored one can be
            // up to a poll interval stale. It is held against the confirmed
            // one below.
            finalEstimateGas = (BigInt(freshEstimate) * 140n) / 100n;
            finalTo = swapData.to || to;
            txValue = swapData.value;
            txData = swapData.data;
          } else {
            txValue = convertToSmallAmount(amount, 18);
            if (typeof finalEstimateGas !== 'bigint') {
              finalEstimateGas = await evmProvider.estimateGas({
                from: from,
                to: finalTo,
                value: txValue,
              });
            }
          }

          let finalGasPrice = gasFee;
          let finalMaxPriorityFeePerGas = maxPriorityFeePerGas;
          if (typeof finalGasPrice !== 'bigint') {
            const gasFeeData = await getEtherGasPrice(feesType, evmProvider);
            finalGasPrice = gasFeeData?.gasPrice;
            finalMaxPriorityFeePerGas = gasFeeData?.maxPriorityFeePerGas;
          }

          const builtTx = {
            type: 2,
            from: from,
            to: finalTo,
            value: txValue,
            gasLimit: finalEstimateGas,
            maxFeePerGas: finalGasPrice,
            // Tip stays a tip even on max-send. Setting tip = cap would make
            // the whole maxFeePerGas the effective price (~2x a normal send);
            // the amount clamp already reserves gasLimit * maxFee, so the
            // unspent cap is refunded as a few wei of dust instead.
            maxPriorityFeePerGas: validatePriorityFee(
              finalMaxPriorityFeePerGas,
              finalGasPrice,
            ),
            nonce,
            ...(txData && {data: txData}),
          };
          if (isEip1559NotSupported(chain_name)) {
            delete builtTx.type;
            delete builtTx.maxPriorityFeePerGas;
            delete builtTx.maxFeePerGas;
            builtTx.gasPrice = finalGasPrice;
          }
          return builtTx;
        });
        if (swapData) {
          // Outside retryFunc: no other node is asked for a lower number.
          tx.gasLimit = limitSwapGas({
            wanted: tx.gasLimit,
            confirmed: estimateGas,
          });
          // Only at signing: before the approval a token swap cannot run, and
          // the fee estimate is polled. Run with the gas limit and fees of
          // the transaction about to be signed.
          const {result, paid} = await simulateSwap({
            from,
            swapData,
            tx,
            payoutAddress: payout?.address,
          });
          // Both go on: a failed run shows nothing of what the swap moves.
          if (!result) {
            logger.warn('swap.not_simulated', {chain: chain_name});
          } else if (result.status === 'reverted') {
            logger.warn('swap.not_simulated', {
              chain: chain_name,
              reason: 'reverted',
            });
          }
          refuseSwapOutflows({
            result,
            amount,
            contractAddress,
            decimal,
          });
          refuseUnpaidEvmSwap({result: paid, payout});
        }
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
        console.error('Error in swap transaction', e);
        // A refusal written for the user, or a swap that may have been sent,
        // keeps its meaning.
        if (e?.userTitle || isMaybeSent(e)) {
          throw e;
        }
        if (
          isSwapBlockingError(e?.message) ||
          e?.message?.startsWith(SWAP_REFUSED_PREFIX)
        ) {
          // ethers-decode-error would rewrite this message and sendFunds
          // matches on it verbatim to route the user back to Exchange; a
          // refusal is shown as it is.
          throw e;
        }
        const {reason} = await errorDecoder.decode(e);
        throw new Error(reason);
      }
    },
    readPermitAllowance: async ({
      from,
      spenderAddress,
      swapTo,
      contractAddress,
      amountInWei,
      privateKey,
    }) => {
      requirePermit2(spenderAddress);
      return retryFunc(async evmProvider => {
        let permit2Amount;
        let permit2Expiration;
        const walletSigner = new ethers.Wallet(privateKey, evmProvider);
        const permit2Contract = new ethers.Contract(
          spenderAddress,
          PERMIT2_ABI,
          walletSigner,
        );
        [permit2Amount, permit2Expiration] = await permit2Contract.allowance(
          from,
          contractAddress,
          swapTo,
        );
        // A Permit2 allowance carries a uint48 expiry alongside the amount, and
        // an expired one grants nothing. Checking the amount alone reports such
        // a permit as approved, so the approval is skipped and the swap reverts
        // on-chain. Note there is deliberately no needsReset here: Permit2's
        // approve() overwrites the allowance outright, so unlike ERC20 it never
        // needs a zero-first transaction.
        const nowInSeconds = BigInt(Math.floor(Date.now() / 1000));
        const isApproved =
          permit2Amount >= amountInWei &&
          BigInt(permit2Expiration) > nowInSeconds;
        const required =
          permit2Amount >= amountInWei ? 0n : amountInWei - permit2Amount;
        return {
          permit2Amount,
          permit2Expiration,
          isApproved,
          required,
        };
      });
    },
    getEstimateFeeForPermitApprove: async ({
      from,
      contractAddress,
      spenderAddress,
      swapTo,
      amountInWei,
      feesType,
      nonce,
      permit2Amount,
      existingNonce,
    }) => {
      requirePermit2(spenderAddress);
      return retryFunc(async evmProvider => {
        const permit2Contract = new ethers.Contract(
          spenderAddress,
          PERMIT2_ABI,
          evmProvider,
        );
        const approval = [
          contractAddress,
          swapTo,
          amountInWei,
          BigInt(Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60), // 30 days
        ];
        let estimateGas = await estimateApprovalGas(() =>
          permit2Contract.approve.estimateGas(...approval, {from}),
        );

        if (permit2Amount > 0n && permit2Amount < amountInWei) {
          estimateGas += 20000n;
        }

        const finalEstimateGas = (estimateGas * 110n) / 100n;
        const obj = await calculateTotalFees({
          feesType,
          evmProvider,
          fromAddress: from,
          toAddress: spenderAddress,
          estimateGas: finalEstimateGas,
          isFetchNonce: nonce == null,
          existingNonce: existingNonce,
          data: permit2Contract.interface.encodeFunctionData(
            'approve',
            approval,
          ),
        });
        return {
          ...obj,
          fee: obj.fee,
          permit2Amount,
        };
      });
    },
    approvePermit2: async ({
      swapTo,
      from,
      contractAddress,
      spenderAddress,
      amountInWei,
      nonce,
      estimateGas,
      gasFee,
      maxPriorityFeePerGas,
      feesType,
      isMax,
      privateKey,
    }) => {
      requirePermit2(spenderAddress);
      const tx = await retryFunc(async evmProvider => {
        let finalEstimateGas =
          estimateGas != null ? BigInt(estimateGas) : undefined;
        if (typeof finalEstimateGas !== 'bigint') {
          const permit2Contract = new ethers.Contract(
            spenderAddress,
            PERMIT2_ABI,
            evmProvider,
          );
          finalEstimateGas = await permit2Contract.approve.estimateGas(
            contractAddress,
            swapTo,
            amountInWei,
            BigInt(Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60), // 30 days
            {from},
          );
        }
        let finalGasPrice = gasFee != null ? BigInt(gasFee) : undefined;
        let finalMaxPriorityFeePerGas =
          maxPriorityFeePerGas != null
            ? BigInt(maxPriorityFeePerGas)
            : undefined;
        if (typeof finalGasPrice !== 'bigint') {
          const gasFeeData = await getEtherGasPrice(feesType, evmProvider);
          finalGasPrice = gasFeeData?.gasPrice;
          finalMaxPriorityFeePerGas = gasFeeData?.maxPriorityFeePerGas;
        }
        const walletSigner = new ethers.Wallet(privateKey).connect(evmProvider);
        const permit2Contract = new ethers.Contract(
          spenderAddress,
          PERMIT2_ABI,
          walletSigner,
        );
        const builtTx = await permit2Contract.approve.populateTransaction(
          contractAddress,
          swapTo,
          amountInWei,
          BigInt(Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60), // 30 days
          {
            type: 2,
            gasLimit: finalEstimateGas,
            maxFeePerGas: finalGasPrice,
            // Tip stays a tip even on max-send. Setting tip = cap would make
            // the whole maxFeePerGas the effective price (~2x a normal send);
            // the amount clamp already reserves gasLimit * maxFee, so the
            // unspent cap is refunded as a few wei of dust instead.
            maxPriorityFeePerGas: validatePriorityFee(
              finalMaxPriorityFeePerGas,
              finalGasPrice,
            ),
            nonce,
          },
        );
        if (isEip1559NotSupported(chain_name)) {
          delete builtTx.type;
          delete builtTx.maxPriorityFeePerGas;
          delete builtTx.maxFeePerGas;
          builtTx.gasPrice = finalGasPrice;
        }
        return builtTx;
      });
      const permit2Hash = await createSendTransaction(
        new ethers.Wallet(privateKey),
        tx,
      );
      await EVMChain(chain_name, undefined, customRpcUrl).waitForConfirmation({
        transaction: permit2Hash,
        interval: 5000,
        retries: 15,
      });
      return {
        permit2Hash,
      };
    },
  };
};
