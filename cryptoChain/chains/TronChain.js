import {TronWeb, utils as tronUtils} from 'tronweb';
import {
  refuseChangedTronSwap,
  refuseTronSwapOutflows,
  refuseUnpaidTronSwap,
  refuseUnsafeTronRawSwap,
  refuseUnsafeTronSwapCall,
  SWAP_REFUSED_PREFIX,
} from 'dok-wallet-blockchain-networks/helper/swapTxGuard';
import {parseTronSimulation} from 'dok-wallet-blockchain-networks/helper/walletConnectAssetChanges';
import {
  getPremiumRPCUrl,
  getRPCUrl,
} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {rpcSessionAdapter} from 'dok-wallet-blockchain-networks/rpcUrls/rpcSession';
import {
  convertToSmallAmount,
  getExplorerTxUrl,
  isSwapBlockingError,
  SWAP_QUOTE_EXPIRED_ERROR,
} from 'dok-wallet-blockchain-networks/helper';
import BigNumber from 'bignumber.js';
import {sha256} from 'ethers';
import {TronScan} from 'dok-wallet-blockchain-networks/service/tronScan';
import dayjs from 'dayjs';
import trc20Abi from 'dok-wallet-blockchain-networks/abis/trc20.json';
import {
  getTronHiddenCallReason,
  getTronOldFreezeReason,
  getTronOtherOwnerReason,
  getTronTakeoverReason,
  toTronAddress,
} from 'dok-wallet-blockchain-networks/helper/tronTxReview';
import {
  markMaybeSent,
  notSentError,
  TOKEN_DECIMALS_CHANGED_MESSAGE,
  TOKEN_NOT_MOVED_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {
  TRON_FEE_TYPES,
  computeTronNetworkFee,
  tronTxBandwidthBytes,
} from 'dok-wallet-blockchain-networks/helper/tronNetworkFee';
import {feeAboveShownError} from 'dok-wallet-blockchain-networks/helper/shownFee';
import {serverNameOf} from 'dok-wallet-blockchain-networks/helper/rpcUrlFilter';
import {toTokenTransferFee} from 'dok-wallet-blockchain-networks/helper/tokenTransferFee';
import {
  requireAmount,
  requireHistory,
} from 'dok-wallet-blockchain-networks/helper/requireHistory';

// A node's answers that do not say it turned the transaction down: an error
// of its own, or too few neighbours when it wanted to pass it on.
const TRON_UNCLEAR_CODES = new Set([
  'OTHER_ERROR',
  'NOT_ENOUGH_EFFECTIVE_CONNECTION',
]);

// A 4xx means the node did not take the request. Not so for 408 and 429: the
// proxy asks its next node after a lost answer and relays what that one says.
const isTronHttpRefusal = error => {
  const status = error?.response?.status;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
};

// WalletConnect: a transaction of another account, one that hands the account
// to other keys, one Tron no longer accepts, or whose contract call the screen
// cannot show, is never signed, whatever the dApp sends.
const refuseUnsafeTron = (transaction, walletAddress) => {
  const reason =
    getTronTakeoverReason(transaction) ||
    getTronOldFreezeReason(transaction) ||
    getTronHiddenCallReason(transaction) ||
    getTronOtherOwnerReason(transaction, walletAddress || 'unknown');
  if (reason) {
    throw new Error(`${reason} It was not signed.`);
  }
};

// The contract call of a provider's swap, from its JSON or decoded from its
// raw transaction, checked before it is simulated, priced or signed. A raw
// transaction that is not one contract call cannot be read and is refused.
// Returns the decoded raw_data, if any.
const refuseUnsafeTronSwap = ({swapData, ...shown}) => {
  if (swapData?.type === 'TriggerSmartContract' && swapData?.parameter) {
    refuseUnsafeTronSwapCall({call: swapData.parameter, ...shown});
    return null;
  }
  if (typeof swapData?.data !== 'string') {
    throw new Error('Unsupported Tron swap payload');
  }
  let decoded = null;
  try {
    decoded = tronUtils.deserializeTx.deserializeTransaction(
      'TriggerSmartContract',
      swapData.data.replace(/^0x/, ''),
    );
  } catch (e) {
    decoded = null;
  }
  refuseUnsafeTronRawSwap({decoded, ...shown});
  return decoded;
};

// What the node's run of a swap's checked call (the triggerconstantcontract
// answer `simulation`, or null when nothing was run) moves out of the wallet:
// only the TRX or token shown, at most the amount shown. Checked when the
// swap is signed, not in the polled fee estimate.
// `payout`: what must arrive, when the swap pays out in this transaction.
const refuseTronSwapSimulation = ({
  simulation,
  call,
  from,
  payout,
  ...shown
}) => {
  if (!simulation) {
    return;
  }
  const transaction = {
    raw_data: {
      contract: [
        {
          type: 'TriggerSmartContract',
          parameter: {
            value: {
              owner_address: call.owner_address,
              contract_address: call.contract_address,
              // Read by the call checks already (decimal, hex or number).
              call_value: BigInt(call.call_value || 0).toString(),
            },
          },
        },
      ],
    },
  };
  refuseTronSwapOutflows({
    result: parseTronSimulation(simulation, {account: from, transaction}),
    ...shown,
  });
  // TRX a contract pays out is in the internal transactions, which not every
  // node reports.
  if (
    payout &&
    (payout.contractAddress || simulation.internal_transactions?.length)
  ) {
    refuseUnpaidTronSwap({
      result: parseTronSimulation(simulation, {
        account: payout.address,
        transaction,
      }),
      payout,
    });
  }
};

let accountInfo = {};
let lastCallTimeStamp;

// Older versions also imported a key with characters missing or one too many.
// Its address is the one of the whole bytes, filled up with zeros in front.
const removeSubstringFromPrivateKey = privateKey => {
  const key = privateKey?.toLowerCase()?.startsWith('0x')
    ? privateKey?.substring(2)
    : privateKey;
  return /^[0-9a-f]+$/i.test(key)
    ? key.slice(0, key.length - (key.length % 2)).padStart(64, '0')
    : key;
};

const withRpcSession = tronWeb => {
  for (const node of [tronWeb.fullNode, tronWeb.solidityNode]) {
    node.instance.defaults.adapter = rpcSessionAdapter;
  }
  return tronWeb;
};

const protoVarintHex = len => {
  let n = len;
  let hex = '';
  while (n >= 0x80) {
    hex += (0x80 + (n % 0x80)).toString(16).padStart(2, '0');
    n = Math.floor(n / 0x80);
  }
  return hex + n.toString(16).padStart(2, '0');
};

// Signed Transaction protobuf: field 1 (0x0a) = raw_data, field 2 (0x12) = signature
const encodeSignedTronTxHex = (rawDataHex, signatureHex) =>
  '0a' +
  protoVarintHex(rawDataHex.length / 2) +
  rawDataHex +
  '12' +
  protoVarintHex(signatureHex.length / 2) +
  signatureHex;

// The most a token call may burn in fees (its fee limit): three times what
// the node's simulation says the call's energy costs, never below 30 TRX (a
// call that turns out dearer than simulated still goes through) and never
// above the 1,000 TRX that used to be the fixed limit. When no node answers
// the simulation the old limit applies; a simulation that says the call
// fails stops it (testTronTokenCall).
export const TRON_MAX_FEE_LIMIT_SUN = 1000000000;
export const TRON_MIN_FEE_LIMIT_SUN = 30000000;
const TRON_FEE_LIMIT_MARGIN = 3;
// A signed payment of TRX has about 270 bytes, plus its memo.
const TRX_TRANSFER_BYTES = 300;
const getTransferBytes = memo =>
  // eslint-disable-next-line no-undef
  TRX_TRANSFER_BYTES + Buffer.byteLength(memo || '', 'utf8');
const TOKEN_FEE_CHECK_MS = 8000;
// supportsInterface(bytes4) with the ERC-721 interface id 0x80ac58cd.
const SUPPORTS_ERC721_DATA = `01ffc9a780ac58cd${'0'.repeat(56)}`;
export const getTronFeeLimit = (energyUsed, energyFee) => {
  const cost = Number(energyUsed) * Number(energyFee);
  if (!Number.isFinite(cost) || cost <= 0) {
    return TRON_MAX_FEE_LIMIT_SUN;
  }
  return Math.min(
    TRON_MAX_FEE_LIMIT_SUN,
    Math.max(TRON_MIN_FEE_LIMIT_SUN, Math.ceil(cost * TRON_FEE_LIMIT_MARGIN)),
  );
};

// No answer from the node at all (network, timeout, HTTP status), as
// opposed to an answer that says the call fails.
const isNoNodeAnswer = e => !!(e?.isAxiosError || e?.response || e?.request);

// A token's decimals are a uint8; the node answers with a number, a BigInt or
// text. An empty value is not zero decimals.
const isValidDecimals = value => /^\d{1,3}$/.test(String(value ?? ''));

// A test run (triggerconstantcontract) of a token call (transfer, approve)
// before it is priced or signed. Resolves the node's answer when the call
// would succeed. Throws when the node says it would fail: TronWeb throws the
// node's message itself, and an answer without a success result or with a
// FAILED run says so too. Sending it would only burn the fee. An error
// without any answer is thrown as it is.
const testTronTokenCall = async (tronWeb, contract, selector, params, from) => {
  const wouldFail = () =>
    Object.assign(
      new Error(
        'The token contract refused this in a test run: sending it would fail and still cost a network fee.',
      ),
      {userTitle: 'Transaction not sent'},
    );
  let answer;
  try {
    answer = await tronWeb.transactionBuilder.triggerConstantContract(
      contract,
      selector,
      {},
      params,
      from,
    );
  } catch (e) {
    if (isNoNodeAnswer(e)) {
      throw e;
    }
    console.error('Tron token call test run failed', e?.message);
    throw wouldFail();
  }
  if (
    answer?.result?.result !== true ||
    answer?.transaction?.ret?.[0]?.ret === 'FAILED'
  ) {
    throw wouldFail();
  }
  return answer;
};

// The fee limit a swap or a token payment is signed with, in sun: from its last
// test run, and never above the "Max Fee" the user confirmed (`maxNetworkFee`,
// in TRX). When it needs more than that, it is not signed: it would run out of
// energy and burn the whole limit.
const getShownFeeLimit = ({energyUsed, energyFee, maxNetworkFee}) => {
  const limit = getTronFeeLimit(energyUsed, energyFee);
  if (maxNetworkFee == null) {
    return limit;
  }
  const shown = Number(TronWeb.toSun(maxNetworkFee));
  if (Number(energyUsed) * Number(energyFee) > shown) {
    throw feeAboveShownError();
  }
  return Math.min(limit, shown);
};

// A transaction the provider built has its own fee limit. One that needs more
// would fail and burn all of it.
const refuseLowSwapFeeLimit = ({energyUsed, energyFee, feeLimit}) => {
  const [needed, limit] = [
    new BigNumber(energyUsed || 0).multipliedBy(energyFee || 0),
    new BigNumber(feeLimit?.toString() || 0),
  ].map(sun => sun.shiftedBy(-6));
  if (needed.gt(limit)) {
    throw new Error(
      `${SWAP_REFUSED_PREFIX} it needs ${needed.toFixed()} TRX for the network fee, but its own limit is ${limit.toFixed()} TRX, so it would fail. Choose another provider.`,
    );
  }
};

// The outcome of a history row. For a failed one Tron names the reason (REVERT,
// OUT_OF_ENERGY, …), which the screens do not know.
const tronRowStatus = transaction => {
  const result = transaction.ret?.[0]?.contractRet;
  return result && result !== 'SUCCESS' ? 'FAILED' : result;
};

// Some token contracts answer "false" instead of failing: the transaction
// succeeds and nothing moves. USDT answers "false" for a good payment too, so
// it counts only when the contract also wrote no event at all. `info`: the
// node's record of the transaction.
const didTokenStay = info =>
  info?.receipt?.result === 'SUCCESS' &&
  !info.log?.length &&
  /^0{64}$/.test(info.contractResult?.[0] ?? '');

const ZERO = new BigNumber(0);

// TRX the network gives back 14 days after "Unstaking", the next one first. It
// is neither in the balance nor in `frozenV2`, until "Withdraw".
const getUnstaking = account =>
  (Array.isArray(account?.unfrozenV2) ? account.unfrozenV2 : [])
    .map(item => ({
      amount: new BigNumber(item?.unfreeze_amount || 0),
      until: item?.unfreeze_expire_time || 0,
    }))
    .filter(({amount}) => amount.gt(ZERO))
    .sort((a, b) => a.until - b.until);

// TRX whose energy or bandwidth goes to other accounts. It is staked and
// votes, but `frozenV2` leaves it out, and it must be taken back before it can
// be unstaked.
const getStakedForOthers = account =>
  new BigNumber(account?.delegated_frozenV2_balance_for_bandwidth || 0).plus(
    account?.account_resource?.delegated_frozenV2_balance_for_energy || 0,
  );

export const TronChain = () => {
  // Only `fullHost` is read: TronWeb derives solidityNode and eventServer
  // from it, so one instance can never straddle two providers. The backend's
  // tron_solidity_node / tron_event_server keys are intentionally ignored.
  const buildTronProviders = () => {
    const premiumUrl = getPremiumRPCUrl('tron');
    return [
      ...(premiumUrl ? [{fullHost: premiumUrl}] : []),
      {fullHost: getRPCUrl('tron_full_host')},
    ];
  };

  // Created on first SDK use so balance-only sessions never load tronweb.
  let defaultTronWebInstance = null;
  const defaultTronWeb = () => {
    if (!defaultTronWebInstance) {
      try {
        defaultTronWebInstance = new TronWeb({
          fullHost: getRPCUrl('tron_full_host'),
        });
      } catch (e) {
        console.error(`error creating tronWeb ${e}`);
        throw e;
      }
    }
    return defaultTronWebInstance;
  };

  const ownAddressOf = privateKey =>
    defaultTronWeb().address.fromPrivateKey(
      removeSubstringFromPrivateKey(privateKey),
    );

  const retryFunc = async (cb, defaultResponse) => {
    const providers = buildTronProviders();
    for (let i = 0; i < providers.length; i++) {
      try {
        return await cb(withRpcSession(new TronWeb(providers[i])));
      } catch (e) {
        console.error(
          'Error for tron provider',
          i,
          serverNameOf(providers[i].fullHost),
          'Errors:',
          e,
        );
        if (
          isSwapBlockingError(e?.message) ||
          e?.userTitle ||
          e?.message?.startsWith(SWAP_REFUSED_PREFIX)
        ) {
          // A swap simulation revert / expired raw_data is deterministic —
          // retrying on the next provider repeats it, and a later provider's
          // transport error would replace the message sendFunds keys on. The
          // same for a refusal written for the user.
          throw e;
        }
        if (i === providers.length - 1) {
          if (defaultResponse !== undefined) {
            return defaultResponse;
          } else {
            throw e;
          }
        }
      }
    }
  };

  // ---- Broadcast idempotency layer -----------------------------------
  // Tron's nonce-equivalent is the txID = sha256(raw_data). raw_data embeds
  // a timestamp + expiration, so re-broadcasting the SAME signed transaction
  // is deduplicated by the network (DUP_TRANSACTION_ERROR), while REBUILDING
  // stamps a new timestamp — a new txID that can land alongside the old one.
  // Everything state-changing below therefore builds and signs exactly once
  // and only ever retries the broadcast of that same payload.

  // True when a node already knows the transaction (mempool or block).
  const isTronTxKnown = async (tronWeb, txid) => {
    try {
      const resp = await tronWeb.fullNode.request(
        'wallet/gettransactionbyid',
        {value: txid},
        'post',
      );
      return !!resp?.raw_data;
    } catch (e) {
      return false;
    }
  };

  // Broadcasts the SAME signed payload across providers. A DUP rejection or
  // a node that already has the txid is success — never a reason to rebuild.
  // One lost answer is enough for "maybe sent": that node may have passed the
  // transaction on, whatever the next one says.
  const broadcastSignedTronTx = async ({signedTx, signedHex, txid}) => {
    const providers = buildTronProviders();
    let refusal = null;
    let lost = null;
    for (let i = 0; i < providers.length; i++) {
      const tronWeb = withRpcSession(new TronWeb(providers[i]));
      try {
        const broadcast = signedHex
          ? await tronWeb.trx.sendHexTransaction(signedHex)
          : await tronWeb.trx.sendRawTransaction(signedTx);
        if (broadcast?.result) {
          return {...broadcast, txid: broadcast?.txid || txid};
        }
        if (broadcast?.code === 'DUP_TRANSACTION_ERROR') {
          // A previous attempt landed; the fixed txID makes this a success.
          return {
            result: true,
            txid: broadcast?.txid || txid,
            duplicated: true,
          };
        }
        let message;
        try {
          message = broadcast?.message
            ? tronWeb.toUtf8(broadcast.message)
            : broadcast?.code || 'Tron broadcast failed';
        } catch (decodeError) {
          // A non-hex message must not replace the real error.
          message = broadcast?.code || 'Tron broadcast failed';
        }
        const error = new Error(message);
        if (!broadcast?.code || TRON_UNCLEAR_CODES.has(broadcast.code)) {
          lost = lost ?? error;
        } else {
          refusal = error;
        }
      } catch (e) {
        console.error('Error broadcasting tron tx on provider', i, e);
        if (isTronHttpRefusal(e)) {
          refusal = e;
        } else {
          lost = lost ?? e;
        }
      }
      // The response failed or was ambiguous (e.g. a lost HTTP response
      // after the node accepted the tx) — check whether it actually reached
      // the network before trying the next provider.
      if (txid && (await isTronTxKnown(tronWeb, txid))) {
        return {result: true, txid};
      }
    }
    if (lost) {
      throw markMaybeSent(lost, txid);
    }
    throw refusal ?? new Error('Failed to broadcast Tron transaction');
  };

  // Polls for the receipt of a broadcast transaction; transport errors keep
  // polling instead of aborting into any retry path. Stays on the premium
  // provider and only advances to the next one after a failed poll.
  // Reads the full node (wallet/gettransactioninfobyid), which has the receipt
  // once the tx is in a block (~3 s): the same single confirmation
  // EVMChain.approve waits for. trx.getTransactionInfo reads the solidity
  // node, ~19 blocks (~57 s) behind the head, so a 15 x 3 s window ran out on
  // approvals that had already succeeded (DOKWALLET-WALLET-WEB-1E). Returns
  // {} until the tx is in a block; null when no receipt appeared in time.
  const waitForTronReceipt = async (
    txid,
    {retries = 15, interval = 3000} = {},
  ) => {
    const providers = buildTronProviders();
    let providerIndex = 0;
    for (let i = 0; i < retries; i++) {
      await new Promise(resolve => setTimeout(resolve, interval));
      try {
        const tronWeb = withRpcSession(new TronWeb(providers[providerIndex]));
        const info = await tronWeb.trx.getUnconfirmedTransactionInfo(txid);
        if (info?.receipt) {
          return info;
        }
      } catch (e) {
        console.error('Error polling tron receipt', e);
        providerIndex = (providerIndex + 1) % providers.length;
      }
    }
    return null;
  };

  // The account at the latest block (full node `wallet/getaccount`), like
  // TronGrid's default. trx.getAccount reads the solidity node, ~19 blocks
  // (~57 s) behind, so right after a send it still shows the old balance
  // while the transfer already reports success. Cached for 10 s for the
  // estimate's and staking's repeated lookups; balance reads pass `fresh`.
  // The node answers {} for an address that is not on the chain, and leaves
  // the balance out when it is 0. Anything else is no answer.
  const isAccount = json =>
    !!json &&
    typeof json === 'object' &&
    (!!json.address || 'balance' in json || !Object.keys(json).length);
  const getAccount = async ({tronWeb, address, fresh = false}) => {
    if (
      fresh ||
      accountInfo?.address !== tronWeb?.address.toHex(address) ||
      !lastCallTimeStamp ||
      dayjs().diff(dayjs(lastCallTimeStamp), 'seconds') > 10
    ) {
      const answer = await tronWeb.trx.getUnconfirmedAccount(address);
      if (!isAccount(answer)) {
        throw new Error('The account could not be read');
      }
      lastCallTimeStamp = dayjs();
      accountInfo = answer;
    }
    return accountInfo;
  };
  // The node answers {} for an address that is not on the chain. The account
  // of a contract is there, without a create_time.
  const checkNewAccount = async ({tronWeb, address}) =>
    !(await getAccount({tronWeb, address}))?.address;

  // The sender's liquid TRX on chain now, in TRX (frozen/staked TRX excluded,
  // as TransferContract excludes it). undefined when the node cannot say, so
  // the caller keeps clamping to its cached balance.
  const readSpendableBalance = async ({tronWeb, address}) => {
    try {
      const account = await getAccount({tronWeb, address, fresh: true});
      return TronWeb.fromSun(String(account?.balance || 0));
    } catch (e) {
      return undefined;
    }
  };

  const getAccountResourcesData = async (tronWeb, address) => {
    const resp = await tronWeb.trx.getAccountResources(address);
    const {
      freeNetUsed = 0,
      freeNetLimit = 0,
      NetUsed = 0,
      NetLimit = 0,
      EnergyLimit = 0,
      EnergyUsed = 0,
      tronPowerUsed: totalVotes = 0,
      tronPowerLimit: totalVotesUsed = 0,
    } = resp || {};
    const availableVotes = totalVotes - totalVotesUsed;
    const freeBandwidth = freeNetLimit - freeNetUsed;
    const stakeBandwidth = NetLimit - NetUsed;
    const energy = EnergyLimit - EnergyUsed;
    return {
      energy,
      bandwidth: Math.max(freeBandwidth, stakeBandwidth),
      stakeBandwidth,
      totalVotes,
      availableVotes,
    };
  };

  const calculateBandwidth = (
    txData,
    availableBandwidth,
    transactionFee,
    isExtraFees,
  ) => {
    const DATA_HEX_PROTOBUF_EXTRA = 3;
    const MAX_RESULT_SIZE_IN_TX = 64;
    const A_SIGNATURE = 67;
    const EXTRA_FEES = isExtraFees ? 20 : 0;
    let len =
      txData.raw_data_hex.length / 2 +
      DATA_HEX_PROTOBUF_EXTRA +
      MAX_RESULT_SIZE_IN_TX +
      EXTRA_FEES;
    const signatureListSize = txData.signature.length;
    for (let i = 0; i < signatureListSize; i++) {
      len += A_SIGNATURE;
    }
    const neededBandwidth = len;
    const additionalBandwidth = availableBandwidth - neededBandwidth;
    if (additionalBandwidth < 0) {
      return Math.abs(neededBandwidth * transactionFee);
    }
    return 0;
  };

  const addUpdateData = (tronWeb, txn, memo) => {
    if (!memo) {
      return txn;
    }
    return tronWeb.transactionBuilder.addUpdateData(
      txn,
      // eslint-disable-next-line no-undef
      Buffer.from(memo, 'utf8').toString('hex'),
      'hex',
    );
  };

  const createTransactionForFees = async (
    tronWeb,
    fromAddress,
    toAddress,
    amount,
    privateKey,
    memo,
  ) => {
    const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
    const transaction = await tronWeb.transactionBuilder.sendTrx(
      toAddress,
      amount,
      fromAddress,
    );
    const nexTxn = await addUpdateData(tronWeb, transaction, memo);
    return tronWeb.trx.sign(nexTxn, updatePrivateKey);
  };

  const createStakingTransactionFreezeBalance = async (
    tronWeb,
    fromAddress,
    amount,
    privateKey,
    resourceType,
  ) => {
    const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
    const transaction = await tronWeb.transactionBuilder.freezeBalanceV2(
      amount,
      resourceType,
      fromAddress,
    );
    return tronWeb.trx.sign(transaction, updatePrivateKey);
  };

  const createStakingTransactionUnFreezeBalance = async (
    tronWeb,
    fromAddress,
    amount,
    privateKey,
    resourceType,
  ) => {
    const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
    const transaction = await tronWeb.transactionBuilder.unfreezeBalanceV2(
      amount,
      resourceType,
      fromAddress,
    );
    return tronWeb.trx.sign(transaction, updatePrivateKey);
  };

  const createStakingTransactionForVote = async (
    tronWeb,
    fromAddress,
    privateKey,
    selectedVotes,
  ) => {
    const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
    const transaction = await tronWeb.transactionBuilder.vote(
      {...selectedVotes},
      fromAddress,
    );
    return tronWeb.trx.sign(transaction, updatePrivateKey);
  };

  const createStakingTransactionForWithdraw = async (
    tronWeb,
    fromAddress,
    privateKey,
  ) => {
    const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
    const transaction = await tronWeb.transactionBuilder.withdrawExpireUnfreeze(
      fromAddress,
    );
    return tronWeb.trx.sign(transaction, updatePrivateKey);
  };
  const createStakingTransactionForRewards = async (
    tronWeb,
    fromAddress,
    privateKey,
  ) => {
    const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
    const transaction = await tronWeb.transactionBuilder.withdrawBlockRewards(
      fromAddress,
    );
    return tronWeb.trx.sign(transaction, updatePrivateKey);
  };

  // Simulates a swap's TriggerSmartContract before anything is signed. A
  // revert here means the broadcast tx would revert too and burn the fee —
  // on a provider-built swap that's almost always an expired quote (the
  // route's minOut/deadline died while the TRC20 approval was confirming).
  const simulateTronSwapOrThrow = async (
    tronWeb,
    {owner_address, contract_address, data, call_value},
  ) => {
    const resp = await tronWeb.fullNode.request(
      'wallet/triggerconstantcontract',
      {
        owner_address,
        contract_address,
        data,
        call_value: call_value || 0,
      },
      'post',
    );
    const reverted =
      resp?.result?.result !== true ||
      resp?.transaction?.ret?.[0]?.ret === 'FAILED' ||
      Boolean(resp?.result?.message);
    if (reverted) {
      const message = resp?.result?.message
        ? tronWeb.toUtf8(resp.result.message)
        : resp?.transaction?.ret?.[0]?.ret || 'simulation not successful';
      console.error('Tron swap simulation reverted', message);
      throw new Error(SWAP_QUOTE_EXPIRED_ERROR);
    }
    return resp;
  };

  const getChainData = async tronWeb => {
    const chainParams = await tronWeb.trx.getChainParameters();
    const accountCreationFee =
      chainParams.find(item => item?.key === 'getCreateAccountFee')?.value ||
      100000;
    const newAccountFee =
      chainParams.find(
        item => item?.key === 'getCreateNewAccountFeeInSystemContract',
      )?.value || 100000;
    const transactionFee =
      chainParams.find(item => item?.key === 'getTransactionFee').value || 1000;
    const energyFee =
      chainParams.find(item => item?.key === 'getEnergyFee').value || 420;
    const memoFee =
      chainParams.find(item => item?.key === 'getMemoFee').value || 1000000;
    return {
      accountCreationFee,
      newAccountFee,
      transactionFee,
      energyFee,
      memoFee,
    };
  };

  // The fee limit for one token call, from a simulation of that same call.
  // One call after the other, so a failure of either is caught here and
  // leaves no pending promise behind. A simulation that says the call fails
  // stops it; only when no node answers does the shown limit apply, or the
  // old one.
  const simulateFeeLimit = async (
    tronWeb,
    contract,
    selector,
    params,
    from,
    maxNetworkFee,
  ) => {
    const unknownNeed = () =>
      getShownFeeLimit({energyUsed: 0, energyFee: 0, maxNetworkFee});
    let simulated;
    try {
      simulated = await testTronTokenCall(
        tronWeb,
        contract,
        selector,
        params,
        from,
      );
    } catch (e) {
      if (isNoNodeAnswer(e)) {
        return unknownNeed();
      }
      throw e;
    }
    let energyFee;
    try {
      ({energyFee} = await getChainData(tronWeb));
    } catch (e) {
      return unknownNeed();
    }
    return getShownFeeLimit({
      energyUsed: simulated?.energy_used,
      energyFee,
      maxNetworkFee,
    });
  };

  // In hex, the network's prefix 41 and then the 20 bytes of the account.
  const isZeroAddress = ({address}) =>
    /^(0x)?410{40}$/i.test(defaultTronWeb().address.toHex(address));

  return {
    getIconName: async () => {
      return 'TRX';
    },
    isValidAddress: ({address}) => {
      return defaultTronWeb().isAddress(address) && !isZeroAddress({address});
    },
    isZeroAddress,
    // Tron takes an address in base58 and in hex.
    isSameAddress: (first, second) => {
      try {
        const [a, b] = [first, second].map(address =>
          defaultTronWeb().address.toHex(address).toLowerCase(),
        );
        return a === b;
      } catch (e) {
        return false;
      }
    },
    isValidPrivateKey: ({privateKey}) => {
      try {
        // The library makes an address of a key with characters missing too.
        if (!/^(0x)?[0-9a-f]{64}$/i.test(privateKey)) {
          return false;
        }
        const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
        const address = defaultTronWeb().address.toHex(
          defaultTronWeb().address.fromPrivateKey(updatePrivateKey),
        );
        return !!address;
      } catch (e) {
        return false;
      }
    },

    createWalletByPrivateKey: ({privateKey}) => {
      const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
      const address = defaultTronWeb().address.toHex(
        defaultTronWeb().address.fromPrivateKey(updatePrivateKey),
      );
      return {
        // As it was given: the wallet compares it with its own copy.
        privateKey: privateKey.replace(/^0x/i, ''),
        address: defaultTronWeb().address.fromHex(address),
      };
    },
    // Read-only preview of a WalletConnect transaction (display only). A
    // contract call runs through triggerconstantcontract, which answers its
    // logs, the TRX contracts send back (internal_transactions) and the
    // energy; a TRX or TRC-10 send needs no node ({}); other types answer
    // null. An answer without a result counts as a node failure; throws when
    // every node failed.
    simulateWalletConnectTransaction: async ({transaction}) => {
      const contracts = transaction?.raw_data?.contract;
      const contract =
        Array.isArray(contracts) && contracts.length === 1
          ? contracts[0]
          : null;
      if (
        contract?.type === 'TransferContract' ||
        contract?.type === 'TransferAssetContract'
      ) {
        return {};
      }
      if (contract?.type !== 'TriggerSmartContract') {
        return null;
      }
      const value = contract.parameter?.value || {};
      return retryFunc(async tronWeb => {
        const answer = await tronWeb.fullNode.request(
          'wallet/triggerconstantcontract',
          {
            owner_address: value.owner_address,
            contract_address: value.contract_address,
            data: value.data,
            call_value: value.call_value || 0,
            // TRC-10 tokens the call carries: simulated with them, and the
            // parser counts them leaving.
            ...(value.call_token_value
              ? {
                  call_token_value: value.call_token_value,
                  token_id: value.token_id,
                }
              : {}),
            visible: transaction.visible === true,
          },
          'post',
        );
        if (!answer?.result) {
          throw new Error(
            answer?.Error || 'triggerconstantcontract answer without a result',
          );
        }
        return answer;
      });
    },
    // The exact TRX a WalletConnect transaction burns and whether the
    // account can pay it (helper/tronNetworkFee has the rules). Reads the
    // chain prices, the account's resources and balance, and for a contract
    // call the node's energy for it and the contract's energy sharing (its
    // creator's staked energy); for a TRX or TRC-10 send whether the
    // receiver exists. Null for a transaction it cannot price (another type,
    // no raw data); throws when every node failed.
    estimateWalletConnectFee: async ({transaction}) => {
      const contracts = transaction?.raw_data?.contract;
      const contract =
        Array.isArray(contracts) && contracts.length === 1
          ? contracts[0]
          : null;
      const type = contract?.type;
      const bytes = tronTxBandwidthBytes(transaction);
      if (!TRON_FEE_TYPES.includes(type) || !bytes) {
        return null;
      }
      const value = contract.parameter?.value || {};
      const visible = transaction.visible === true;
      const owner = value.owner_address;
      return retryFunc(async tronWeb => {
        const isCall = type === 'TriggerSmartContract';
        const [params, resources, account] = await Promise.all([
          getChainData(tronWeb),
          tronWeb.trx.getAccountResources(owner),
          getAccount({tronWeb, address: owner, fresh: true}),
        ]);
        const input = {
          type,
          bytes,
          freeBandwidth:
            (resources?.freeNetLimit || 0) - (resources?.freeNetUsed || 0),
          stakedBandwidth:
            (resources?.NetLimit || 0) - (resources?.NetUsed || 0),
          bandwidthPriceSun: params.transactionFee,
          memoFeeSun: transaction.raw_data.data ? params.memoFee : 0,
          balanceSun: account?.balance || 0,
        };
        if (isCall) {
          const [answer, deployed] = await Promise.all([
            tronWeb.fullNode.request(
              'wallet/triggerconstantcontract',
              {
                owner_address: owner,
                contract_address: value.contract_address,
                data: value.data,
                call_value: value.call_value || 0,
                ...(value.call_token_value
                  ? {
                      call_token_value: value.call_token_value,
                      token_id: value.token_id,
                    }
                  : {}),
                visible,
              },
              'post',
            ),
            tronWeb.fullNode.request(
              'wallet/getcontract',
              {value: value.contract_address, visible},
              'post',
            ),
          ]);
          if (!answer?.result) {
            throw new Error(
              answer?.Error ||
                'triggerconstantcontract answer without a result',
            );
          }
          // The chain omits a zero percent: the creator then pays all it can.
          const userPercent = Number(
            deployed?.consume_user_resource_percent ?? 0,
          );
          const creator = deployed?.origin_address;
          const sharesEnergy =
            !!creator &&
            userPercent < 100 &&
            tronWeb.address.toHex(creator) !== tronWeb.address.toHex(owner);
          let creatorEnergy = 0;
          if (sharesEnergy) {
            const creatorResources = await tronWeb.trx.getAccountResources(
              creator,
            );
            creatorEnergy = Math.min(
              (creatorResources?.EnergyLimit || 0) -
                (creatorResources?.EnergyUsed || 0),
              Number(deployed?.origin_energy_limit || 0),
            );
          }
          Object.assign(input, {
            energyUsed: answer.energy_used,
            stakedEnergy:
              (resources?.EnergyLimit || 0) - (resources?.EnergyUsed || 0),
            energyPriceSun: params.energyFee,
            userPercent: sharesEnergy ? userPercent : 100,
            creatorEnergy,
            sendsSun: value.call_value || 0,
            feeLimitSun: transaction.raw_data.fee_limit || 0,
          });
        } else {
          Object.assign(input, {
            newAccount: await checkNewAccount({
              tronWeb,
              address: value.to_address,
            }),
            newAccountFeeSun: params.newAccountFee,
            createAccountBandwidthFeeSun: params.accountCreationFee,
            sendsSun: type === 'TransferContract' ? value.amount || 0 : 0,
          });
        }
        const fee = computeTronNetworkFee(input);
        return fee ? {type, ...fee} : null;
      });
    },
    // ERC-165 supportsInterface(ERC-721), as on EVM chains: an approval
    // amount is offered for editing only when this is false. A revert means
    // "not an NFT"; when no node answers the contract counts as one.
    isNftContract: async ({contractAddress}) =>
      retryFunc(async tronWeb => {
        const answer = await tronWeb.fullNode.request(
          'wallet/triggerconstantcontract',
          {
            owner_address: contractAddress,
            contract_address: contractAddress,
            data: SUPPORTS_ERC721_DATA,
            visible: true,
          },
          'post',
        );
        if (answer?.result?.result !== true) {
          throw new Error(
            answer?.result?.message || 'supportsInterface could not be read',
          );
        }
        if (answer?.transaction?.ret?.[0]?.ret === 'REVERT') {
          return false;
        }
        return /^0{63}1$/.test(String(answer?.constant_result?.[0]));
      }, true),
    getContract: async ({contractAddress}) =>
      retryFunc(async tronWeb => {
        try {
          tronWeb.setAddress(contractAddress);
          let contract = await tronWeb.contract().at(contractAddress);
          let name = '';
          let decimals = '';
          let symbol = '';
          if (!contract?.name) {
            contract = tronWeb.contract(trc20Abi, contractAddress);
          }
          if (contract?.name) {
            name = await contract.name().call();
            decimals = await contract.decimals().call();
            symbol = await contract.symbol().call();
          }
          return {
            name,
            symbol,
            decimals,
          };
        } catch (e) {
          console.error(`error getting contract ${e}`);
          throw e;
        }
      }, {}),
    getBalance: async ({address}) =>
      retryFunc(async tronWeb => {
        try {
          const json = await getAccount({tronWeb, address, fresh: true});
          return requireAmount(json.balance ?? 0);
        } catch (e) {
          console.error('error in get balance from tron', e);
          throw e;
        }
      }),
    getStakingBalance: async ({address}) =>
      retryFunc(async tronWeb => {
        try {
          // Fresh, like the balance it is added to.
          const json = await getAccount({tronWeb, address, fresh: true});
          const stakeAmounts = Array.isArray(json?.frozenV2)
            ? json?.frozenV2
            : [];
          const totals = stakeAmounts.reduce(
            (acc, {amount, type}) => {
              const amountBN = new BigNumber(amount || 0);
              acc.totalStakeBalance = acc.totalStakeBalance.plus(amountBN);
              if (type === 'ENERGY') {
                acc.totalEnergyBalance = acc.totalEnergyBalance.plus(amountBN);
              } else {
                acc.totalBandwidthBalance =
                  acc.totalBandwidthBalance.plus(amountBN);
              }
              return acc;
            },
            {
              totalStakeBalance: new BigNumber(0),
              totalBandwidthBalance: new BigNumber(0),
              totalEnergyBalance: new BigNumber(0),
            },
          );
          return {
            stakingBalance: totals.totalStakeBalance
              .plus(getStakedForOthers(json))
              .toFixed(),
            unstakingBalance: getUnstaking(json)
              .reduce((total, {amount}) => total.plus(amount), ZERO)
              .toFixed(),
            energyBalance: totals?.totalEnergyBalance?.toString() || '0',
            bandwidthBalance: totals?.totalBandwidthBalance?.toString() || '0',
          };
        } catch (e) {
          console.error('error in get balance from tron', e);
          throw e;
        }
      }),
    getStaking: async ({address}) =>
      retryFunc(async tronWeb => {
        try {
          // Only for the names: the votes are on the account itself.
          const [resp, json] = await Promise.all([
            TronScan.getAllValidators(),
            getAccount({tronWeb, address}),
          ]);
          const data = Array.isArray(resp?.data) ? resp.data : [];
          const availableValidators = Array.isArray(json?.votes)
            ? json?.votes.map(item => {
                return {
                  ...item,
                  vote_address: TronWeb.address.fromHex(item?.vote_address),
                };
              })
            : [];
          return availableValidators.map(validator => {
            const foundValidator = data.find(
              item => item.address === validator.vote_address,
            );
            return {
              staking_address: address,
              amount:
                convertToSmallAmount(validator?.vote_count?.toString(), 6) ||
                '0',
              validator_address: validator?.vote_address,
              owner_address: address,
              validatorInfo: {
                name: foundValidator?.name || validator?.vote_address,
                website: foundValidator?.url,
                image: null,
              },
            };
          });
        } catch (e) {
          console.error('Error in get staking in tron', e);
          throw e;
        }
      }),
    getEstimateFeeForToken: async ({
      fromAddress,
      toAddress,
      contractAddress,
      amount,
      decimals,
      privateKey,
      memo,
    }) =>
      retryFunc(async tronWeb => {
        try {
          const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);

          const {transactionFee, energyFee, memoFee} = await getChainData(
            tronWeb,
          );
          const sunAmount = convertToSmallAmount(amount, decimals);
          const {bandwidth: availableBandwidth, energy: currentAccountEnergy} =
            await getAccountResourcesData(tronWeb, fromAddress);
          const toAddressHex = tronWeb.address.toHex(toAddress);
          let typesValues = [
            {type: 'address', value: toAddressHex},
            {type: 'uint256', value: sunAmount},
          ];
          const tx = await testTronTokenCall(
            tronWeb,
            tronWeb.address.toHex(contractAddress),
            'transfer(address,uint256)',
            typesValues,
            tronWeb.address.toHex(fromAddress),
          );
          const nexTxn = await addUpdateData(tronWeb, tx?.transaction, memo);
          const txData = await tronWeb.trx.sign(nexTxn, updatePrivateKey);

          let totalFee = calculateBandwidth(
            txData,
            availableBandwidth,
            transactionFee,
            true,
          );
          if (memo) {
            totalFee += memoFee;
          }
          const energyUsed = tx?.energy_used;
          const energyRequired = currentAccountEnergy - energyUsed;

          const energyRequireTrx =
            energyRequired < 0
              ? Number(Math.abs(energyRequired)) * energyFee
              : 0;
          totalFee += energyRequireTrx;
          return {
            fee: tronWeb.fromSun(totalFee?.toString()),
            // The most the send may burn (its fee limit), shown as "Max Fee".
            maxFee: tronWeb.fromSun(
              getTronFeeLimit(energyUsed, energyFee).toString(),
            ),
            gasFee: null,
            estimateGas: null,
          };
        } catch (e) {
          console.error('error in get token fees', e);
          throw e;
        }
      }),
    // What the token itself takes on a transfer, as on Ethereum networks. Tron
    // nodes run one call only, so it is read from the transfer events of a
    // test run: what arrives at the receiver, against the amount or, when more
    // leaves the wallet, that. Null without an event for the receiver.
    getTokenTransferFee: async ({
      from,
      to,
      contractAddress,
      amount,
      decimal,
    }) => {
      let timer;
      try {
        const decimals = Number(decimal ?? Number.NaN);
        const value = BigInt(convertToSmallAmount(amount, decimals));
        if (value <= 0n || from === to) {
          return null;
        }
        const answer = await Promise.race([
          retryFunc(tronWeb =>
            testTronTokenCall(
              tronWeb,
              tronWeb.address.toHex(contractAddress),
              'transfer(address,uint256)',
              [
                {type: 'address', value: tronWeb.address.toHex(to)},
                {type: 'uint256', value: value.toString()},
              ],
              tronWeb.address.toHex(from),
            ),
          ),
          new Promise(resolve => {
            timer = setTimeout(() => resolve(null), TOKEN_FEE_CHECK_MS);
          }),
        ]);
        // A contract can be written in hex, too.
        const contract = toTronAddress(contractAddress);
        const changeOf = account =>
          BigInt(
            parseTronSimulation(answer, {account}).changes.find(
              ({asset}) =>
                asset.type === 'trc20' && asset.contract === contract,
            )?.delta ?? 0,
          );
        const received = answer ? changeOf(to) : 0n;
        if (received <= 0n) {
          return null;
        }
        const left = -changeOf(from);
        return toTokenTransferFee({
          left: left > value ? left : value,
          received,
          decimals,
        });
      } catch (e) {
        console.error('Error in getTokenTransferFee for tron', e?.message);
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
    getEstimateFee: async ({
      fromAddress,
      toAddress,
      amount,
      privateKey,
      memo,
    }) =>
      retryFunc(async tronWeb => {
        try {
          const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
          const {accountCreationFee, newAccountFee, transactionFee, memoFee} =
            await getChainData(tronWeb);
          const sunAmount = tronWeb.toSun(amount);
          const isNewAccount = await checkNewAccount({
            tronWeb,
            address: toAddress,
          });
          let totalFee = 0;
          if (isNewAccount) {
            const {stakeBandwidth} = await getAccountResourcesData(
              tronWeb,
              fromAddress,
            );
            totalFee += newAccountFee;
            // Bandwidth from staking pays for this part, the free one does
            // not.
            if (stakeBandwidth < getTransferBytes(memo)) {
              totalFee += accountCreationFee;
            }
            // The memo fee applies whatever the recipient; leaving it out made
            // Max overshoot when sending with a memo to a new account.
            if (memo) {
              totalFee += memoFee;
            }
          } else {
            const {bandwidth: availableBandwidth} =
              await getAccountResourcesData(tronWeb, fromAddress);
            const txData = await createTransactionForFees(
              tronWeb,
              fromAddress,
              toAddress,
              Number(sunAmount),
              updatePrivateKey,
              memo,
            );
            totalFee = calculateBandwidth(
              txData,
              availableBandwidth,
              transactionFee,
            );
            if (memo) {
              totalFee += memoFee;
            }
          }
          return {
            fee: TronWeb.fromSun(totalFee?.toString()),
            gasFee: null,
            estimateGas: null,
            // The cached coin balance can predate a fee the previous
            // transaction burned (a TRC20 send's energy); Max is clamped to
            // this instead (DOKWALLET-WALLET-WEB-1J).
            spendableBalance: await readSpendableBalance({
              tronWeb,
              address: fromAddress,
            }),
          };
        } catch (e) {
          console.error('Error in get estimate fee for tron', e);
          throw e;
        }
      }),
    getEstimateFeeForStaking: async ({
      fromAddress,
      amount,
      privateKey,
      resourceType,
    }) =>
      retryFunc(async tronWeb => {
        try {
          const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
          const {transactionFee} = await getChainData(tronWeb);
          const {bandwidth: availableBandwidth} = await getAccountResourcesData(
            tronWeb,
            fromAddress,
          );
          const sunAmount = tronWeb.toSun(amount);
          const txData = await createStakingTransactionFreezeBalance(
            tronWeb,
            fromAddress,
            Number(sunAmount),
            updatePrivateKey,
            resourceType,
          );
          const totalFee = calculateBandwidth(
            txData,
            availableBandwidth,
            transactionFee,
          );
          return {
            fee: TronWeb.fromSun(totalFee?.toString()),
            gasFee: null,
            estimateGas: null,
          };
        } catch (e) {
          console.error('Error in tron getEstimateFeeForStaking', e);
          throw e;
        }
      }),
    getEstimateFeeForDeactivateStaking: async ({
      fromAddress,
      amount,
      privateKey,
      resourceType,
    }) =>
      retryFunc(async tronWeb => {
        try {
          const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
          const {transactionFee} = await getChainData(tronWeb);
          const {bandwidth: availableBandwidth} = await getAccountResourcesData(
            tronWeb,
            fromAddress,
          );
          const sunAmount = tronWeb.toSun(amount);
          const txData = await createStakingTransactionUnFreezeBalance(
            tronWeb,
            fromAddress,
            Number(sunAmount),
            updatePrivateKey,
            resourceType,
          );
          const totalFee = calculateBandwidth(
            txData,
            availableBandwidth,
            transactionFee,
          );
          return {
            fee: TronWeb.fromSun(totalFee?.toString()),
            gasFee: null,
            estimateGas: null,
          };
        } catch (e) {
          console.error('Error in tron getEstimateFeeForDeactivateStaking', e);
          throw e;
        }
      }),
    estimateFeesForStakeValidators: async ({
      fromAddress,
      privateKey,
      selectedVotes,
    }) =>
      retryFunc(async tronWeb => {
        try {
          const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
          const {transactionFee} = await getChainData(tronWeb);
          const {bandwidth: availableBandwidth} = await getAccountResourcesData(
            tronWeb,
            fromAddress,
          );
          const txData = await createStakingTransactionForVote(
            tronWeb,
            fromAddress,
            updatePrivateKey,
            selectedVotes,
          );
          const totalFee = calculateBandwidth(
            txData,
            availableBandwidth,
            transactionFee,
          );
          return {
            fee: TronWeb.fromSun(totalFee?.toString()),
            gasFee: null,
            estimateGas: null,
          };
        } catch (e) {
          console.error('Error in tron estimateFeesForStakeValidators', e);
          throw e;
        }
      }),
    getEstimateFeeForWithdrawStaking: async ({fromAddress, privateKey}) =>
      retryFunc(async tronWeb => {
        try {
          const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
          const {transactionFee} = await getChainData(tronWeb);
          const {bandwidth: availableBandwidth} = await getAccountResourcesData(
            tronWeb,
            fromAddress,
          );
          const txData = await createStakingTransactionForWithdraw(
            tronWeb,
            fromAddress,
            updatePrivateKey,
          );
          const totalFee = calculateBandwidth(
            txData,
            availableBandwidth,
            transactionFee,
          );
          return {
            fee: TronWeb.fromSun(totalFee?.toString()),
            gasFee: null,
            estimateGas: null,
          };
        } catch (e) {
          console.error('Error in tron estimateFeesForWithdrawStaking', e);
          throw e;
        }
      }),
    getEstimateFeeForStakingRewards: async ({fromAddress, privateKey}) =>
      retryFunc(async tronWeb => {
        try {
          const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
          const {transactionFee} = await getChainData(tronWeb);
          const {bandwidth: availableBandwidth} = await getAccountResourcesData(
            tronWeb,
            fromAddress,
          );
          const txData = await createStakingTransactionForRewards(
            tronWeb,
            fromAddress,
            updatePrivateKey,
          );
          const totalFee = calculateBandwidth(
            txData,
            availableBandwidth,
            transactionFee,
          );
          return {
            fee: TronWeb.fromSun(totalFee?.toString()),
            gasFee: null,
            estimateGas: null,
          };
        } catch (e) {
          console.error('Error in tron getEstimateFeeForStakingRewards', e);
          throw e;
        }
      }),
    getTokenBalance: async ({address, contractAddress}) =>
      retryFunc(async tronWeb => {
        try {
          tronWeb.setAddress(address);
          const contract = tronWeb.contract(trc20Abi, contractAddress);
          const balance = await contract.balanceOf(address).call();
          return balance.toString();
        } catch (e) {
          // No such token on the network: nobody can hold it.
          if (/Smart contract is not exist/i.test(e?.message ?? e)) {
            return '0';
          }
          console.error(`error getting token balance tron ${e}`);
          throw e;
        }
      }),
    getTransactions: async ({address}) =>
      retryFunc(async tronWeb => {
        try {
          const resp = await tronWeb.fullNode.request(
            `v1/accounts/${address}/transactions`,
            // More than the history shows: some rows are taken out of it.
            {limit: 50},
            'get',
          );
          // Anyone can make a TRC-10 token and send it here: it is no TRX, and
          // a row of it would look like a payment of this coin.
          const isShown = ({raw_data}) => {
            const {type, parameter} = raw_data?.contract?.[0] ?? {};
            return (
              type &&
              (type !== 'TransferAssetContract' ||
                tronWeb.address.fromHex(parameter.value.owner_address) ===
                  address)
            );
          };
          const rows = requireHistory(resp?.data).filter(isShown).slice(0, 20);
          return await Promise.all(
            rows.map(async transaction => {
              const contract = transaction.raw_data.contract[0];
              const contractType = contract?.type;
              const raw = contract.parameter.value;
              const fromAddress = tronWeb.address.fromHex(raw.owner_address);
              let amount, transactionType, to, contractAddress;

              if (contractType === 'FreezeBalanceV2Contract') {
                amount = raw?.frozen_balance?.toString();
                transactionType = 'stake';
                to = fromAddress;
              } else if (contractType === 'UnfreezeBalanceV2Contract') {
                amount = raw?.unfreeze_balance?.toString();
                transactionType = 'unstake';
                to = fromAddress;
              } else if (contractType === 'WithdrawExpireUnfreezeContract') {
                const txInfo = await tronWeb.fullNode.request(
                  'wallet/gettransactioninfobyid',
                  {value: transaction.txID},
                  'post',
                );
                amount = txInfo?.withdraw_expire_amount?.toString() ?? '0';
                transactionType = 'withdraw';
                to = fromAddress;
              } else if (contractType === 'WithdrawBalanceContract') {
                const txInfo = await tronWeb.fullNode.request(
                  'wallet/gettransactioninfobyid',
                  {value: transaction.txID},
                  'post',
                );
                amount = txInfo?.withdraw_amount?.toString() ?? '0';
                transactionType = 'withdraw';
                to = fromAddress;
              } else if (contractType === 'TriggerSmartContract') {
                const callData = raw?.data ?? '';
                contractAddress = raw?.contract_address
                  ? tronWeb.address.fromHex(raw.contract_address)
                  : null;
                if (callData.startsWith('a9059cbb') && callData.length >= 136) {
                  // TRC-20 transfer(address,uint256) — decode recipient only;
                  // amount is blanked because token decimal/symbol is unknown here
                  const recipientHex = '41' + callData.slice(32, 72);
                  try {
                    to = tronWeb.address.fromHex(recipientHex);
                  } catch {
                    to = fromAddress;
                  }
                  amount = '';
                } else {
                  amount = '';
                  to = contractAddress ?? fromAddress;
                }
                transactionType = 'smartContract';
              } else if (contractType === 'VoteWitnessContract') {
                amount = '';
                transactionType = 'smartContract';
                to = fromAddress;
              } else {
                // As with a TRC-20: the amount of a TRC-10 is not in TRX.
                const isToken = contractType === 'TransferAssetContract';
                amount = isToken ? '' : raw?.amount?.toString();
                transactionType = isToken ? 'smartContract' : 'regular';
                to = raw.to_address
                  ? tronWeb.address.fromHex(raw.to_address)
                  : fromAddress;
              }

              return {
                amount,
                link: transaction.txID,
                url: getExplorerTxUrl('tron', transaction.txID),
                date: transaction.raw_data.timestamp,
                status: tronRowStatus(transaction),
                from: fromAddress,
                to,
                contractAddress,
                blockNumber: transaction.blockNumber,
                totalCourse: '0',
                transactionType,
              };
            }),
          );
        } catch (e) {
          console.error(`error getting transactions ${e}`);
          throw e;
        }
      }),
    // `coinContract`: the TRC-20 whose page asks; none for the TRX page. A
    // token's page reads only a transfer call to that token's own contract,
    // and the TRX page only TRX amounts; anything else gives no data.
    getTransaction: async ({txHash, contractAddress: coinContract}) =>
      retryFunc(
        async tronWeb => {
          try {
            if (!txHash) return {data: null};
            const [transaction, txInfo, nowBlock] = await Promise.all([
              tronWeb.fullNode.request(
                'wallet/gettransactionbyid',
                {value: txHash},
                'post',
              ),
              tronWeb.fullNode.request(
                'wallet/gettransactioninfobyid',
                {value: txHash},
                'post',
              ),
              tronWeb.fullNode.request('wallet/getnowblock', {}, 'post'),
            ]);
            if (!transaction?.raw_data?.contract?.[0]) return {data: null};
            const contract = transaction.raw_data.contract[0];
            const contractType = contract?.type;
            const raw = contract.parameter.value;
            const fromAddress = tronWeb.address.fromHex(raw.owner_address);
            let amount, toAddress, contractAddress, transactionType;
            let isCoinTokenTransfer = false;

            if (contractType === 'FreezeBalanceV2Contract') {
              amount = raw?.frozen_balance?.toString();
              toAddress = fromAddress;
              transactionType = 'stake';
            } else if (contractType === 'UnfreezeBalanceV2Contract') {
              amount = raw?.unfreeze_balance?.toString();
              toAddress = fromAddress;
              transactionType = 'unstake';
            } else if (contractType === 'WithdrawExpireUnfreezeContract') {
              amount = txInfo?.withdraw_expire_amount?.toString() ?? '0';
              toAddress = fromAddress;
              transactionType = 'withdraw';
            } else if (contractType === 'WithdrawBalanceContract') {
              amount = txInfo?.withdraw_amount?.toString() ?? '0';
              toAddress = fromAddress;
              transactionType = 'withdraw';
            } else if (contractType === 'TriggerSmartContract') {
              const callData = raw?.data ?? '';
              contractAddress = raw?.contract_address
                ? tronWeb.address.fromHex(raw.contract_address)
                : null;
              if (
                coinContract &&
                contractAddress === coinContract &&
                callData.startsWith('a9059cbb') &&
                callData.length >= 136
              ) {
                // TRC-20 transfer(address,uint256)
                // Return raw amount — getSingleTransaction applies parseBalance
                // with the correct token decimal from coinDef
                const recipientHex = '41' + callData.slice(32, 72);
                try {
                  toAddress = tronWeb.address.fromHex(recipientHex);
                } catch {
                  toAddress = null;
                }
                amount = BigInt('0x' + callData.slice(72, 136)).toString();
                isCoinTokenTransfer = true;
              } else {
                amount = '';
                toAddress = contractAddress ?? null;
              }
              transactionType = 'smartContract';
            } else if (contractType === 'VoteWitnessContract') {
              amount = '';
              toAddress = fromAddress;
              transactionType = 'smartContract';
            } else {
              // A TRC-10 transfer's amount is in that token's units, not TRX.
              const isToken = contractType === 'TransferAssetContract';
              amount = isToken ? '' : raw?.amount?.toString();
              toAddress = raw.to_address
                ? tronWeb.address.fromHex(raw.to_address)
                : undefined;
              transactionType = isToken ? 'smartContract' : 'regular';
            }
            if (coinContract && !isCoinTokenTransfer) {
              return {data: null};
            }

            const blockNumber = txInfo?.blockNumber ?? null;
            const latestBlockNumber =
              nowBlock?.block_header?.raw_data?.number ?? null;
            const confirmations =
              blockNumber !== null && latestBlockNumber !== null
                ? Math.max(0, latestBlockNumber - blockNumber)
                : null;
            return {
              data: {
                amount,
                link: txHash,
                url: getExplorerTxUrl('tron', txHash),
                date: transaction.raw_data.timestamp,
                status:
                  isCoinTokenTransfer && didTokenStay(txInfo)
                    ? 'FAILED'
                    : tronRowStatus(transaction),
                fee: txInfo?.fee?.toString() ?? transaction.ret?.[0]?.fee,
                net_fee: txInfo?.receipt?.net_fee ?? transaction.net_fee,
                from: fromAddress,
                to: toAddress,
                contractAddress,
                transactionType,
                blockNumber,
                confirmations,
                totalCourse: '0',
              },
            };
          } catch (e) {
            console.error(`error getting transaction ${e}`);
            throw e;
          }
        },
        {data: null},
      ),
    getStakingInfo: async ({staking, stakingBalance, address}) =>
      retryFunc(async tronWeb => {
        try {
          let totalValue = new BigNumber(0);
          let stakeBalanceBN = stakingBalance
            ? new BigNumber(stakingBalance)
            : new BigNumber(0);
          const tempStaking = Array.isArray(staking) ? staking : [];
          tempStaking.forEach(item => {
            totalValue = totalValue.plus(new BigNumber(item.amount));
          });
          const json = await getAccount({tronWeb, address});
          let rewards = 0;
          const lastWithdrawTime = json?.latest_withdraw_time;
          if (
            !lastWithdrawTime ||
            dayjs().isAfter(dayjs(lastWithdrawTime).add(24, 'hours'))
          ) {
            rewards = await tronWeb.trx.getUnconfirmedReward(address);
          }
          const {count: availableUnfreezeCount} =
            await tronWeb.trx.getAvailableUnfreezeCount(address);
          let totalWithdrawAmount = ZERO;
          // One row per day: the lists tell their rows apart by the label.
          const unstakingByDay = new Map();
          getUnstaking(json).forEach(({amount, until}) => {
            if (dayjs(until).isBefore(dayjs())) {
              totalWithdrawAmount = totalWithdrawAmount.plus(amount);
            } else {
              const day = dayjs(until).format('D MMM YYYY');
              unstakingByDay.set(
                day,
                amount.plus(unstakingByDay.get(day) ?? ZERO),
              );
            }
          });
          const stakedForOthers = getStakedForOthers(json);
          const stakingInfo = [
            {
              label: 'Stake',
              value: `${totalValue.toString()} TRX`,
            },
            {
              label: 'Available Vote',
              value: `${stakeBalanceBN
                .minus(totalValue)
                .integerValue(BigNumber.ROUND_FLOOR)} TRX`,
            },
          ];
          if (stakedForOthers.gt(ZERO)) {
            stakingInfo.push({
              label: 'Staked for others',
              value: `${tronWeb.fromSun(stakedForOthers.toFixed())} TRX`,
            });
          }
          unstakingByDay.forEach((amount, day) => {
            stakingInfo.push({
              label: `Unstaking until ${day}`,
              value: `${tronWeb.fromSun(amount.toFixed())} TRX`,
            });
          });
          if (totalWithdrawAmount.gt(ZERO)) {
            const withdrawTrx = tronWeb.fromSun(
              totalWithdrawAmount?.toString(),
            );
            stakingInfo.push({
              label: 'Withdraw',
              value: `${withdrawTrx} TRX`,
              buttonLabel: 'Withdraw',
              buttonValue: withdrawTrx,
            });
          }
          if (rewards > 0) {
            const rewardTrx = tronWeb.fromSun(rewards?.toString());
            stakingInfo.push({
              label: 'Rewards',
              value: `${rewardTrx} TRX`,
              buttonLabel: 'Claim',
              buttonValue: rewardTrx,
            });
          }
          if (availableUnfreezeCount <= 0) {
            stakingInfo.push({
              type: 'hidden',
              label: 'disabled_unstaking',
              value:
                'Unstaking is currently unavailable because the maximum limit has been reached.',
            });
          }
          return stakingInfo;
        } catch (e) {
          console.error('Error in get tron getStakingInfo', e);
          throw e;
        }
      }),
    getStakingValidators: async ({address}) =>
      retryFunc(async tronWeb => {
        try {
          const resp = await TronScan.getAllValidators();
          const validators = Array.isArray(resp?.data) ? resp.data : [];

          const json = await getAccount({tronWeb, address});
          const availableValidators = Array.isArray(json?.votes)
            ? json?.votes.map(item => {
                return {
                  ...item,
                  vote_address: TronWeb.address.fromHex(item?.vote_address),
                };
              })
            : [];
          // A new vote replaces all old ones, so a vote for somebody who is
          // not (or no longer) in the list is listed too: else it would be
          // left out without a word.
          const votedValidators = availableValidators
            .filter(
              item =>
                !validators.some(({address: it}) => it === item.vote_address),
            )
            .map(item => ({
              address: item.vote_address,
              validatorAddress: item.vote_address,
              name: item.vote_address,
            }));
          const otherValidators = [];
          validators.forEach(validator => {
            const foundValidator = availableValidators.find(
              item => item.vote_address === validator.address,
            );
            const finalObj = {
              ...validator,
              validatorAddress: validator?.address,
              image: validator?.image,
              name: validator?.name,
              apy_estimate: validator?.annualizedRate,
              activated_stake: validator?.votes,
            };
            if (foundValidator) {
              votedValidators.push(finalObj);
            } else {
              otherValidators.push(finalObj);
            }
          });
          const selectedVotes = availableValidators.reduce(
            (obj, item) =>
              Object.assign(obj, {[item.vote_address]: item.vote_count}),
            {},
          );
          return {
            validators: [...votedValidators, ...otherValidators],
            selectedVotes,
            // The user's own votes come from the network, the others from the
            // explorer: without its answer the list is not complete.
            isIncomplete: !validators.length,
          };
        } catch (e) {
          console.error('Error in get tron getStakingValidators', e);
          throw e;
        }
      }, []),

    getTokenTransactions: async ({address, contractAddress}) =>
      retryFunc(async tronWeb => {
        try {
          const res = await tronWeb.fullNode.request(
            `v1/accounts/${address}/transactions/trc20`,
            {limit: 50, contract_address: contractAddress},
            'get',
          );
          // An approval moves nothing, and transfers of 0 can be made in the
          // name of any address: they only put a look-alike address into the
          // history, for the user to copy.
          const data = requireHistory(res?.data).filter(
            ({type, value}) => type !== 'Approval' && !/^0*$/.test(value ?? ''),
          );
          return data.slice(0, 20).map(transaction => {
            const raw = transaction.value;
            const fromAddress = transaction?.from;
            return {
              amount: raw?.toString(),
              link: transaction.transaction_id,
              url: getExplorerTxUrl('tron', transaction.transaction_id),
              status: 'SUCCESS',
              date: transaction?.block_timestamp, //new Date(transaction.raw_data.timestamp),
              from: fromAddress,
              to: transaction?.to,
              totalCourse: '0$',
            };
          });
        } catch (e) {
          console.error(`error getting getTokenTransactions ${e}`);
          throw e;
        }
      }),
    send: async ({to, from, amount, memo, privateKey}) => {
      const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
      // Build via read-retry; nothing broadcast yet, so replays are harmless.
      const nexTxn = await retryFunc(async tronWeb => {
        const transaction = await tronWeb.transactionBuilder.sendTrx(
          to,
          tronWeb.toSun(amount), // 10 TRX, for example.
          from,
        );
        return await addUpdateData(tronWeb, transaction, memo);
      });
      // Sign ONCE (offline) — the txID is now fixed; only the broadcast
      // retries, so a transient error can never double-send.
      const signer = new TronWeb(buildTronProviders()[0]);
      const signedTransaction = await signer.trx.sign(nexTxn, updatePrivateKey);
      return await broadcastSignedTronTx({
        signedTx: signedTransaction,
        txid: signedTransaction?.txID,
      });
    },
    sendToken: async ({
      contractAddress,
      to,
      from,
      amount,
      privateKey,
      decimal,
      memo,
      maxNetworkFee,
    }) => {
      const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
      // The amount is scaled by the decimals the wallet shows the token with.
      // Other decimals on the network would make the same number mean a
      // different amount, so the send stops.
      const onChainDecimals = await retryFunc(async tronWeb => {
        tronWeb.setAddress(from);
        return tronWeb.contract(trc20Abi, contractAddress).decimals().call();
      });
      const hasDecimals =
        isValidDecimals(decimal) && isValidDecimals(onChainDecimals);
      if (!hasDecimals || Number(decimal) !== Number(onChainDecimals)) {
        throw notSentError(TOKEN_DECIMALS_CHANGED_MESSAGE);
      }
      // Build via read-retry; nothing broadcast yet, so replays are harmless.
      const nexTxn = await retryFunc(async tronWeb => {
        const params = [
          {
            type: 'address',
            value: to,
          },
          {
            type: 'uint256',
            value: convertToSmallAmount(amount, Number(decimal)),
          },
        ];
        const fromHex = tronWeb.address.toHex(from);
        const options = {
          feeLimit: await simulateFeeLimit(
            tronWeb,
            contractAddress,
            'transfer(address,uint256)',
            params,
            fromHex,
            maxNetworkFee,
          ),
          callValue: 0,
        };
        const tx = await tronWeb.transactionBuilder.triggerSmartContract(
          contractAddress,
          'transfer(address,uint256)',
          options,
          params,
          fromHex,
        );
        return await addUpdateData(tronWeb, tx.transaction, memo);
      });
      // Sign ONCE (offline) — txID fixed; only the broadcast retries.
      const signer = new TronWeb(buildTronProviders()[0]);
      const signedTx = await signer.trx.sign(nexTxn, updatePrivateKey);
      const broadcast = await broadcastSignedTronTx({
        signedTx,
        txid: signedTx?.txID,
      });
      return {...broadcast, isToken: true};
    },
    // ── DEX swap support (LI.FI / Relay) ─────────────────────────────
    // TRC20 allowance read for the swap-approval flow. Return shape mirrors
    // EVMChain.readAllowance. Tron USDT has no Ethereum-USDT-style
    // "reset to zero first" guard, so needsReset is always false.
    readAllowance: async ({
      from,
      spenderAddress,
      contractAddress,
      amountInWei,
    }) =>
      retryFunc(async tronWeb => {
        const tx = await tronWeb.transactionBuilder.triggerConstantContract(
          tronWeb.address.toHex(contractAddress),
          'allowance(address,address)',
          {},
          [
            {type: 'address', value: tronWeb.address.toHex(from)},
            {type: 'address', value: tronWeb.address.toHex(spenderAddress)},
          ],
          tronWeb.address.toHex(from),
        );
        const rawResult = tx?.constant_result?.[0];
        const allowance = rawResult ? BigInt('0x' + rawResult) : 0n;
        const required = BigInt(amountInWei?.toString() || '0');
        return {
          allowance,
          required,
          isApproved: allowance >= required,
          needsReset: false,
        };
      }),
    // TRC20 approve for the swap spender. Waits for on-chain confirmation
    // like EVMChain.approve so the subsequent swap never races the approval.
    // Build/sign happen exactly once — the old shape ran the whole method
    // inside retryFunc, so a receipt failure or a transport error AFTER the
    // broadcast rebuilt a fresh transaction (new timestamp → new txID) and
    // re-approved on the next provider.
    approve: async ({
      spenderAddress,
      contractAddress,
      amountInWei,
      allowance,
      from,
      privateKey,
    }) => {
      const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
      const required = BigInt(amountInWei?.toString() || '0');
      if (allowance != null && BigInt(allowance.toString()) >= required) {
        return {confirmTransaction: null, alreadyApproved: true};
      }
      // Build via read-retry; nothing broadcast yet, so replays are harmless.
      const tx = await retryFunc(async tronWeb => {
        const contractHex = tronWeb.address.toHex(contractAddress);
        const params = [
          {type: 'address', value: tronWeb.address.toHex(spenderAddress)},
          {type: 'uint256', value: required.toString()},
        ];
        const fromHex = tronWeb.address.toHex(from);
        const feeLimit = await simulateFeeLimit(
          tronWeb,
          contractHex,
          'approve(address,uint256)',
          params,
          fromHex,
        );
        return tronWeb.transactionBuilder.triggerSmartContract(
          contractHex,
          'approve(address,uint256)',
          {feeLimit, callValue: 0},
          params,
          fromHex,
        );
      });
      // Sign ONCE (offline) — txID fixed; only the broadcast retries.
      const signer = new TronWeb(buildTronProviders()[0]);
      const signedTx = await signer.trx.sign(tx.transaction, updatePrivateKey);
      const txid = signedTx?.txID;
      const broadcast = await broadcastSignedTronTx({signedTx, txid});
      const info = await waitForTronReceipt(txid);
      if (!info?.receipt) {
        // No receipt within the polling window — the approval is
        // unconfirmed, and returning success would let the swap race an
        // approval that may never land. It may also still arrive.
        throw markMaybeSent(
          new Error('Tron approve was not confirmed on-chain'),
          txid,
        );
      }
      if (info.receipt.result && info.receipt.result !== 'SUCCESS') {
        // The approval landed and failed on-chain — retrying or rebuilding
        // would only burn more fees; surface it as a terminal failure.
        throw new Error(`Tron approve failed: ${info.receipt.result}`);
      }
      return {confirmTransaction: broadcast, transaction1: broadcast};
    },
    getEstimateFeForAllowanceApprove: async ({
      from,
      contractAddress,
      spenderAddress,
      amountInWei,
      privateKey,
      allowance,
    }) =>
      retryFunc(async tronWeb => {
        const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
        const {transactionFee, energyFee} = await getChainData(tronWeb);
        const {bandwidth: availableBandwidth, energy: currentAccountEnergy} =
          await getAccountResourcesData(tronWeb, from);
        const tx = await testTronTokenCall(
          tronWeb,
          tronWeb.address.toHex(contractAddress),
          'approve(address,uint256)',
          [
            {type: 'address', value: tronWeb.address.toHex(spenderAddress)},
            {
              type: 'uint256',
              value: BigInt(amountInWei?.toString() || '0').toString(),
            },
          ],
          tronWeb.address.toHex(from),
        );
        const txData = await tronWeb.trx.sign(tx.transaction, updatePrivateKey);
        let totalFee = calculateBandwidth(
          txData,
          availableBandwidth,
          transactionFee,
          true,
        );
        const energyUsed = tx?.energy_used || 0;
        const energyRequired = currentAccountEnergy - energyUsed;
        if (energyRequired < 0) {
          totalFee += Math.abs(energyRequired) * energyFee;
        }
        const feeTrx = tronWeb.fromSun(totalFee?.toString());
        // No fee knobs on Tron — null gas fields tell the approval sheet to
        // hide the advanced-fees controls.
        return {
          fee: feeTrx,
          transactionFee: feeTrx,
          allowance,
          gasFee: null,
          estimateGas: null,
          nonce: null,
          feesOptions: null,
        };
      }),
    // Executes a provider-built DEX swap. Two payload shapes (see backend
    // adapters): Relay sends the exact /wallet/triggersmartcontract body
    // ({parameter, type}); LI.FI sends a pre-built protobuf raw_data as
    // '0x' hex, whose txID is sha256(raw_data).
    //
    // Idempotency contract: the transaction is built and signed exactly
    // once (fixing its txID), then only the broadcast of that same payload
    // retries across providers — the old shape ran everything inside
    // retryFunc, so a transient error after the node accepted the tx
    // rebuilt the Relay transaction with a fresh timestamp (new txID) and
    // could execute the swap twice.
    swap: async ({
      swapData,
      from,
      privateKey,
      amount,
      contractAddress,
      decimal,
      maxNetworkFee,
      payout,
    }) => {
      const decoded = refuseUnsafeTronSwap({
        swapData,
        from,
        amount,
        contractAddress,
        decimal,
      });
      const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
      if (swapData?.type === 'TriggerSmartContract' && swapData?.parameter) {
        const parameter = swapData.parameter;
        // Build via read-retry (simulate + node-side build); nothing has
        // been broadcast yet, so replays here are harmless.
        const {transaction, simulation, feeLimit} = await retryFunc(
          async tronWeb => {
            const simulated = await simulateTronSwapOrThrow(tronWeb, parameter);
            const {energyFee} = await getChainData(tronWeb);
            const limit = getShownFeeLimit({
              energyUsed: simulated.energy_used,
              energyFee,
              maxNetworkFee,
            });
            const resp = await tronWeb.fullNode.request(
              'wallet/triggersmartcontract',
              {
                owner_address: parameter.owner_address,
                contract_address: parameter.contract_address,
                data: parameter.data,
                call_value: parameter.call_value || 0,
                fee_limit: limit,
              },
              'post',
            );
            if (!resp?.transaction) {
              const message = resp?.result?.message
                ? tronWeb.toUtf8(resp.result.message)
                : 'Tron swap transaction build failed';
              throw new Error(message);
            }
            return {
              transaction: resp.transaction,
              simulation: simulated,
              feeLimit: limit,
            };
          },
        );
        // No `payout` check below: Relay takes the coins here and pays the
        // bought ones in a transaction of its own.
        // The node's answer is what gets signed (trx.sign checks raw_data
        // against raw_data_hex and the txID): it must be the checked call.
        refuseChangedTronSwap({
          transaction,
          call: parameter,
          feeLimit,
          from,
          amount,
          contractAddress,
          decimal,
        });
        refuseTronSwapSimulation({
          simulation,
          call: parameter,
          from,
          amount,
          contractAddress,
          decimal,
        });
        // Sign ONCE (offline) — txID fixed; only the broadcast retries.
        const signer = new TronWeb(buildTronProviders()[0]);
        const signedTx = await signer.trx.sign(transaction, updatePrivateKey);
        return await broadcastSignedTronTx({
          signedTx,
          txid: signedTx?.txID,
        });
      }
      if (
        typeof swapData?.data === 'string' &&
        swapData.data.startsWith('0x')
      ) {
        // Pre-built protobuf raw_data (LI.FI). trx.sign() can't handle it —
        // its txCheck requires JSON raw_data.contract — so sign the txID
        // directly and broadcast the framed protobuf via wallet/broadcasthex.
        // The txID is sha256(raw_data): deterministic, so this path was
        // always replay-safe on-chain — but a DUP rejection must read as
        // the success it is (broadcastSignedTronTx handles that).
        const rawDataHex = swapData.data.slice(2);
        // Decoded and checked above; a transaction that cannot be decoded
        // was refused there.
        const decodedContractValue = decoded?.contract?.[0]?.parameter?.value;
        // Expiry check + simulation via read-retry; nothing broadcast yet.
        const {simulation, energyFee} = await retryFunc(async tronWeb => {
          const decodedExpiration = decoded?.expiration;
          // The provider baked a hard expiration (~60s) into raw_data; the
          // node rejects anything past it, so fail with the shared error
          // before signing. 5s margin covers broadcast latency.
          if (
            decodedExpiration &&
            Date.now() >= Number(decodedExpiration) - 5000
          ) {
            throw new Error(SWAP_QUOTE_EXPIRED_ERROR);
          }
          if (
            decodedContractValue?.contract_address &&
            decodedContractValue?.data
          ) {
            return {
              simulation: await simulateTronSwapOrThrow(
                tronWeb,
                decodedContractValue,
              ),
              energyFee: (await getChainData(tronWeb)).energyFee,
            };
          }
          return {};
        });
        refuseLowSwapFeeLimit({
          energyUsed: simulation?.energy_used,
          energyFee,
          feeLimit: decoded?.fee_limit,
        });
        refuseTronSwapSimulation({
          simulation,
          call: decodedContractValue,
          from,
          payout,
          amount,
          contractAddress,
          decimal,
        });
        const signer = new TronWeb(buildTronProviders()[0]);
        const txID = sha256('0x' + rawDataHex).slice(2);
        const signature = signer.utils.crypto.ECKeySign(
          signer.utils.code.hexStr2byteArray(txID),
          signer.utils.code.hexStr2byteArray(updatePrivateKey),
        );
        const signedHex = encodeSignedTronTxHex(rawDataHex, signature);
        return await broadcastSignedTronTx({signedHex, txid: txID});
      }
      throw new Error('Unsupported Tron swap payload');
    },
    getEstimateSwapFee: async ({
      swapData,
      fromAddress,
      amount,
      contractAddress,
      decimal,
    }) => {
      // Checked before pricing too, so the screen says why before Confirm.
      const checked = refuseUnsafeTronSwap({
        swapData,
        from: fromAddress,
        amount,
        contractAddress,
        decimal,
      });
      return retryFunc(async tronWeb => {
        const {transactionFee, energyFee} = await getChainData(tronWeb);
        const {bandwidth: availableBandwidth, energy: currentAccountEnergy} =
          await getAccountResourcesData(tronWeb, fromAddress);
        let totalFee = 0;
        // The most the swap may burn: the limit of a transaction the provider
        // built, else the one it will be signed with (`swap`).
        let maxFeeSun = Number(checked?.fee_limit || 0);
        if (swapData?.type === 'TriggerSmartContract' && swapData?.parameter) {
          const parameter = swapData.parameter;
          const resp = await tronWeb.fullNode.request(
            'wallet/triggerconstantcontract',
            {
              owner_address: parameter.owner_address,
              contract_address: parameter.contract_address,
              data: parameter.data,
              call_value: parameter.call_value || 0,
            },
            'post',
          );
          const energyUsed = resp?.energy_used || 0;
          // A run that failed stopped early: its energy says nothing.
          const hasRun =
            resp?.result?.result === true &&
            !resp.result.message &&
            resp?.transaction?.ret?.[0]?.ret !== 'FAILED';
          maxFeeSun = getTronFeeLimit(hasRun ? energyUsed : 0, energyFee);
          const energyRequired = currentAccountEnergy - energyUsed;
          if (energyRequired < 0) {
            totalFee += Math.abs(energyRequired) * energyFee;
          }
          const rawHexLength = resp?.transaction?.raw_data_hex?.length || 1000;
          totalFee += calculateBandwidth(
            {raw_data_hex: ''.padEnd(rawHexLength, '0'), signature: ['']},
            availableBandwidth,
            transactionFee,
            true,
          );
        } else if (typeof swapData?.data === 'string') {
          // Pre-built raw_data (LI.FI): decode the inner TriggerSmartContract
          // and simulate it — the provider's estimatedFee doesn't reflect
          // actual energy consumption and caused on-chain OUT_OF_ENERGY.
          const rawHex = swapData.data.replace(/^0x/, '');
          let simulated = false;
          let energyNeeded = 0;
          try {
            const decoded = tronWeb.utils.deserializeTx.deserializeTransaction(
              'TriggerSmartContract',
              rawHex,
            );
            const value = decoded?.contract?.[0]?.parameter?.value;
            if (value?.contract_address && value?.data) {
              const resp = await tronWeb.fullNode.request(
                'wallet/triggerconstantcontract',
                {
                  owner_address: value.owner_address,
                  contract_address: value.contract_address,
                  data: value.data,
                  call_value: value.call_value || 0,
                },
                'post',
              );
              const energyUsed = resp?.energy_used || 0;
              energyNeeded = energyUsed;
              if (energyUsed > 0) {
                const energyRequired = currentAccountEnergy - energyUsed;
                if (energyRequired < 0) {
                  totalFee += Math.abs(energyRequired) * energyFee;
                }
                simulated = true;
              }
            }
          } catch (e) {
            console.error('Tron swap fee simulation failed', e);
          }
          refuseLowSwapFeeLimit({
            energyUsed: energyNeeded,
            energyFee,
            feeLimit: checked?.fee_limit,
          });
          if (!simulated) {
            // Fallback: provider's own estimate (sun)
            totalFee += Number(swapData.estimatedFee || 0);
          }
          totalFee += calculateBandwidth(
            {raw_data_hex: rawHex, signature: ['']},
            availableBandwidth,
            transactionFee,
            true,
          );
        } else {
          throw new Error('Unsupported Tron swap payload');
        }
        return {
          fee: tronWeb.fromSun(totalFee?.toString()),
          maxFee: tronWeb.fromSun(maxFeeSun.toString()),
          gasFee: null,
          estimateGas: null,
          nonce: null,
        };
      });
    },
    createStaking: async ({from, amount, privateKey, resourceType}) => {
      try {
        const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
        // Build+sign via read-retry (nothing broadcast yet); the signed tx's
        // txID is then fixed and only the broadcast retries.
        const txData = await retryFunc(async tronWeb => {
          const sunAmount = tronWeb.toSun(amount);
          return await createStakingTransactionFreezeBalance(
            tronWeb,
            from,
            Number(sunAmount),
            updatePrivateKey,
            resourceType,
          );
        });
        return await broadcastSignedTronTx({
          signedTx: txData,
          txid: txData?.txID,
        });
      } catch (e) {
        console.error('Error in tron createStaking', e);
        throw e;
      }
    },
    createStakingWithValidator: async ({from, privateKey, selectedVotes}) => {
      try {
        const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
        const txData = await retryFunc(async tronWeb =>
          createStakingTransactionForVote(
            tronWeb,
            from,
            updatePrivateKey,
            selectedVotes,
          ),
        );
        return await broadcastSignedTronTx({
          signedTx: txData,
          txid: txData?.txID,
        });
      } catch (e) {
        console.error('Error in tron createStakingWithValidator', e);
        throw e;
      }
    },
    deactivateStaking: async ({from, amount, privateKey, resourceType}) => {
      try {
        const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
        const txData = await retryFunc(async tronWeb => {
          const sunAmount = tronWeb.toSun(amount);
          return await createStakingTransactionUnFreezeBalance(
            tronWeb,
            from,
            Number(sunAmount),
            updatePrivateKey,
            resourceType,
          );
        });
        return await broadcastSignedTronTx({
          signedTx: txData,
          txid: txData?.txID,
        });
      } catch (e) {
        console.error('Error in tron deactivateStaking', e);
        throw e;
      }
    },
    withdrawStaking: async ({from, privateKey}) => {
      try {
        const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
        const txData = await retryFunc(async tronWeb =>
          createStakingTransactionForWithdraw(tronWeb, from, updatePrivateKey),
        );
        return await broadcastSignedTronTx({
          signedTx: txData,
          txid: txData?.txID,
        });
      } catch (e) {
        console.error('Error in tron withdrawStaking', e);
        throw e;
      }
    },
    stakingRewards: async ({from, privateKey}) => {
      try {
        const updatePrivateKey = removeSubstringFromPrivateKey(privateKey);
        const txData = await retryFunc(async tronWeb =>
          createStakingTransactionForRewards(tronWeb, from, updatePrivateKey),
        );
        return await broadcastSignedTronTx({
          signedTx: txData,
          txid: txData?.txID,
        });
      } catch (e) {
        console.error('Error in tron stakingRewards', e);
        throw e;
      }
    },
    signMessage: async ({signTypeData, privateKey}) =>
      retryFunc(async tronWeb => {
        try {
          // A list of bytes would be signed too, but never shown as text.
          if (typeof signTypeData !== 'string') {
            throw new Error('Invalid tron_signMessage: message must be text');
          }
          const signature = tronWeb.trx.signMessageV2(
            signTypeData,
            removeSubstringFromPrivateKey(privateKey),
          );
          return {signature};
        } catch (e) {
          console.error('Error in sign tron message', e);
          throw e;
        }
      }),
    signRawTransaction: async ({payload, privateKey}) => {
      refuseUnsafeTron(payload?.transactionData, ownAddressOf(privateKey));
      return retryFunc(async tronWeb => {
        try {
          const transactionData = await tronWeb.trx.sign(
            {...payload?.transactionData},
            removeSubstringFromPrivateKey(privateKey),
          );
          return {result: transactionData};
        } catch (e) {
          console.error('Error in sign tron transaction', e);
          throw e;
        }
      });
    },
    sendRawTransaction: async ({payload, privateKey}) => {
      refuseUnsafeTron(payload?.transactionData, ownAddressOf(privateKey));
      try {
        // Signed once: every node gets the same transaction.
        const signer = new TronWeb(buildTronProviders()[0]);
        const signedTx = await signer.trx.sign(
          {...payload?.transactionData},
          removeSubstringFromPrivateKey(privateKey),
        );
        const {txid} = await broadcastSignedTronTx({
          signedTx,
          txid: signedTx?.txID,
        });
        return {result: true, txid};
      } catch (e) {
        console.error('Error in tron signAndSendTransaction', e);
        throw e;
      }
    },

    waitForConfirmation: async ({transaction, interval = 3000, retries = 5}) =>
      retryFunc(async tronWeb => {
        const transactionID = transaction?.txid;
        if (!transactionID) {
          console.error('No transaction id found for tron');
          return null;
        }
        return new Promise((resolve, reject) => {
          let numberOfRetries = 0;
          let timer = setInterval(async () => {
            try {
              numberOfRetries += 1;
              // Done once the tx is in a block (~3 s), read from the same
              // full node as the balance, on web and mobile alike. The
              // solidity node (trx.getTransactionInfo) only answers ~19
              // blocks later.
              const response = await tronWeb.trx.getUnconfirmedTransactionInfo(
                transactionID,
              );
              const result = response?.receipt?.result;
              if (result && result !== 'SUCCESS') {
                // In a block, but the contract call failed (REVERT,
                // OUT_OF_ENERGY, ...).
                clearInterval(timer);
                resolve({status: 'failed', err: result});
              } else if (transaction.isToken && didTokenStay(response)) {
                clearInterval(timer);
                resolve({status: 'failed', message: TOKEN_NOT_MOVED_MESSAGE});
              } else if (response?.id) {
                clearInterval(timer);
                resolve(response);
              } else if (numberOfRetries === retries) {
                clearInterval(timer);
                resolve('pending');
              }
            } catch (e) {
              clearInterval(timer);
              console.error('Error in get tranaction', e);
              reject(e);
            }
          }, interval);
        });
      }),
  };
};
