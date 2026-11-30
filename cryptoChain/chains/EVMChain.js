import {ethers, FetchRequest, JsonRpcProvider, Transaction} from 'ethers';
import {signTypedData as metamaskSignTypedData} from '@metamask/eth-sig-util';
import {showToast} from 'utils/toast';
import {
  BATCH_TRANSACTION_CONTRACT_ADDRESS,
  CHAIN_CONFIG,
  CHAIN_ID,
  GAS_ORACLE_CONTRACT_ADDRESS,
  IS_SANDBOX,
  SPONSOR_TREASURY_ADDRESS,
} from 'dok-wallet-blockchain-networks/config/config';
import erc20Abi from 'dok-wallet-blockchain-networks/abis/erc20.json';
import bep20Abi from 'dok-wallet-blockchain-networks/abis/bep20.json';
import erc721Abi from 'dok-wallet-blockchain-networks/abis/erc721.json';
import gasOracleAbi from 'dok-wallet-blockchain-networks/abis/opbnb_gas_oracle.json';
import BigNumber from 'bignumber.js';
import erc1155Abi from 'dok-wallet-blockchain-networks/abis/erc1155.json';
import {EvmServices} from 'dok-wallet-blockchain-networks/service/evmServices';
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
  SPONSOR_QUOTE_EXPIRED_CODE,
  SPONSOR_SUBMIT_UNKNOWN_CODE,
  SWAP_QUOTE_EXPIRED_ERROR,
  validateNumber,
} from 'dok-wallet-blockchain-networks/helper';
import axios from 'axios';
import {ErrorDecoder} from 'ethers-decode-error';
import {
  BATCH_MAX_CALLS,
  toEthersTransactionRequest,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {
  decodeBatchExecuteCalls,
  describeBatchExecuteError,
} from 'dok-wallet-blockchain-networks/helper/evmCalldata';
import contractABI from 'dok-wallet-blockchain-networks/abis/contractABI.json';
import {EvmStakingProvider} from 'dok-wallet-blockchain-networks/service/stakingProvider';
import {
  fetchSponsoredGasQuote,
  signSponsoredBatch,
} from 'dok-wallet-blockchain-networks/service/dokApi';

// Created on first decode so merely loading this module doesn't load ethers.
let errorDecoderInstance;
const errorDecoder = {
  decode: e => (errorDecoderInstance ??= ErrorDecoder.create()).decode(e),
};

const BATCH_EXECUTE_SELECTOR = '0x3f707e6b'; // execute(Call[])
// execute(Call[],SponsorFee,bytes) on BatchCallAndSponsor and on the OP-Stack build,
// whose SponsorFee carries the extra l1TxSize field.
const SPONSORED_BATCH_EXECUTE_SELECTORS = ['0x2ae64a2f', '0xd471bf2c'];
// EIP-7702: an account delegated to X has the code 0xef0100 || X.
const EIP7702_DELEGATION_PREFIX = '0xef0100';
// Created on first batch estimate, like errorDecoderInstance.
let batchExecuteInterface;

const LEGACY_SPONSORED_BATCH_EXECUTE_SELECTORS = [
  '0xc8105142',
  '0x01bf0e52',
  '0x8f0d0deb',
  '0x6171d1c9',
];
const isSponsoredBatchInput = input =>
  typeof input === 'string' &&
  [
    ...SPONSORED_BATCH_EXECUTE_SELECTORS,
    ...LEGACY_SPONSORED_BATCH_EXECUTE_SELECTORS,
  ].some(sel => input.startsWith(sel));

// `nonce` is the contract's first and only storage variable.
const BATCH_NONCE_SLOT = `0x${'0'.repeat(64)}`;
// The fee probe is signed for this nonce, which the chain never reaches, so it can't be replayed.
const PROBE_BATCH_NONCE = 2n ** 255n;

// Signature-shaped bytes used only to size the tx for GasPriceOracle getL1Fee. Signed
// from a throwaway key so `s` is always canonical, which raw random bytes are not.
const l1FeePlaceholderSignature = () =>
  new ethers.SigningKey(ethers.randomBytes(32)).sign(ethers.randomBytes(32));
const PLACEHOLDER_FEE_AMOUNT = '1000';
const PLACEHOLDER_TOKEN_PER_ETH = '1';
const PLACEHOLDER_MAX_TIP = '1';
const PLACEHOLDER_PRE_GAS = '150000';
const PLACEHOLDER_L1_TX_SIZE = '2000';
const PLACEHOLDER_FEE_BPS = 300;
// Bounds the app enforces on worker-supplied fee terms before signing them.
const SPONSORED_MAX_FEE_BPS = 1000;
const SPONSORED_MAX_DEADLINE_SECONDS = 600;
const SPONSORED_RATE_TOLERANCE = 0.05;

const SPONSOR_CALL_TYPE = [
  {name: 'to', type: 'address'},
  {name: 'value', type: 'uint256'},
  {name: 'data', type: 'bytes'},
];

const SPONSOR_FEE_HEAD = [
  {name: 'token', type: 'address'},
  {name: 'recipient', type: 'address'},
  {name: 'tokenPerEth', type: 'uint256'},
  {name: 'maxFee', type: 'uint256'},
  {name: 'maxTip', type: 'uint256'},
  {name: 'preGas', type: 'uint256'},
];
const SPONSOR_FEE_L1 = {name: 'l1TxSize', type: 'uint256'};
const SPONSOR_FEE_TAIL = [
  {name: 'feeBps', type: 'uint16'},
  {name: 'deadline', type: 'uint256'},
];

const sponsorFeeFields = opStack =>
  opStack
    ? [...SPONSOR_FEE_HEAD, SPONSOR_FEE_L1, ...SPONSOR_FEE_TAIL]
    : [...SPONSOR_FEE_HEAD, ...SPONSOR_FEE_TAIL];

const sponsoredExecuteTypes = opStack => ({
  Call: SPONSOR_CALL_TYPE,
  SponsorFee: sponsorFeeFields(opStack),
  Execute: [
    {name: 'nonce', type: 'uint256'},
    {name: 'calls', type: 'Call[]'},
    {name: 'fee', type: 'SponsorFee'},
  ],
});

const sponsoredExecuteInterface = opStack =>
  new ethers.Interface([
    `function execute((address to,uint256 value,bytes data)[] calls, (${sponsorFeeFields(
      opStack,
    )
      .map(f => `${f.type} ${f.name}`)
      .join(',')}) fee, bytes signature) payable`,
  ]);

// The contract puts address(this).codehash in the EIP-712 salt; under EIP-7702 that is
// the hash of the delegation designator.
const delegationSalt = batchContract =>
  ethers.keccak256(
    ethers.concat(['0xef0100', ethers.getAddress(batchContract)]),
  );

const delegatedToBatchContract = async (chain_name, customRpcUrl, address) => {
  const {isDelegated, contractAddress} = await EVMChain(
    chain_name,
    undefined,
    customRpcUrl,
  ).checkDelegation({address});
  const expected = BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name];
  return (
    isDelegated &&
    !!expected &&
    contractAddress?.toLowerCase() === expected.toLowerCase()
  );
};

const serializeCalls = calls =>
  calls.map(([to, value, data]) => ({
    to,
    value: (value ?? 0).toString(),
    data: data || '0x',
  }));

const sameAddress = (a, b) =>
  typeof a === 'string' && a.toLowerCase() === String(b).toLowerCase();

// A deadline still ahead and no further out than the app allows.
const isLiveSponsorDeadline = deadline => {
  const now = Math.floor(Date.now() / 1000);
  return (
    Number(deadline) > now &&
    Number(deadline) <= now + SPONSORED_MAX_DEADLINE_SECONDS
  );
};

// Rejects a quote that would redirect, switch or inflate the fee before it is signed.
const isTrustedSponsorQuote = (
  quote,
  {feeTokenAddress, feeTokenDecimals, batchContract, tokenPerNative},
) => {
  const fee = quote?.fee;
  if (
    !quote?.quoteToken ||
    !fee?.maxFee ||
    // The shown fee is scaled by these decimals, so they must be the app's own.
    quote?.feeToken?.decimals !== Number(feeTokenDecimals) ||
    !sameAddress(fee.recipient, SPONSOR_TREASURY_ADDRESS) ||
    !sameAddress(fee.token, feeTokenAddress) ||
    !sameAddress(quote.batchContract, batchContract) ||
    Number(fee.feeBps) > SPONSORED_MAX_FEE_BPS ||
    !isLiveSponsorDeadline(fee.deadline)
  ) {
    return false;
  }
  if (!tokenPerNative) {
    return true;
  }
  const quoted =
    Number(fee.tokenPerEth) / 10 ** Number(quote.feeToken.decimals);
  return Math.abs(quoted / tokenPerNative - 1) <= SPONSORED_RATE_TOLERANCE;
};

// A dApp signature on the signer's own account as domain could be relayed to its EIP-7702 delegate.
// Unparseable counts as own: eth-sig-util still encodes forms getAddress rejects.
const isOwnAccountDomain = (domain, address) => {
  if (domain?.verifyingContract == null) {
    return false;
  }
  try {
    return ethers.getAddress(String(domain?.verifyingContract)) === address;
  } catch (e) {
    return true;
  }
};

const serializeAuthorization = authorization =>
  authorization && {
    address: authorization.address,
    chainId: authorization.chainId?.toString(),
    nonce: authorization.nonce?.toString(),
    signature: authorization.signature?.serialized,
  };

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

function isApproveRevertError(err) {
  if (err?.code === 'CALL_EXCEPTION') return true;
  // L2 RPCs that omit `data` land here as UNKNOWN_ERROR
  const msg =
    err?.info?.error?.message ??
    err?.error?.message ??
    err?.shortMessage ??
    err?.message ??
    '';
  return /execution reverted|always failing transaction/i.test(msg);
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
    if (!isApproveRevertError(err)) throw err;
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

function getEVMTransactionType(item, isBatch, chainName, isTokenTransfer) {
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
    !isTokenTransfer &&
    ((selector && NFT_TRANSFER_SELECTORS.has(selector)) ||
      functionName.includes('safetransferfrom') ||
      functionName.includes('safebatchtransferfrom'))
  ) {
    return 'nftTransfer';
  }

  // Non-trivial input data that isn't a plain ERC20 call → smart contract interaction
  if (!isTokenTransfer && selector && !ERC20_SELECTORS.has(selector)) {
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

// Built on first parse so merely loading this module doesn't load ethers.
let batchIface;
const batchContractInterface = {
  parseTransaction: tx =>
    (batchIface ??= new ethers.Interface(contractABI)).parseTransaction(tx),
};

function decodeBatchTotalAmount(input) {
  return decodeBatchExecuteCalls(input)
    .reduce((sum, call) => sum + BigInt(call.value), 0n)
    .toString();
}

// Anyone can send calldata shaped like this to an EOA, so only one our relayer sent counts.
function isSponsoredBatchTransaction(input, from) {
  if (
    !sameAddress(from, SPONSOR_TREASURY_ADDRESS) ||
    !isSponsoredBatchInput(input)
  ) {
    return false;
  }
  try {
    return !!batchContractInterface.parseTransaction({data: input});
  } catch (e) {
    return false;
  }
}

const BATCH_RESULT_TOPIC =
  '0x51eefe1c9d98da1f440d89101c89470839619bcaa99aa2c3642f54e545f56faa'; // BatchExecuted(uint256,bool,bytes)
const isFailedSponsoredBatch = (receipt, account) =>
  !!receipt?.logs?.some(
    log =>
      sameAddress(log.address, account) &&
      log.topics?.[0] === BATCH_RESULT_TOPIC &&
      BigInt(log.data.slice(0, 66)) === 0n,
  );
// A mined receipt never changes, so each sponsored batch is fetched once.
const failedSponsoredBatches = new Map();

const TRANSFER_SELECTOR = '0xa9059cbb'; // transfer(address,uint256)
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
function decodeBatchTokenTransfer(input, contractAddress, counterparty) {
  try {
    if (!contractAddress || !counterparty) {
      return null;
    }
    const calls = decodeBatchExecuteCalls(input);
    const target = contractAddress.toLowerCase();
    const match = counterparty.toLowerCase();
    let total = 0n;
    let found = false;
    for (const call of calls) {
      const to = call.to.toLowerCase();
      const {data} = call;
      if (
        to === target &&
        typeof data === 'string' &&
        data.slice(0, 10).toLowerCase() === TRANSFER_SELECTOR
      ) {
        const inner = erc20TransferInterface.parseTransaction({data});
        if (inner.args[0].toLowerCase() === match) {
          total += BigInt(inner.args[1]);
          found = true;
        }
      }
    }
    return found ? {amount: total.toString(), to: counterparty} : null;
  } catch (e) {
    return null;
  }
}

const FEES_BY_RPC_CHAINS = Object.keys(CHAIN_CONFIG).filter(
  name => CHAIN_CONFIG[name].fees_by_rpc,
);
const TIMEOUT = 45000;
// Confirmation budget when a caller passes no retries/interval.
const DEFAULT_WAIT_MS = 60000;
// Poll step when a caller passes a non-positive interval.
const DEFAULT_WAIT_INTERVAL_MS = 5000;

export const EVMChain = (chain_name, _phrase, customRpcUrl) => {
  const premiumRpcUrl = customRpcUrl ? '' : getPremiumRPCUrl(chain_name);
  const freeRpcUrls = customRpcUrl ? [] : getFreeRPCUrl(chain_name);
  let allRpcUrls = customRpcUrl
    ? [customRpcUrl]
    : [premiumRpcUrl, ...freeRpcUrls].filter(Boolean);
  let lastRpcErrorToastAt = 0;
  const RPC_TOAST_COOLDOWN_MS = 15000;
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

  // The sponsor sends the transaction, so the signer's
  // nonce is never incremented by it. chainId is explicit because this wallet
  // has no provider for ethers to resolve it from.
  async function createSponsorAuthorization(wallet, currentNonce) {
    if (currentNonce == null || isNaN(Number(currentNonce))) {
      throw new Error('Cannot authorize sponsored batch without a nonce');
    }
    return await createAuthorization(
      wallet,
      Number(currentNonce),
      BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name],
    );
  }

  const isOpStackSponsor = () => !!GAS_ORACLE_CONTRACT_ADDRESS[chain_name];

  // Under EIP-7702 the delegate runs in the EOA, so the domain's verifyingContract is the user's account.
  const signBatchForSponsor = async (wallet, calls, params) => {
    const {batchNonce, fee} = params ?? {};
    if (batchNonce == null || isNaN(Number(batchNonce))) {
      throw new Error('Cannot sign sponsored batch without a batch nonce');
    }
    // Checked again here: the quote can expire while the user reviews it.
    if (!isLiveSponsorDeadline(fee?.deadline)) {
      const expired = new Error('Sponsored gas quote expired');
      expired.code = SPONSOR_QUOTE_EXPIRED_CODE;
      throw expired;
    }
    const domain = {
      name: 'BatchCallAndSponsor',
      version: '4',
      chainId,
      verifyingContract: ethers.getAddress(wallet.address),
      salt: delegationSalt(BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name]),
    };
    const message = {
      nonce: BigInt(batchNonce),
      calls: calls.map(([to, value, data]) => ({
        to: ethers.getAddress(to),
        value: BigInt(value || 0),
        data: data || '0x',
      })),
      fee,
    };
    return await wallet.signTypedData(
      domain,
      sponsoredExecuteTypes(isOpStackSponsor()),
      message,
    );
  };

  // Stand-in terms for the gas estimate only. The worker prices the real ones; the
  // placeholder cap saturates so an account that cannot pay fails here, not on chain.
  const provisionalSponsorTerms = feeTokenAddress => {
    const opStack = isOpStackSponsor();
    return {
      sponsor: SPONSOR_TREASURY_ADDRESS,
      opStack,
      fee: {
        token: feeTokenAddress,
        recipient: SPONSOR_TREASURY_ADDRESS,
        tokenPerEth: PLACEHOLDER_TOKEN_PER_ETH,
        maxFee: PLACEHOLDER_FEE_AMOUNT,
        maxTip: PLACEHOLDER_MAX_TIP,
        preGas: PLACEHOLDER_PRE_GAS,
        ...(opStack ? {l1TxSize: PLACEHOLDER_L1_TX_SIZE} : {}),
        feeBps: PLACEHOLDER_FEE_BPS,
        deadline: Math.floor(Date.now() / 1000) + 300,
      },
    };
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
    batchExecuteInterface ??= new ethers.Interface(contractABI);
    const request = {
      from,
      to: from,
      data: batchExecuteInterface.encodeFunctionData(
        'execute((address,uint256,bytes)[])',
        [calls],
      ),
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

  async function revokeAuthorization(walletSigner, evmProvider) {
    try {
      const currentNonce = await evmProvider.getTransactionCount(
        walletSigner.address,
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
      const txResponse = await walletSigner.sendTransaction(revokeTx);
      console.log('Authorization revoked, tx hash:', txResponse.hash);
      return txResponse;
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

    // ethers derives feeData.maxFeePerGas as `2 * baseFee + priorityFee`, so
    // the latest base fee is recoverable exactly without another RPC call.
    // Null on legacy chains and on chains whose base fee is 0 (opBNB).
    let baseFeePerGas = 0n;
    if (
      feeData?.maxFeePerGas != null &&
      feeData?.maxPriorityFeePerGas != null
    ) {
      baseFeePerGas =
        (BigInt(feeData.maxFeePerGas) - BigInt(feeData.maxPriorityFeePerGas)) /
        2n;
    }

    return {
      gasPrice: finalGasPrice,
      feesOptions,
      maxPriorityFeePerGas,
      baseFeePerGas,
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
      return {gasPrice: maxBn(BigInt(market.gasPrice), originalPrice)};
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
    return {
      maxFeePerGas,
      maxPriorityFeePerGas: validatePriorityFee(
        maxPriorityFeePerGas,
        maxFeePerGas,
      ),
    };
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

  const safeGetTransactionData = async txHash => {
    const isLastIndex = allRpcUrls.length - 1;
    for (let i = 0; i < allRpcUrls.length; i++) {
      try {
        const retryEvmProvider = createRpcProvider(allRpcUrls[i]);
        const resp = await retryEvmProvider.getTransaction(txHash);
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

  const isFailedSponsoredBatchTx = async (txHash, account) => {
    if (!failedSponsoredBatches.has(txHash)) {
      const receipt = await safeGetTransactionStatus(txHash);
      if (!receipt) {
        return false;
      }
      failedSponsoredBatches.set(
        txHash,
        isFailedSponsoredBatch(receipt, account),
      );
    }
    return failedSponsoredBatches.get(txHash);
  };

  const fetchPendingTransactions = async ({
    pendingTransactions,
    key,
    dispatch,
    setPendingTransactions,
  }) => {
    const tempPendingTransactions = Array.isArray(pendingTransactions)
      ? pendingTransactions
      : [];
    if (tempPendingTransactions.length) {
      const statuses = await Promise.all(
        tempPendingTransactions.map(item =>
          safeGetTransactionStatus(item?.hash),
        ),
      );
      const transactionDataArray = [];
      const fetchTransactionsData = [];
      for (let i = 0; i < statuses.length; i++) {
        const status = statuses[i];
        const tempTransaction = tempPendingTransactions[i];
        if (!status) {
          transactionDataArray.push(tempTransaction);
          fetchTransactionsData.push(
            safeGetTransactionData(tempTransaction?.hash),
          );
        }
      }
      dispatch(setPendingTransactions({key, value: transactionDataArray}));

      if (fetchTransactionsData.length) {
        let transactionResp = await Promise.all(fetchTransactionsData);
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
        const finalPendingTransactionData = [];
        for (let i = 0; i < transactionResp.length; i++) {
          const item = transactionResp[i];
          const transactionData = transactionDataArray[i];
          if (item) {
            const txHash = item.hash;
            const decodeTx = parseTransaction(item.data);
            const amount = decodeTx?.value || item?.value?.toString();
            const toAddress = decodeTx?.toAddress || item?.to;

            const tempItem = {
              amount: amount,
              link: txHash,
              url: getExplorerTxUrl(chain_name, txHash),
              status: i === 0 ? 'PENDING' : 'QUEUE',
              date: transactionData.date, //new Date(transaction.raw_data.timestamp),
              from: item?.from,
              to: toAddress,
              extraPendingTransactionData: {
                txHash: txHash,
                nonce: item?.nonce,
                data: item?.data,
                value: item?.value?.toString(),
                from: item?.from,
                to: item?.to,
              },
            };
            finalPendingTransactionData.push(tempItem);
          }
        }
        return {
          pendingTransactionsData: finalPendingTransactionData,
          pendingTransactionsHash: transactionDataArray,
        };
      }
      dispatch(setPendingTransactions({key, value: []}));
      return {pendingTransactionsData: [], pendingTransactionsHash: []};
    } else {
      return {pendingTransactionsData: [], pendingTransactionsHash: []};
    }
  };

  const getPendingTransactions = async ({pendingTransactions, key}) => {
    const {store} = require('redux/store');
    const {
      setPendingTransactions,
    } = require('dok-wallet-blockchain-networks/redux/wallets/walletsSlice');
    const dispatch = store.dispatch;
    const {pendingTransactionsHash, pendingTransactionsData} =
      await fetchPendingTransactions({
        pendingTransactions,
        key,
        setPendingTransactions,
        dispatch,
      });

    let tempPendingTransactions = Array.isArray(pendingTransactionsData)
      ? pendingTransactionsData
      : [];
    let tempPendingTransactionsHash = Array.isArray(pendingTransactionsHash)
      ? pendingTransactionsHash
      : [];
    return {
      pendingTransactionsData: tempPendingTransactions,
      pendingTransactionsHash: tempPendingTransactionsHash,
      dispatch,
      setPendingTransactions,
    };
  };
  const retryWithUrls = async (cb, defaultResponse) => {
    for (let i = 0; i < allRpcUrls.length; i++) {
      try {
        return await cb(allRpcUrls[i]);
      } catch (e) {
        console.error('Error for EVM rpc', allRpcUrls[i], 'Errors:', e);
        if (isSwapBlockingError(e?.message)) {
          // A swap simulation revert is deterministic — retrying it on the
          // next RPC only repeats the estimateGas call, and a later RPC's
          // transport error would replace this message, breaking the
          // toast/return-to-Exchange handling keyed on it in sendFunds.
          throw e;
        }
        if (i === allRpcUrls.length - 1) {
          const now = Date.now();
          if (
            customRpcUrl &&
            now - lastRpcErrorToastAt > RPC_TOAST_COOLDOWN_MS
          ) {
            lastRpcErrorToastAt = now;
            showToast({
              type: 'rpcError',
              props: {
                chain_name,
                hasCustomRpc: !!customRpcUrl,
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

  const createSendTransaction = async (wallet, tx) => {
    // Populate and sign ONCE so every RPC receives byte-identical raw bytes.
    // Signing per-RPC lets each endpoint resolve its own pending nonce when
    // the caller left it unset — a lagging node then signs a divergent
    // sibling tx, and the hash returned here may belong to the sibling that
    // never mines instead of the one that does.
    const populated = await retryFunc(async evmProvider =>
      wallet.connect(evmProvider).populateTransaction(tx),
    );
    const signedRaw = await wallet.signTransaction(populated);
    const canonicalHash = Transaction.from(signedRaw).hash;

    const broadcastToAll = async rpcUrls => {
      const allResp = await Promise.allSettled(
        rpcUrls.map(async rpcUrl => {
          try {
            const resp = await createRpcProvider(
              rpcUrl,
              true,
            ).broadcastTransaction(signedRaw);
            return {resp, error: null};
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
      for (const item of allResp) {
        const value = item?.value;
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
        } else if (message.includes('missing response for request')) {
          // Transport timeout after the request went out — the tx may or
          // may not have reached the node; require visibility below.
          maybeSubmitted = true;
        } else if (message.includes('nonce too low')) {
          nonceTooLow = true;
        }
        if (value?.error && !firstError) {
          firstError = value.error;
        }
      }
      return {response, submitted, maybeSubmitted, nonceTooLow, firstError};
    };

    let submitted = false;
    let maybeSubmitted = false;
    let nonceTooLow = false;
    let firstError = null;

    // Phase 1: Try premium RPCs first (skipped when customRpcUrl is set)
    if (!customRpcUrl && premiumRpcUrl) {
      const premium = await broadcastToAll([premiumRpcUrl]);
      if (premium.response) {
        return premium.response;
      }
      ({submitted, maybeSubmitted, nonceTooLow, firstError} = premium);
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
      throw firstError;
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
    from,
    to,
    amount,
    estimateGas,
    gasFee,
    maxPriorityFeePerGas,
    evmProvider,
    erc20TokenContract,
    nftContract,
    tokenId,
    tokenAmount,
    contract_type,
    additionalL1FeePercentage = 0,
    nonce,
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
    } else if (nftContract) {
      const options = {
        gasLimit: estimateGas, // 100000
        maxFeePerGas: gasFee,
        maxPriorityFeePerGas,
      };
      transaction =
        contract_type === 'ERC1155'
          ? await nftContract[
              'safeTransferFrom(address,address,uint256,uint256,bytes)'
            ].populateTransaction(
              from,
              to,
              Number(tokenId),
              Number(tokenAmount),
              '0x',
              options,
            )
          : await nftContract[
              'safeTransferFrom(address,address,uint256)'
            ].populateTransaction(from, to, Number(tokenId), options);
    }
    tx.type = 2;
    tx.to = transaction?.to || to;
    tx.gasLimit = estimateGas;
    tx.maxFeePerGas = gasFee;
    tx.maxPriorityFeePerGas = maxPriorityFeePerGas;
    tx.nonce = nonce;
    if (!erc20TokenContract && !nftContract) {
      tx.value = amount;
    }
    if (transaction?.data) {
      tx.data = transaction?.data;
    }
    // The sequencer charges the L1 data fee on the *signed* tx bytes, so
    // estimate on a serialization that carries a signature-sized placeholder.
    // Non-repeating bytes: Fjord's FastLZ size estimate would compress a run
    // of 0x00/0xff far below what a real 65-byte signature costs.
    tx.signature = l1FeePlaceholderSignature();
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
    value,
    erc20TokenContract,
    nftContract,
    tokenId,
    tokenAmount,
    contract_type,
    twiceFee,
    additionalL1FeePercentage,
    ignoreLayer2,
    isFetchNonce,
    existingNonce,
    ignoreFetchingNonce,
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
    if (isLayer2Chain(chain_name) && !ignoreLayer2) {
      level1Fees = await getL1Fee({
        from: fromAddress,
        to: toAddress,
        estimateGas,
        maxPriorityFeePerGas,
        gasFee: finalGasPrice,
        amount: value,
        evmProvider,
        erc20TokenContract,
        nftContract,
        tokenId,
        tokenAmount,
        contract_type,
        additionalL1FeePercentage,
        nonce: currentNonce,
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

  return {
    isValidAddress: ({address}) => {
      return ethers.isAddress(address);
    },
    isValidName: async ({name}) => {
      return validNameChain[chain_name]({name});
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
    getBalance: async ({address}) =>
      retryFunc(async evmProvider => {
        try {
          const balanceWei = await evmProvider.getBalance(address);
          return balanceWei.toString();
        } catch (e) {
          console.error('error in get balance from ether', e);
          throw e;
        }
      }, 0),
    // Signs nothing with the user's key: see estimateBatchGas.
    getEstimateFeeForBatchTransaction: async ({
      calls,
      privateKey,
      feesType,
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
            ignoreLayer2: true,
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

    getEstimateFeeForNFT: async ({
      fromAddress,
      toAddress,
      contractAddress,
      privateKey,
      tokenId,
      contract_type,
      tokenAmount,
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
            contract_type === 'ERC1155' ? erc1155Abi : erc721Abi,
            walletSigner,
          );
          let estimateGas;
          try {
            estimateGas =
              contract_type === 'ERC1155'
                ? await contract[
                    'safeTransferFrom(address,address,uint256,uint256,bytes)'
                  ].estimateGas(
                    fromAddress,
                    toAddress,
                    BigInt(tokenId),
                    BigInt(tokenAmount),
                    '0x',
                  )
                : await contract[
                    'safeTransferFrom(address,address,uint256)'
                  ].estimateGas(fromAddress, toAddress, BigInt(tokenId));
          } catch (_safeErr) {
            if (contract_type === 'ERC1155') {
              estimateGas = 200000n;
            } else {
              // safeTransferFrom fails when recipient is a smart account
              // (e.g. EIP-7702) that doesn't implement IERC721Receiver.
              // Fall back to transferFrom which skips the receiver check.
              try {
                estimateGas = await contract[
                  'transferFrom(address,address,uint256)'
                ].estimateGas(fromAddress, toAddress, BigInt(tokenId));
              } catch (_) {
                estimateGas = 150000n;
              }
            }
          }

          return await calculateTotalFees({
            estimateGas,
            evmProvider,
            fromAddress,
            toAddress,
            feesType,
            nftContract: contract,
            tokenId,
            tokenAmount,
            contract_type,
            additionalL1FeePercentage,
            isFetchNonce,
            existingNonce,
          });
        } catch (e) {
          console.error('error in get nft fees for ether chain', e);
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
    }) =>
      retryFunc(async evmProvider => {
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
            // off a fallback gas limit that hides it.
            console.error('Swap fee simulation reverted', estimateError);
            throw new Error(SWAP_QUOTE_EXPIRED_ERROR);
          }

          return await calculateTotalFees({
            estimateGas,
            evmProvider,
            fromAddress,
            toAddress: finalToAddress,
            value,
            feesType,
            additionalL1FeePercentage,
            isFetchNonce,
            existingNonce,
          });
        } catch (e) {
          console.error('Error in getEstimateSwapFee', e);
          throw e;
        }
      }),
    createCall: async ({toAddress, amount, decimals}) => {
      try {
        return [toAddress, convertToSmallAmount(amount, decimals || 18), '0x'];
      } catch (e) {
        console.error('Error in createCall', e);
        throw e;
      }
    },
    createTokenCall: async ({contractAddress, toAddress, amount, decimals}) => {
      try {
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
    createNFTCall: async ({
      contractAddress,
      fromAddress,
      toAddress,
      tokenId,
      contract_type,
      tokenAmount,
    }) => {
      try {
        const abi = contract_type === 'ERC1155' ? erc1155Abi : erc721Abi;
        const nftInterface = new ethers.Interface(abi);
        return [
          contractAddress,
          '0',
          contract_type === 'ERC1155'
            ? nftInterface.encodeFunctionData('safeTransferFrom', [
                fromAddress,
                toAddress,
                Number(tokenId),
                Number(tokenAmount),
                '0x',
              ])
            : nftInterface.encodeFunctionData('safeTransferFrom', [
                fromAddress,
                toAddress,
                Number(tokenId),
              ]),
        ];
      } catch (e) {
        console.error('Error in createNFTCall', e);
        throw e;
      }
    },
    getEstimateFeeForPendingTransaction: async ({
      fromAddress,
      toAddress,
      value,
      feesType,
      data,
      isCancelTransaction,
      additionalL1FeePercentage,
    }) =>
      retryFunc(async evmProvider => {
        try {
          const payload = {
            from: fromAddress,
            to: isCancelTransaction ? fromAddress : toAddress,
            value: value,
            data: data,
          };
          const estimateGas = await evmProvider.estimateGas(payload);
          return await calculateTotalFees({
            estimateGas,
            evmProvider,
            fromAddress,
            toAddress,
            value,
            feesType,
            twiceFee: true,
            additionalL1FeePercentage,
          });
        } catch (e) {
          const {reason} = await errorDecoder.decode(e);
          console.error('Error in getEstimateFeeForPendingTransaction', reason);
          throw new Error(reason);
        }
      }),
    getTokenBalance: async ({address, contractAddress}) =>
      retryFunc(async evmProvider => {
        try {
          const contract = new ethers.Contract(
            contractAddress,
            localErc20ABI,
            evmProvider,
          );
          if (contract) {
            const balance = await contract.balanceOf(address);
            return balance.toString();
          }
          return '0';
        } catch (e) {
          console.error(`error getting token balance for ether ${e}`);
          throw e;
        }
      }, '0'),
    getTransactions: async ({address, pendingTransactions, key}) => {
      try {
        const {
          pendingTransactionsData,
          pendingTransactionsHash,
          dispatch,
          setPendingTransactions,
        } = await getPendingTransactions({pendingTransactions, key});
        let tempPendingTransactions = pendingTransactionsData;
        const transactions = await EvmServices[chain_name]?.getTransactions({
          chain_name,
          address,
        });
        const removePendingTransactions = [];
        const sponsoredBatchRows = [];
        if (Array.isArray(transactions?.data)) {
          const batchContractAddress =
            BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name];
          const transactionsData = transactions?.data.map(item => {
            const bnValue = BigInt(item?.value);
            const txHash = item?.hash;
            const nonce = item?.nonce;
            const foundIndex = tempPendingTransactions.findIndex(
              pendingTransaction =>
                pendingTransaction?.extraPendingTransactionData?.nonce?.toString() ===
                nonce?.toString(),
            );

            if (foundIndex !== -1) {
              const {deletedObject, updatedArray} = deleteItemAtIndex(
                tempPendingTransactions,
                foundIndex,
              );
              if (deletedObject && Array.isArray(updatedArray)) {
                removePendingTransactions.push(
                  deletedObject?.extraPendingTransactionData?.txHash,
                );
                tempPendingTransactions = updatedArray;
              }
            }
            const toAddress = item?.to?.toLowerCase();
            const fromAddress = item?.from?.toLowerCase();
            const normalizedAddress = address?.toLowerCase();
            // Sponsored wallet sends it to the delegated EOA, so the sender on
            // chain is the relayer, not the account the funds left.
            const isSponsoredBatch =
              toAddress === normalizedAddress &&
              isSponsoredBatchTransaction(item?.input, item?.from);
            const isBatch =
              (batchContractAddress &&
                toAddress === batchContractAddress.toLowerCase()) ||
              (toAddress === normalizedAddress &&
                fromAddress === normalizedAddress &&
                item?.input?.startsWith(BATCH_EXECUTE_SELECTOR)) ||
              isSponsoredBatch;
            const amount = isBatch
              ? decodeBatchTotalAmount(item?.input)
              : bnValue.toString();
            const row = {
              amount,
              link: txHash,
              url: getExplorerTxUrl(chain_name, txHash),
              status: Number(item?.txreceipt_status) ? 'SUCCESS' : 'FAIL',
              date: item?.timeStamp * 1000, //new Date(transaction.raw_data.timestamp),
              from: isSponsoredBatch ? item?.to : item?.from,
              to: item?.to,
              totalCourse: '0$',
              transactionType: getEVMTransactionType(item, isBatch, chain_name),
              blockNumber: item?.blockNumber ?? null,
              confirmations: item?.confirmations ?? null,
            };
            if (isSponsoredBatch && row.status === 'SUCCESS') {
              sponsoredBatchRows.push(row);
            }
            return row;
          });
          // The explorer list carries no logs, so only sponsored rows read their receipt.
          await Promise.all(
            sponsoredBatchRows.map(async row => {
              if (await isFailedSponsoredBatchTx(row.link, address)) {
                row.status = 'FAIL';
              }
            }),
          );
          if (removePendingTransactions.length) {
            const deletedPendingTransactions = pendingTransactionsHash.filter(
              item =>
                removePendingTransactions.findIndex(
                  subItem =>
                    subItem?.toLowerCase() === item.hash?.toLowerCase(),
                ) === -1,
            );
            dispatch(
              setPendingTransactions({key, value: deletedPendingTransactions}),
            );
          }
          const finalTransactions = [
            ...tempPendingTransactions,
            ...transactionsData,
          ];
          return finalTransactions.sort((a, b) => new Date(b) - new Date(a));
        }
        return [...tempPendingTransactions];
      } catch (e) {
        console.error(`error getting transactions for ether ${e}`);
        return [];
      }
    },
    getTransaction: async ({txHash, contractAddress, toAddress}) => {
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
        const batchContractAddress =
          BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name];
        const toAddr = tx.to?.toLowerCase();
        const fromAddr = tx.from?.toLowerCase();
        const isSponsoredBatchTx = isSponsoredBatchTransaction(
          tx.data,
          tx.from,
        );
        const isBatchTx =
          (batchContractAddress &&
            toAddr === batchContractAddress.toLowerCase()) ||
          (toAddr === fromAddr &&
            tx.data?.startsWith(BATCH_EXECUTE_SELECTOR)) ||
          isSponsoredBatchTx;
        // For ERC20/BEP20 token transfers the native `value` is 0 and the real
        // amount + recipient live in the `transfer(address,uint256)` calldata.
        const selector =
          typeof tx.data === 'string' && tx.data.length >= 10
            ? tx.data.slice(0, 10).toLowerCase()
            : '';
        const erc20Transfer =
          !isBatchTx && selector === '0xa9059cbb'
            ? parseTransaction(tx.data)
            : null;
        // For a token batch, the per-token amount + recipient live inside the
        // sub-calls; the native batch total (decodeBatchTotalAmount) would be 0.
        const batchTokenTransfer =
          isBatchTx && contractAddress
            ? decodeBatchTokenTransfer(tx.data, contractAddress, toAddress)
            : null;
        const isUnattributedTokenBatch =
          isBatchTx && !!contractAddress && !batchTokenTransfer;
        const txAmount = isUnattributedTokenBatch
          ? null
          : isBatchTx
          ? batchTokenTransfer?.amount ?? decodeBatchTotalAmount(tx.data)
          : erc20Transfer?.value ?? tx.value.toString();
        return {
          data: {
            link: tx.hash,
            from: isSponsoredBatchTx ? tx.to : tx.from,
            to: isUnattributedTokenBatch
              ? null
              : erc20Transfer?.toAddress || batchTokenTransfer?.to || tx.to,
            url: getExplorerTxUrl(chain_name, txHash),
            amount: txAmount,
            blockNumber: tx.blockNumber
              ? parseInt(String(tx.blockNumber), 10)
              : null,
            blockTimestamp,
            confirmations,
            input: tx.data,
            gasPrice: tx.gasPrice ? `0x${tx.gasPrice.toString(16)}` : null,
            gasUsed: receipt?.gasUsed
              ? `0x${receipt.gasUsed.toString(16)}`
              : null,
            status:
              receipt === null
                ? 'PENDING'
                : receipt.status === 1 &&
                  !(
                    isSponsoredBatchTx && isFailedSponsoredBatch(receipt, tx.to)
                  )
                ? 'SUCCESS'
                : 'FAILED',
          },
        };
      } catch (e) {
        console.error(`error getting transaction for ether ${e}`);
        return {data: null};
      }
    },
    getTransactionForUpdate: async ({from, txHash, decimals}) => {
      const foundTransactions = await safeGetTransactionStatus(txHash);
      if (foundTransactions) {
        throw new Error('Transaction is already succeed');
      }
      const tr = await safeGetTransactionData(txHash);
      if (!tr) {
        throw new Error('Transaction not found');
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
        if (contractDetails?.decimals) {
          contractDetails = {
            ...contractDetails,
            decimals: Number(contractDetails?.decimals),
          };
        }
      }

      const amount = decodeTx?.value || tr?.value?.toString();
      const toAddress = decodeTx?.toAddress || tr?.to;
      const localDecimals = contractDetails?.decimals || decimals;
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
      try {
        const {
          pendingTransactionsData,
          pendingTransactionsHash,
          dispatch,
          setPendingTransactions,
        } = await getPendingTransactions({pendingTransactions, key});
        let tempPendingTransactions = pendingTransactionsData;
        const transactions = await EvmServices[chain_name]?.getTransactions({
          address,
          contractAddress,
          decimals: decimal,
          chain_name,
        });
        const removePendingTransactions = [];
        if (Array.isArray(transactions?.data)) {
          const batchContractAddress =
            BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name];
          const transactionsData = transactions?.data.map(item => {
            const bnValue = BigInt(item?.value);
            const txHash = item?.hash;
            const nonce = item?.nonce;
            const foundIndex = tempPendingTransactions.findIndex(
              pendingTransaction =>
                pendingTransaction?.extraPendingTransactionData?.nonce?.toString() ===
                nonce?.toString(),
            );

            if (foundIndex !== -1) {
              const {deletedObject, updatedArray} = deleteItemAtIndex(
                tempPendingTransactions,
                foundIndex,
              );
              if (deletedObject && Array.isArray(updatedArray)) {
                removePendingTransactions.push(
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
              status: Number(item?.confirmations) >= 1 ? 'SUCCESS' : 'FAIL',
              date: item?.timeStamp * 1000, //new Date(transaction.raw_data.timestamp),
              from: item?.from,
              to: item?.to,
              contractAddress: item?.contractAddress,
              totalCourse: '0$',
              transactionType: getEVMTransactionType(
                item,
                isBatch,
                chain_name,
                true,
              ),
              blockNumber: item?.blockNumber ?? null,
              confirmations: item?.confirmations ?? null,
            };
          });
          if (removePendingTransactions.length) {
            const deletedPendingTransactions = pendingTransactionsHash.filter(
              item =>
                removePendingTransactions.findIndex(
                  subItem =>
                    subItem?.toLowerCase() === item.hash?.toLowerCase(),
                ) === -1,
            );
            dispatch(
              setPendingTransactions({key, value: deletedPendingTransactions}),
            );
          }
          const finalTransactions = [
            ...tempPendingTransactions,
            ...transactionsData,
          ];
          return finalTransactions.sort((a, b) => new Date(b) - new Date(a));
        }
        return [];
      } catch (e) {
        console.error(`error getting token transactions for ether ${e}`);
        return [];
      }
    },
    // WalletConnect eth_signTransaction / eth_sendTransaction. The payload's
    // transactionData is the canonical allow-listed tx the user reviewed
    // (helper/evmTxReview, re-derived from the store by the walletConnect
    // thunk); only its fields reach the signer, with chainId and the EIP-1559
    // fees carried through. KIML-002.
    signRawTransaction: async ({payload, privateKey}) =>
      retryFunc(async evmProvider => {
        try {
          const walletSigner = new ethers.Wallet(privateKey).connect(
            evmProvider,
          );
          // Populate first so the raw tx handed back to the dApp is
          // broadcastable (nonce / gas / chainId filled in when the request
          // left them out); explicit fields from the request are kept.
          const populated = await walletSigner.populateTransaction(
            toEthersTransactionRequest(payload?.transactionData || {}),
          );
          return await walletSigner.signTransaction(populated);
        } catch (e) {
          const {reason} = await errorDecoder.decode(e);
          console.error('Error in sign raw ether transaction', reason);
          throw e;
        }
      }),
    sendRawTransaction: async ({payload, privateKey}) => {
      try {
        const res = await createSendTransaction(
          new ethers.Wallet(privateKey),
          toEthersTransactionRequest(payload?.transactionData || {}),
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
    personalSign: async ({signTypeData, privateKey}) =>
      retryFunc(async evmProvider => {
        try {
          const message = signTypeData;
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
        const parseData = JSON.parse(signTypeData);
        if (
          isOwnAccountDomain(
            parseData?.domain,
            new ethers.Wallet(privateKey).address,
          )
        ) {
          throw new Error('Refusing to sign this request');
        }
        let version = 'v1';
        if (
          typeof parseData === 'object' &&
          (parseData.types || parseData.primaryType || parseData.domain)
        ) {
          version = 'v4';
        }
        return metamaskSignTypedData({
          privateKey: buffer,
          data: parseData,
          version: version.toUpperCase(),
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
      try {
        const tx = await retryFunc(async evmProvider => {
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
          if (balanceBN.lt(totalAmount)) {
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
          return builtTx;
        });
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
        console.error('Error in send ether transaction', e);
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
    }) => {
      try {
        const tx = await retryFunc(async evmProvider => {
          const finalEstimateGas = await evmProvider.estimateGas({
            from: from,
            to: from,
            data: '0x',
          });
          const fees = await getReplacementFees({
            evmProvider,
            feesType,
            pendingTxHash,
          });
          const builtTx = {
            from: from,
            to: from,
            data: '0x',
            gasLimit: finalEstimateGas,
            nonce: nonce,
          };
          if (isEip1559NotSupported(chain_name)) {
            builtTx.gasPrice = fees.gasPrice;
          } else {
            builtTx.type = 2;
            builtTx.maxFeePerGas = fees.maxFeePerGas;
            builtTx.maxPriorityFeePerGas = fees.maxPriorityFeePerGas;
          }
          return builtTx;
        });
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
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
    }) => {
      try {
        const tx = await retryFunc(async evmProvider => {
          const finalEstimateGas = await evmProvider.estimateGas({
            from: from,
            to: to,
            data: data,
            value: value,
          });
          const fees = await getReplacementFees({
            evmProvider,
            feesType,
            pendingTxHash,
          });
          const builtTx = {
            from: from,
            to: to,
            data: data,
            value: value,
            gasLimit: finalEstimateGas,
            nonce: nonce,
          };
          if (isEip1559NotSupported(chain_name)) {
            builtTx.gasPrice = fees.gasPrice;
          } else {
            builtTx.type = 2;
            builtTx.maxFeePerGas = fees.maxFeePerGas;
            builtTx.maxPriorityFeePerGas = fees.maxPriorityFeePerGas;
          }
          return builtTx;
        });
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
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
          const tempOptions = {
            type: 4,
            authorizationList: [auth],
          };
          let finalEstimateGas = estimateGas;
          if (typeof finalEstimateGas !== 'bigint') {
            finalEstimateGas = await delegatedContract[
              'execute((address,uint256,bytes)[])'
            ].estimateGas(calls, tempOptions);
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
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
        console.error('Error in send ether batch transaction', e);
        const batchError = describeBatchExecuteError(e);
        if (batchError) {
          throw new Error(batchError);
        }
        const {reason} = await errorDecoder.decode(e);
        throw new Error(reason);
      }
    },
    getSponsoredGasFees: async ({
      calls,
      privateKey,
      feeTokenAddress,
      feeTokenDecimals,
      tokenPerNative,
    }) => {
      try {
        const wallet = new ethers.Wallet(privateKey);
        if (!SPONSOR_TREASURY_ADDRESS) {
          throw new Error('Sponsored gas is not configured');
        }
        const provisionalTerms = provisionalSponsorTerms(feeTokenAddress);
        const currentNonce = await EVMChain(
          chain_name,
          undefined,
          customRpcUrl,
        ).getNonce({address: wallet.address});
        const isDelegated = await delegatedToBatchContract(
          chain_name,
          customRpcUrl,
          wallet.address,
        );
        const provisionalSignature = await signBatchForSponsor(wallet, calls, {
          ...provisionalTerms,
          batchNonce: PROBE_BATCH_NONCE,
        });
        const probeCalldata = sponsoredExecuteInterface(
          provisionalTerms.opStack,
        ).encodeFunctionData('execute', [
          calls,
          provisionalTerms.fee,
          provisionalSignature,
        ]);
        const quoteAuthorization = isDelegated
          ? null
          : await createSponsorAuthorization(wallet, currentNonce);
        const estimatedGas = await retryFunc(async evmProvider => {
          const {gasPrice: maxFeePerGas, maxPriorityFeePerGas} =
            await getEtherGasPrice('recommended', evmProvider);
          const probe = evmProvider.getRpcTransaction({
            from: provisionalTerms.sponsor,
            to: wallet.address,
            data: probeCalldata,
            value: 0n,
            maxFeePerGas,
            ...(maxPriorityFeePerGas ? {maxPriorityFeePerGas} : {}),
          });
          const probeOverride = {
            [wallet.address]: {
              ...(isDelegated
                ? {}
                : {
                    code:
                      EIP7702_DELEGATION_PREFIX +
                      BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name].slice(2),
                  }),
              stateDiff: {
                [BATCH_NONCE_SLOT]: ethers.toBeHex(PROBE_BATCH_NONCE, 32),
              },
            },
          };
          return BigInt(
            await evmProvider.send('eth_estimateGas', [
              probe,
              'latest',
              probeOverride,
            ]),
          );
        }, null);
        // retryFunc resolves null once every RPC has failed, and the worker
        // prices whatever we send, so bail rather than quote off nothing.
        if (estimatedGas == null) {
          throw new Error('Could not estimate the sponsored batch');
        }
        const quote = await fetchSponsoredGasQuote({
          chain_name,
          is_sandbox: IS_SANDBOX,
          signer: wallet.address,
          calls: calls.map(([to, value, data]) => ({to, value, data})),
          estimatedGas: estimatedGas.toString(),
          authorization: serializeAuthorization(quoteAuthorization),
          feeTokenAddress,
        });
        if (
          !isTrustedSponsorQuote(quote, {
            feeTokenAddress,
            feeTokenDecimals,
            batchContract: BATCH_TRANSACTION_CONTRACT_ADDRESS[chain_name],
            tokenPerNative,
          })
        ) {
          throw new Error('Sponsored gas is unavailable right now');
        }
        return {
          fee: parseBalance(quote.fee.maxFee, quote.feeToken.decimals),
          estimatedFee: quote.minFee
            ? parseBalance(quote.minFee, quote.feeToken.decimals)
            : undefined,
          sponsoredQuote: quote,
          nonce: currentNonce,
        };
      } catch (e) {
        console.error('Error in getSponsoredGasFees', e);
        const {code, error} = e?.response?.data ?? {};
        if (!error) {
          throw e;
        }
        const workerError = new Error(error);
        workerError.code = code;
        throw workerError;
      }
    },
    // Signs over the quoted fee amount and hands the batch to the worker, which
    // verifies it, broadcasts it, and returns only the transaction hash.
    sendSponsoredBatchTransaction: async ({
      calls,
      privateKey,
      sponsoredQuote,
    }) => {
      try {
        if (!sponsoredQuote?.quoteToken) {
          throw new Error('Sponsored gas quote is missing');
        }
        const wallet = new ethers.Wallet(privateKey);
        const currentNonce = await EVMChain(
          chain_name,
          undefined,
          customRpcUrl,
        ).getNonce({address: wallet.address});
        const isDelegated = await delegatedToBatchContract(
          chain_name,
          customRpcUrl,
          wallet.address,
        );
        const signature = await signBatchForSponsor(wallet, calls, {
          batchNonce: sponsoredQuote.batchNonce,
          fee: sponsoredQuote.fee,
        });
        const authorization = isDelegated
          ? null
          : serializeAuthorization(
              await createSponsorAuthorization(wallet, currentNonce),
            );
        const signed = await signSponsoredBatch({
          quoteToken: sponsoredQuote.quoteToken,
          calls: serializeCalls(calls),
          signature,
          authorization,
        });
        if (!signed?.transactionHash) {
          throw new Error('Sponsored gas is unavailable right now');
        }
        return signed.transactionHash;
      } catch (e) {
        console.error('Error in send sponsored batch transaction', e);
        if (e?.isAxiosError && !e.response) {
          const unknownError = new Error(
            "We couldn't confirm the send. Check your transaction history before trying again.",
          );
          unknownError.code = SPONSOR_SUBMIT_UNKNOWN_CODE;
          throw unknownError;
        }
        const {code, error} = e?.response?.data ?? {};
        if (!error) {
          throw e;
        }
        const workerError = new Error(error);
        workerError.code = code;
        throw workerError;
      }
    },
    sendToken: async ({
      to,
      amount,
      privateKey,
      estimateGas,
      gasFee,
      contractAddress,
      feesType,
      maxPriorityFeePerGas,
      nonce,
    }) => {
      try {
        const tx = await retryFunc(async evmProvider => {
          const walletSigner = new ethers.Wallet(privateKey).connect(
            evmProvider,
          );
          const contract = new ethers.Contract(
            contractAddress,
            localErc20ABI,
            walletSigner,
          );
          const decimals = await contract.decimals();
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

          const value2 = convertToSmallAmount(amount, decimals);
          return await contract.transfer.populateTransaction(
            to,
            value2,
            options,
          );
        });
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
        console.error('Error in send ether token transaction', e);
        const {reason} = await errorDecoder.decode(e);
        throw new Error(reason);
      }
    },

    sendNFT: async ({
      to,
      from,
      privateKey,
      estimateGas,
      gasFee,
      contractAddress,
      contract_type,
      tokenAmount,
      tokenId,
      feesType,
      maxPriorityFeePerGas,
      nonce,
    }) => {
      try {
        const tx = await retryFunc(async evmProvider => {
          const walletSigner = new ethers.Wallet(privateKey).connect(
            evmProvider,
          );
          const contract = new ethers.Contract(
            contractAddress,
            contract_type === 'ERC1155' ? erc1155Abi : erc721Abi,
            walletSigner,
          );
          let finalEstimateGas = estimateGas;
          // For ERC721 determine at send-time which transfer function to use so
          // that smart-account recipients (EIP-7702, etc.) that don't implement
          // IERC721Receiver are handled correctly.
          let useTransferFrom = false;
          if (contract_type === 'ERC1155') {
            if (typeof finalEstimateGas !== 'bigint') {
              finalEstimateGas = await contract[
                'safeTransferFrom(address,address,uint256,uint256,bytes)'
              ].estimateGas(
                from,
                to,
                BigInt(tokenId),
                BigInt(tokenAmount),
                '0x',
              );
            }
          } else {
            try {
              if (typeof finalEstimateGas !== 'bigint') {
                finalEstimateGas = await contract[
                  'safeTransferFrom(address,address,uint256)'
                ].estimateGas(from, to, BigInt(tokenId));
              } else {
                // Probe even when we already have a gas amount to confirm the
                // function will succeed on-chain.
                await contract[
                  'safeTransferFrom(address,address,uint256)'
                ].estimateGas(from, to, BigInt(tokenId));
              }
            } catch (_) {
              useTransferFrom = true;
              if (typeof finalEstimateGas !== 'bigint') {
                try {
                  finalEstimateGas = await contract[
                    'transferFrom(address,address,uint256)'
                  ].estimateGas(from, to, BigInt(tokenId));
                } catch (_e2) {
                  finalEstimateGas = 150000n;
                }
              }
            }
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
            gasLimit: finalEstimateGas,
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
          return contract_type === 'ERC1155'
            ? await contract[
                'safeTransferFrom(address,address,uint256,uint256,bytes)'
              ].populateTransaction(
                from,
                to,
                BigInt(tokenId),
                BigInt(tokenAmount),
                '0x',
                options,
              )
            : useTransferFrom
            ? await contract[
                'transferFrom(address,address,uint256)'
              ].populateTransaction(from, to, BigInt(tokenId), options)
            : await contract[
                'safeTransferFrom(address,address,uint256)'
              ].populateTransaction(from, to, BigInt(tokenId), options);
        });
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
        console.error('Error in send ether nft token transaction', e);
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
    // Resolves to the receipt, {status:'failed', hash} for an on-chain revert,
    // or 'pending' — but 'pending' only once the whole `retries × interval`
    // budget is spent. A transient RPC failure (proxy 5xx/429, network blip)
    // while observing the tx is retried within the budget, never reported as
    // "took too long": the send flow shows that verdict to the user.
    waitForConfirmation: async ({
      transaction,
      retries = 15,
      interval = 5000,
    }) => {
      const normalizeResult = result => {
        if (
          result &&
          typeof result === 'object' &&
          (result.status === 0 || result.status === 0n)
        ) {
          return {status: 'failed', hash: result.hash || null};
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
            throw new Error('transaction was cancelled');
          }
          // Tx was sped up (higher gas) — replacement confirmed successfully
          return normalizeResult(e?.receipt) || 'pending';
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
        console.log('wait for transaction by hash', transaction);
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
        console.log('wait multiples transaction', transaction);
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
              ethers.dataLength(code) === 23 &&
              ethers.dataSlice(code, 0, 3) === '0xef0100'
            ) {
              return {
                isDelegated: true,
                contractAddress: ethers.dataSlice(code, 3),
              };
            }
            return {isDelegated: false, contractAddress: null};
          } catch (e) {
            console.error('Error checking delegation', e);
            return {isDelegated: false, contractAddress: null, error: true};
          }
        },
        // `error` tells "could not read" apart from "not delegated".
        {isDelegated: false, contractAddress: null, error: true},
      ),
    revokeDelegation: ({privateKey}) =>
      retryFunc(async evmProvider => {
        const wallet = new ethers.Wallet(privateKey);
        const walletSigner = wallet.connect(evmProvider);
        return await revokeAuthorization(walletSigner, evmProvider);
      }),
    // Network fee of revokeAuthorization's transaction (50000 gas limit).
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
        const finalEstimateGas = (BigInt(estimateGas) * 110n) / 100n;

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
        return providerList
          .filter(
            provider =>
              provider?.stakedAmountRaw && provider?.stakedAmountRaw !== '0',
          )
          .map(provider => ({
            staking_address: provider.poolContractAddress,
            amount: provider?.stakedAmountRaw,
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
      }, []),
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
    getStakingBalance: async ({
      address,
      contractAddress,
      stakingProviderName,
    }) =>
      retryFunc(
        async evmProvider =>
          await EvmStakingProvider.getStakingBalance({
            address,
            contractAddress,
            stakingProviderName,
            evmProvider,
          }),
      ),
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

          console.log('Approved first confirmed', trx1);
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

        console.log('Approved second confirmed', trx2);
        return {
          confirmTransaction: trx2,
          transaction1: trx1,
          transaction2: trx2,
        };
      } catch (error) {
        console.error('Error in approve transaction', error);
        throw new Error(error);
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
        let estimateGas;
        try {
          estimateGas = await tokenContract.approve.estimateGas(
            spenderAddress,
            amountInWei,
            {from},
          );
        } catch (error) {
          estimateGas = 60000n;
        }

        if (allowance > 0n && allowance < amountInWei) {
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
    }) => {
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
              // approval was confirming.
              throw new Error(SWAP_QUOTE_EXPIRED_ERROR);
            }
            // The send-time estimate is authoritative — the stored one can be
            // up to a poll interval stale.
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
        return await createSendTransaction(new ethers.Wallet(privateKey), tx);
      } catch (e) {
        console.error('Error in swap transaction', e);
        if (isSwapBlockingError(e?.message)) {
          // ethers-decode-error would rewrite this message and sendFunds
          // matches on it verbatim to route the user back to Exchange.
          throw e;
        }
        const {reason} = await errorDecoder.decode(e);
        throw new Error(reason);
      }
    },
    readPermitAllowance: async ({
      from,
      permitAbi,
      spenderAddress,
      swapTo,
      contractAddress,
      amountInWei,
      privateKey,
    }) =>
      retryFunc(async evmProvider => {
        let permit2Amount;
        let permit2Expiration;
        const walletSigner = new ethers.Wallet(privateKey, evmProvider);
        const permit2Contract = new ethers.Contract(
          spenderAddress,
          permitAbi,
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
      }),
    getEstimateFeeForPermitApprove: async ({
      from,
      contractAddress,
      spenderAddress,
      swapTo,
      permitAbi,
      amountInWei,
      feesType,
      nonce,
      permit2Amount,
      existingNonce,
    }) =>
      retryFunc(async evmProvider => {
        const permit2Contract = new ethers.Contract(
          spenderAddress,
          permitAbi,
          evmProvider,
        );
        let estimateGas;
        try {
          estimateGas = await permit2Contract.approve.estimateGas(
            contractAddress,
            swapTo,
            amountInWei,
            BigInt(Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60), // 30 days
            {from},
          );
        } catch (error) {
          estimateGas = 60000n;
        }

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
        });
        return {
          ...obj,
          fee: obj.fee,
          permit2Amount,
        };
      }),
    approvePermit2: async ({
      permitAbi,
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
      const tx = await retryFunc(async evmProvider => {
        let finalEstimateGas =
          estimateGas != null ? BigInt(estimateGas) : undefined;
        if (typeof finalEstimateGas !== 'bigint') {
          const permit2Contract = new ethers.Contract(
            spenderAddress,
            permitAbi,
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
          permitAbi,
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
