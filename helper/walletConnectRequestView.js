/*
 * What the WalletConnect request screen shows, built once from what the
 * screen already computes, so mobile and web render the same thing (pure,
 * never throws for the inputs the screens pass).
 *
 *   RequestView = {title, assets, details: {first, more}, calls, warning,
 *                  needsAcknowledgement, blocked, raw, canEditFees,
 *                  networkFee, nativeRate}
 *   networkFee (Tron, an EVM transaction or wallet_sendCalls batch, Solana,
 *     Bitcoin, Aptos, Polkadot, Tezos or TON, else null):
 *     {state, native, note, problem} from `input.networkFee`
 *     (service/walletConnectNetworkFee); an EVM fee is priced here
 *     (helper/evmNetworkFee) with the saved Advanced settings
 *     (`input.customFee`, applied to the dApp's tx; never to a batch, which
 *     is priced as the one transaction its signer sends). A batch that uses
 *     more gas than most transactions is a warning. Its problem is a danger
 *     reason in the warning, and the screen blocks Confirm through
 *     getWalletConnectNetworkFeeGate. Solana's "Network fee (max)" review row
 *     and a PSBT's "Network fee" row move into this card; a PSBT's fee comes
 *     from its review. A request the wallet only signs says that the fee is
 *     charged only if the site sends it, and a balance that is too low asks
 *     for the "I understand" tick there instead of blocking Confirm.
 *
 * Nothing here decides what is signed or how risky a request is: the warning
 * is the existing reviews' levels and reasons, and `needsAcknowledgement` /
 * `blocked` are passed through from the screen (`gate`). Only a request that
 * cannot be shown (`isUnreadable`) is always blocked. The one wording change:
 * once a preview is ready, the unknown-call reason says the balance changes
 * come from a simulation.
 *
 * Assets: a simulation's balance changes when it is ready; otherwise (still
 * loading, not available on the network, the nodes failed, or the transaction
 * fails in it) what the request itself says it sends, marked as not
 * simulated. A site can make a preview fail on purpose, so a failing one
 * never empties the card. Several Solana transactions can each be sent on
 * their own, so their card adds up only what each one takes. A Bitcoin
 * transaction says itself what it moves, so its card comes from the
 * request's review and is never a simulation.
 */
import BigNumber from 'bignumber.js';
import {captureError} from 'services/logger';
import {markHiddenCharacters} from 'dok-wallet-blockchain-networks/helper/evmSignReview';
import {
  parseEvmTypedDataParam,
  signedDomainOf,
} from 'dok-wallet-blockchain-networks/helper/evmTypedDataReview';
import {
  readTronAmount,
  readTronCallData,
  toTronAddress,
} from 'dok-wallet-blockchain-networks/helper/tronTxReview';
import {isUnlimitedAmount} from 'dok-wallet-blockchain-networks/helper/unlimitedAmount';
import {trc10Id} from 'dok-wallet-blockchain-networks/helper/walletConnectAssetChanges';
import {UNDECODABLE_CALLDATA_WARNING} from 'dok-wallet-blockchain-networks/helper/evmCalldata';
import {
  AMOUNT_OR_TOKEN_ID,
  evmFeeRows,
  BATCH_PERMISSION_NOTE,
  HIGH_GAS_LIMIT,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {getWalletConnectVerifyStatus} from 'dok-wallet-blockchain-networks/helper/walletConnectVerify';
import {
  computeEvmNetworkFee,
  evmBatchFeeTx,
  EVM_FEE_PROBLEMS,
} from 'dok-wallet-blockchain-networks/helper/evmNetworkFee';
import {SOLANA_FEE_PROBLEMS} from 'dok-wallet-blockchain-networks/helper/solanaNetworkFee';
import {BITCOIN_FEE_PROBLEMS} from 'dok-wallet-blockchain-networks/helper/bitcoinNetworkFee';
import {applyWalletConnectFeeOverrides} from 'dok-wallet-blockchain-networks/helper/walletConnectFeeOverrides';

export const ASSET_COPY = {
  loading: 'Checking what this transaction does…',
  unavailable: 'Preview not available on this network.',
  failed: 'Preview not available right now.',
  unreadable: 'The preview of this transaction could not be read.',
  reverted:
    'This transaction fails in the preview, but it could still go through when it is sent. You pay the network fee either way.',
  // The preview reads balances only; it never says a request is harmless.
  noChanges:
    'No balance changes found. Approvals and permission changes are not shown here.',
  // Several Solana transactions: only what each one takes, added up.
  separateTransactions:
    'Each transaction can be sent on its own, so this adds up what each one takes from this wallet and leaves out what comes in.',
  nothingLeaves:
    'Nothing leaves this wallet in these transactions. Approvals and permission changes are not shown here.',
  fallback: 'From the request, not simulated. Other tokens may also move.',
};
const COLLECTIBLES_NOTE =
  'Inscriptions and runes on these coins are not shown.';
const BITCOIN_ASSET_COPY = {
  toOwnAddress:
    'This payment goes to an address of this wallet. Only the network fee leaves it.',
  psbt: `Includes the network fee. ${COLLECTIBLES_NOTE}`,
  psbtNothing: `No BTC leaves or enters this wallet. ${COLLECTIBLES_NOTE}`,
  psbtUnknown: `What leaves this wallet could not be worked out from this transaction. ${COLLECTIBLES_NOTE}`,
};
const partFailedNote = failed =>
  failed.length === 1
    ? `Transaction ${failed[0]} fails in the preview, but it could still go through when it is sent.`
    : `Transactions ${failed.join(
        ', ',
      )} fail in the preview, but they could still go through when they are sent.`;
const readyNote = (result, items) => {
  const failedNote = result.failed?.length
    ? partFailedNote(result.failed)
    : null;
  if (result.lossesOnly) {
    const note = items.length
      ? ASSET_COPY.separateTransactions
      : ASSET_COPY.nothingLeaves;
    return failedNote ? `${failedNote} ${note}` : note;
  }
  return failedNote || (items.length ? null : ASSET_COPY.noChanges);
};
export const PREVIEW_UNKNOWN_CALL_REASON =
  'The wallet could not read this call. The preview above is a simulation: it does not show approvals or permission changes, and a contract can act differently when the transaction is sent. Only continue if you trust this site.';
const SIGN_BLOCKED_REASON =
  'This account needs a quick update before it can sign this kind of request. Switch off batch sending from the Home screen, then try again.';
const SIGN_OPAQUE_REASON =
  'This request asks you to sign an unreadable code, not a message. It could approve something you cannot see here. Only continue if you trust this site and know why it needs this.';

const EVM_TX_METHODS = ['eth_sendTransaction', 'eth_signTransaction'];
const EVM_BATCH_METHOD = 'wallet_sendCalls';
const TYPED_DATA_METHODS = [
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
];
const SOLANA_TX_METHODS = [
  'solana_signTransaction',
  'solana_signAndSendTransaction',
  'solana_signAllTransactions',
];
const TRON_TX_METHODS = ['tron_signTransaction', 'tron_sendTransaction'];
// Only signed: the site decides whether to send it (a PSBT: see isSignOnly).
const SIGN_ONLY_TX_METHODS = [
  'eth_signTransaction',
  'solana_signTransaction',
  'solana_signAllTransactions',
  'tron_signTransaction',
  'polkadot_signTransaction',
  'aptos_signTransaction',
];
const NATIVE_DECIMALS = {eip155: 18, solana: 9, tron: 6, bip122: 8};
const ADDRESS_SHAPE = {
  eip155: /^0x[0-9a-fA-F]{40}$/,
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  tron: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  bip122:
    /^(?:(?:bc|tb)1[02-9ac-hj-np-z]{11,87}|[123mn][1-9A-HJ-NP-Za-km-z]{25,34})$/,
};
const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const NFT_TYPES = ['erc721', 'erc1155', 'trc721', 'trc1155'];
// Always shown in full, also when the text happens to look like an address.
const MEMO_LABELS = /(^|: |\d )(Memo|Comment)/;
const DATE_LABELS = /valid until|expires|order period/i;
const TRC20_TRANSFER = 'a9059cbb';

const shortAddress = value => {
  const text = String(value ?? '');
  return text.length > 12 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text;
};

const toBigInt = value => {
  try {
    if (value === undefined || value === null || value === '') {
      return null;
    }
    return BigInt(value);
  } catch (e) {
    return null;
  }
};

const safeJson = value => {
  try {
    return JSON.stringify(
      value,
      (key, item) => (typeof item === 'bigint' ? item.toString() : item),
      2,
    );
  } catch (e) {
    return String(value);
  }
};

// The host of a URL as a browser reads it (never the user info before an
// "@"), or '' when it is not one.
const hostOf = url => {
  try {
    return new URL(String(url || '')).host;
  } catch (e) {
    return '';
  }
};

// |amount| in whole units as a plain decimal (never exponent notation), or
// the raw integer marked "(raw)" when the decimals are not known.
const formatUnits = (amount, decimals) => {
  const raw = amount < 0n ? -amount : amount;
  if (!Number.isInteger(decimals) || decimals < 0) {
    return `${raw} (raw)`;
  }
  return new BigNumber(raw.toString()).shiftedBy(-decimals).toFixed();
};

const formatFiatAbs = value => {
  const abs = value.abs();
  if (abs.isZero() || abs.gte(0.01)) {
    return abs.toFixed(2);
  }
  return abs.precision(2).toFixed();
};

// What the screen knows about one chain: its coin and the wallet's tokens.
const createChainContext = ({
  chainId,
  nativeCoin,
  coins,
  fiatSymbol,
  approvalEdit,
}) => {
  const namespace = String(chainId || '').split(':')[0];
  const chainCoins = (Array.isArray(coins) ? coins : []).filter(
    coin => coin && coin.chain_name === nativeCoin?.chain_name,
  );
  const liveNative =
    chainCoins.find(coin => coin.type === 'coin') || nativeCoin || {};
  // An EVM request's value is in wei (18 decimals) on every chain, also where
  // the wallet keeps the coin in other units (Hedera: tinybars, 8).
  const nativeDecimals = Number(
    namespace === 'eip155'
      ? NATIVE_DECIMALS.eip155
      : liveNative.decimal ?? nativeCoin?.decimal ?? NATIVE_DECIMALS[namespace],
  );
  const native = {
    symbol: nativeCoin?.chain_symbol || nativeCoin?.symbol || '',
    name: liveNative.name || nativeCoin?.name || '',
    icon: liveNative.icon || nativeCoin?.icon || null,
    decimals: Number.isInteger(nativeDecimals) ? nativeDecimals : null,
    // Never the rate saved with the session: it is as old as the session, and
    // can be in another currency.
    rate: chainCoins.find(coin => coin.type === 'coin')?.currencyRate ?? null,
    balance: liveNative.totalAmount ?? null,
    verified: true,
  };
  const findCoin = contract => {
    const key = String(contract ?? '').toLowerCase();
    return key
      ? chainCoins.find(
          coin =>
            coin.type !== 'coin' &&
            String(coin.contractAddress ?? '').toLowerCase() === key,
        )
      : undefined;
  };
  // A token the wallet does not hold is never shown as verified or priced.
  // Only our own coin list's entry for the contract (`listed`) brings an
  // icon; a name the contract reports never does.
  const tokenInfo = (contract, tokenMeta, assetDecimals) => {
    const coin = findCoin(contract);
    if (coin) {
      const decimals = Number(coin.decimal);
      return {
        symbol: coin.symbol || shortAddress(contract),
        name: coin.name || '',
        icon: coin.icon || null,
        decimals: Number.isInteger(decimals) ? decimals : null,
        rate: coin.currencyRate ?? null,
        balance: coin.totalAmount ?? null,
        verified: true,
      };
    }
    // What the approval's contract reported (decimals, symbol) when the
    // modal read it for an amount edit: unverified like any other read.
    const approvalToken = approvalEdit?.token;
    if (
      !tokenMeta?.[contract] &&
      approvalToken?.contract &&
      String(approvalToken.contract).toLowerCase() ===
        String(contract ?? '').toLowerCase() &&
      Number.isInteger(approvalToken.decimals)
    ) {
      return {
        symbol: approvalToken.symbol
          ? String(approvalToken.symbol)
          : shortAddress(contract),
        name: '',
        icon: null,
        decimals: approvalToken.decimals,
        rate: null,
        balance: null,
        verified: false,
      };
    }
    const meta = tokenMeta?.[contract];
    if (meta?.symbol && meta.listed) {
      // The decimals the chain gave with the change (Solana) count first.
      const decimals = Number.isInteger(assetDecimals)
        ? assetDecimals
        : meta.decimals;
      return {
        symbol: String(meta.symbol),
        name: String(meta.name || ''),
        icon: meta.icon ? String(meta.icon) : null,
        decimals: Number.isInteger(decimals) ? decimals : null,
        rate: null,
        balance: null,
        verified: false,
        listed: true,
      };
    }
    if (meta?.symbol) {
      return {
        symbol: String(meta.symbol),
        name: String(meta.name || ''),
        icon: null,
        decimals: Number.isInteger(meta.decimals) ? meta.decimals : null,
        rate: null,
        balance: null,
        verified: false,
      };
    }
    return {
      symbol: shortAddress(contract),
      name: '',
      icon: null,
      decimals: Number.isInteger(assetDecimals) ? assetDecimals : null,
      rate: null,
      balance: null,
      verified: false,
    };
  };
  const fiatOf = (amount, decimals, rate) => {
    const value = new BigNumber(rate ?? NaN);
    if (!Number.isInteger(decimals) || !value.isFinite() || value.lte(0)) {
      return null;
    }
    return new BigNumber(amount.toString()).shiftedBy(-decimals).times(value);
  };
  return {
    namespace,
    native,
    tokenInfo,
    fiatOf,
    formatFiat: value => `${fiatSymbol || ''}${formatFiatAbs(value)}`,
    isAddress: value =>
      typeof value === 'string' && !!ADDRESS_SHAPE[namespace]?.test(value),
  };
};

// Balance changes → Assets items, with the signed fiat total when every item
// has a price.
const toAssetItems = (changes, tokenMeta, chain) => {
  const items = [];
  let total = new BigNumber(0);
  let allPriced = true;
  for (const {asset, delta} of changes) {
    const amount = toBigInt(delta);
    if (amount === null || amount === 0n) {
      continue;
    }
    const direction = amount < 0n ? 'out' : 'in';
    const abs = amount < 0n ? -amount : amount;
    if (NFT_TYPES.includes(asset.type)) {
      allPriced = false;
      items.push({
        direction,
        amount: abs.toString(),
        symbol: `${shortAddress(asset.contract)} #${asset.tokenId}`,
        name: '',
        icon: null,
        fiat: null,
        verified: false,
        isNft: true,
      });
      continue;
    }
    const info =
      asset.type === 'native'
        ? chain.native
        : asset.type === 'stake'
        ? {...chain.native, symbol: `staked ${chain.native.symbol}`}
        : chain.tokenInfo(asset.contract, tokenMeta, asset.decimals);
    const fiat = info.verified
      ? chain.fiatOf(abs, info.decimals, info.rate)
      : null;
    if (fiat) {
      total = direction === 'out' ? total.minus(fiat) : total.plus(fiat);
    } else {
      allPriced = false;
    }
    items.push({
      direction,
      amount: formatUnits(abs, info.decimals),
      symbol: info.symbol,
      name: info.name,
      icon: info.icon,
      fiat: fiat ? chain.formatFiat(fiat) : null,
      verified: info.verified,
      ...(info.listed ? {listed: true} : {}),
      isNft: false,
    });
  }
  const totalFiat =
    items.length && allPriced
      ? `${total.isNegative() ? '−' : '+'}${chain.formatFiat(total)}`
      : null;
  return {items, totalFiat};
};

// What a request says it sends, for when the preview does not work: the coin
// value and plain token transfers. Approvals and other calls add nothing.
const evmCallChanges = ({tx, decoded}) => {
  const changes = [];
  const value = toBigInt(tx?.value) ?? 0n;
  if (value > 0n) {
    changes.push({asset: {type: 'native', contract: null}, delta: -value});
  }
  const amount = toBigInt(decoded?.args?._value);
  if (decoded?.method === 'transfer' && tx?.to && amount !== null) {
    changes.push({
      asset: {type: 'erc20', contract: tx.to},
      delta: -amount,
    });
  }
  return changes;
};

const tronChanges = transaction => {
  const contracts = transaction?.raw_data?.contract;
  const contract =
    Array.isArray(contracts) && contracts.length === 1 ? contracts[0] : null;
  const value = contract?.parameter?.value || {};
  const changes = [];
  if (contract?.type === 'TransferContract') {
    const amount = readTronAmount(value.amount) ?? 0n;
    changes.push({asset: {type: 'native', contract: null}, delta: -amount});
  } else if (contract?.type === 'TransferAssetContract') {
    changes.push({
      asset: {
        type: 'trc10',
        contract: trc10Id(value.asset_name, transaction.visible),
      },
      delta: -(readTronAmount(value.amount) ?? 0n),
    });
  } else if (contract?.type === 'TriggerSmartContract') {
    const callValue = readTronAmount(value.call_value) ?? 0n;
    if (callValue > 0n) {
      changes.push({
        asset: {type: 'native', contract: null},
        delta: -callValue,
      });
    }
    // TRC-10 tokens sent along with the call.
    const tokenValue = readTronAmount(value.call_token_value) ?? 0n;
    if (tokenValue > 0n && value.token_id != null) {
      changes.push({
        asset: {type: 'trc10', contract: String(value.token_id)},
        delta: -tokenValue,
      });
    }
    const data = readTronCallData(value.data);
    if (data && data.startsWith(TRC20_TRANSFER) && data.length >= 136) {
      changes.push({
        asset: {type: 'trc20', contract: toTronAddress(value.contract_address)},
        delta: -BigInt(`0x${data.slice(72, 136)}`),
      });
    }
  }
  return changes;
};

const sumChanges = changes => {
  const totals = new Map();
  for (const change of changes) {
    const key = `${change.asset.type}|${String(
      change.asset.contract,
    ).toLowerCase()}`;
    const entry = totals.get(key);
    if (entry) {
      entry.delta += change.delta;
    } else {
      totals.set(key, {asset: change.asset, delta: change.delta});
    }
  }
  return [...totals.values()].map(entry => ({
    asset: entry.asset,
    delta: entry.delta.toString(),
  }));
};

const isSimulatable = ({method, evmReview, batchReview}) =>
  (EVM_TX_METHODS.includes(method) && !!evmReview?.tx) ||
  (method === 'wallet_sendCalls' && !!batchReview?.batch) ||
  SOLANA_TX_METHODS.includes(method) ||
  TRON_TX_METHODS.includes(method);

const NO_ASSETS = {
  state: 'none',
  items: [],
  totalFiat: null,
  note: null,
  simulated: false,
  canRetry: false,
};
const APPROVAL_KINDS = ['approve', 'approveForAll', 'revoke'];
// Calls whose detail rows show only the token side.
const TOKEN_CALL_KINDS = [...APPROVAL_KINDS, 'erc20Transfer', 'tokenTransfer'];

// A Bitcoin transaction's inputs and outputs are all it can move, so the card
// is read from the request's review: nothing to simulate.
const bitcoinAssets = ({method, requestReview}, chain) => {
  const card = (sats, note, state = 'ready') => ({
    ...NO_ASSETS,
    ...toAssetItems(
      [{asset: {type: 'native', contract: null}, delta: String(sats)}],
      {},
      chain,
    ),
    state,
    note,
    // Drawn as certain, not grey.
    simulated: state === 'ready',
  });
  const transfer = method === 'sendTransfer' && requestReview?.transfer;
  if (transfer) {
    return transfer.toOwnAddress
      ? card(0n, BITCOIN_ASSET_COPY.toOwnAddress)
      : card(-BigInt(transfer.amountSats), null);
  }
  const moves = method === 'signPsbt' && requestReview?.moves;
  if (moves) {
    if (!moves.complete) {
      return card(0n, BITCOIN_ASSET_COPY.psbtUnknown, 'unreadable');
    }
    const change = BigInt(moves.inSats) - BigInt(moves.outSats);
    return card(
      change,
      change === 0n ? BITCOIN_ASSET_COPY.psbtNothing : BITCOIN_ASSET_COPY.psbt,
    );
  }
  return null;
};

const readAssets = (input, chain) => {
  const {method, requestId, simulation, evmReview, batchReview, signTypeData} =
    input;
  if (!isSimulatable(input)) {
    return bitcoinAssets(input, chain) || NO_ASSETS;
  }
  const current =
    simulation && simulation.requestId === requestId ? simulation : undefined;
  const state = current?.state || 'loading';
  const isReverted = state === 'ready' && current.result?.status === 'reverted';
  if (state === 'ready' && current.result && !isReverted) {
    const {items, totalFiat} = toAssetItems(
      current.result.changes || [],
      current.tokenMeta,
      chain,
    );
    return {
      state,
      items,
      totalFiat,
      note: readyNote(current.result, items),
      simulated: true,
      canRetry: false,
    };
  }
  let fallback = [];
  if (evmReview?.calls) {
    fallback = evmReview.calls.flatMap(evmCallChanges);
  } else if (EVM_TX_METHODS.includes(method) && evmReview?.tx) {
    fallback = evmCallChanges(evmReview);
  } else if (method === 'wallet_sendCalls' && batchReview?.calls) {
    fallback = batchReview.calls.flatMap(evmCallChanges);
  } else if (TRON_TX_METHODS.includes(method)) {
    fallback = tronChanges(signTypeData);
  }
  const {items, totalFiat} = toAssetItems(sumChanges(fallback), {}, chain);
  const stateNote = isReverted
    ? ASSET_COPY.reverted
    : ASSET_COPY[state] || ASSET_COPY.loading;
  return {
    state: isReverted || ASSET_COPY[state] ? state : 'loading',
    items,
    totalFiat,
    note: items.length ? `${stateNote} ${ASSET_COPY.fallback}` : stateNote,
    simulated: false,
    canRetry: state === 'failed',
  };
};

// An approval moves nothing by itself: once a preview has shown that
// ("No balance changes" next to an unlimited approval would read as
// harmless) the card is left out. Until then, or when the preview could not
// run, the card stays and says so: a contract's "approve" may do more.
const buildAssets = (input, chain) => {
  const assets = readAssets(input, chain);
  // An approval that also sends coin keeps its card.
  const sendsCoin = (toBigInt(input.evmReview?.tx?.value) ?? 0n) > 0n;
  const isApproval =
    APPROVAL_KINDS.includes(input.evmReview?.risk?.kind) && !sendsCoin;
  const shownNothing =
    assets.state === 'ready' &&
    assets.simulated &&
    !assets.items.length &&
    assets.note === ASSET_COPY.noChanges;
  return isApproval && shownNothing ? NO_ASSETS : assets;
};

const addressRow = (key, label, value) => ({
  key,
  label,
  kind: 'address',
  value: shortAddress(value),
  copy: String(value),
});

const tokenRow = (contract, chain) => {
  const info = chain.tokenInfo(contract);
  return {
    key: 'token',
    label: 'Token',
    kind: 'token',
    value: info.symbol,
    copy: String(contract),
    icon: info.icon,
    verified: info.verified,
  };
};

// Only an approval can be "Unlimited"; a transfer (`isTransfer`) moves exactly
// the number it names, which for an NFT is often a very large ID.
const amountRow = (raw, info, isTransfer = false) => {
  const amount = toBigInt(raw);
  if (amount === null || (!isTransfer && isUnlimitedAmount(amount))) {
    return {
      key: 'amount',
      label: 'Amount',
      kind: 'amount',
      value: 'Unlimited',
      danger: true,
    };
  }
  const formatted = formatUnits(amount, info.decimals);
  return {
    key: 'amount',
    label: 'Amount',
    kind: 'amount',
    value: info.verified ? `${formatted} ${info.symbol}` : formatted,
    danger: false,
  };
};

// The number of an approve / transfer. ERC-20 and ERC-721 share both calls, so
// for a contract that is not known to be a token it can be an NFT's ID.
const tokenAmountRow = (raw, info, isTransfer) => {
  const row = amountRow(raw, info, isTransfer);
  if (info.verified || Number.isInteger(info.decimals)) {
    return row;
  }
  return {
    ...row,
    label: AMOUNT_OR_TOKEN_ID,
    value: row.danger ? row.value : String(toBigInt(raw)),
  };
};

const balanceRow = info =>
  info?.verified && info.balance != null && info.balance !== ''
    ? {
        key: 'balance',
        label: 'Your balance',
        kind: 'text',
        value: `${info.balance} ${info.symbol}`,
      }
    : null;

// A review row as shown: addresses get copy, dates and amounts their kind.
const genericRow = (row, index, chain) => {
  const value = String(row?.value ?? '');
  const key = `row-${index}`;
  if (chain.isAddress(value) && !MEMO_LABELS.test(String(row?.label))) {
    return addressRow(key, row.label, value);
  }
  if (DATE_LABELS.test(String(row?.label))) {
    return {key, label: row.label, kind: 'date', value};
  }
  return {key, label: row.label, kind: 'text', value};
};

const arg = (args, ...names) => {
  for (const name of names) {
    if (args?.[name] !== undefined) {
      return args[name];
    }
  }
  return undefined;
};

// The review with the gas limit, nonce and gas price the user saved under
// Advanced: those are signed, not the site's.
const withSavedFee = (review, saved) => {
  if (!saved || !review.risk) {
    return review;
  }
  const siteLabels = evmFeeRows(review.tx).map(row => row.label);
  return {
    ...review,
    risk: {
      ...review.risk,
      rows: [
        ...review.risk.rows.filter(row => !siteLabels.includes(row.label)),
        ...evmFeeRows(applyWalletConnectFeeOverrides(review.tx, saved), saved),
      ],
    },
  };
};

// Details of one EVM call: the rows that say what it does, the review rows it
// replaced, and the token or coin whose balance is worth showing.
const evmCallDetails = ({tx, decoded, risk}, chain) => {
  const args = decoded?.args || {};
  const rows = [];
  const consumed = new Set();
  let balanceOf = null;
  const kind = risk?.kind;
  if (risk?.grant) {
    const {token, spender, amount, isMore, expires} = risk.grant;
    const info = chain.tokenInfo(token);
    const label = isMore ? 'Added amount' : 'Amount';
    rows.push(addressRow('spender', 'Spender', spender));
    rows.push(tokenRow(token, chain));
    rows.push({...tokenAmountRow(amount, info), label});
    if (expires) {
      rows.push(genericRow({label: 'Valid until', value: expires}, 0, chain));
    }
    consumed.add('Spender').add('Token').add(label).add('Valid until');
    balanceOf = info;
  } else if (
    (kind === 'approve' || kind === 'revoke') &&
    decoded?.method === 'approve'
  ) {
    const info = chain.tokenInfo(tx.to);
    rows.push(addressRow('spender', 'Spender', arg(args, '_spender', 'to')));
    rows.push(tokenRow(tx.to, chain));
    if (kind === 'approve') {
      rows.push(tokenAmountRow(arg(args, '_value', 'tokenId'), info));
    }
    consumed.add('Spender').add('Amount').add(AMOUNT_OR_TOKEN_ID);
    balanceOf = info;
  } else if (kind === 'approveForAll' || kind === 'revoke') {
    rows.push(addressRow('operator', 'Operator', arg(args, 'operator')));
    rows.push(addressRow('collection', 'Collection', tx.to));
    consumed.add('Operator');
  } else if (kind === 'erc20Transfer') {
    const info = chain.tokenInfo(tx.to);
    rows.push(addressRow('to', 'To', arg(args, '_to', 'to')));
    rows.push(tokenRow(tx.to, chain));
    rows.push(tokenAmountRow(arg(args, '_value'), info, true));
    consumed.add('To').add('Amount').add(AMOUNT_OR_TOKEN_ID);
    balanceOf = info;
  } else if (kind === 'tokenTransfer') {
    // transferFrom / safeTransferFrom (ERC-20, 721, 1155): the review's
    // rows, moved up. ERC-20 and ERC-721 transferFrom share a selector, so a
    // bare value is shown as "Amount / Token ID", never guessed.
    const owner = arg(args, '_from', 'from');
    const id = arg(args, 'tokenId', 'id', 'ids');
    const amount = arg(args, '_value', 'amount', 'amounts');
    rows.push(addressRow('to', 'To', arg(args, '_to', 'to')));
    rows.push(addressRow('contract', 'Contract', tx.to));
    if (id !== undefined) {
      rows.push({
        key: 'tokenId',
        label: 'Token ID',
        kind: 'text',
        value: String(id),
      });
    }
    if (amount !== undefined) {
      rows.push(
        id === undefined
          ? tokenAmountRow(amount, chain.tokenInfo(tx.to), true)
          : {
              key: 'amount',
              label: 'Amount',
              kind: 'text',
              value: String(amount),
            },
      );
    }
    // Moving tokens out of another account that approved this one.
    if (
      owner &&
      String(owner).toLowerCase() !== String(tx.from).toLowerCase()
    ) {
      rows.push(addressRow('owner', 'Token owner', owner));
    }
    ['From', 'To', 'Token ID', 'Amount', AMOUNT_OR_TOKEN_ID].forEach(label =>
      consumed.add(label),
    );
  } else if (kind === 'nativeTransfer') {
    if (tx.to) {
      rows.push(addressRow('to', 'To', tx.to));
    }
    rows.push(amountRow(tx.value ?? '0', chain.native));
    balanceOf = chain.native;
  } else if (kind === 'contractCreation') {
    const value = toBigInt(tx?.value) ?? 0n;
    if (value > 0n) {
      rows.push({
        ...amountRow(value, chain.native),
        key: 'value',
        label: 'Value',
      });
    }
  } else if (tx?.to) {
    rows.push(addressRow('contract', 'Contract', tx.to));
    const value = toBigInt(tx.value) ?? 0n;
    if (value > 0n) {
      rows.push(amountRow(value, chain.native));
    }
  }
  // Coin sent along with a token call (approve, transfer, …): the rows above
  // show the token side only, and Assets may be left out or empty.
  const sentValue = toBigInt(tx?.value) ?? 0n;
  if (TOKEN_CALL_KINDS.includes(kind) && sentValue > 0n) {
    rows.push({
      ...amountRow(sentValue, chain.native),
      key: 'value',
      label: 'Value',
    });
  }
  const more = (risk?.rows || [])
    .filter(row => !consumed.has(row.label))
    .map((row, index) => genericRow(row, index, chain));
  more.push({
    key: 'method',
    label: 'Method',
    kind: 'text',
    value:
      decoded?.signature ||
      decoded?.selector ||
      (tx?.data && tx.data !== '0x' ? 'Contract call' : 'Transfer'),
  });
  return {rows, more, balanceOf};
};

// The token a typed-data signature is about, when there is exactly one.
// A site can put anything into these fields: only a text can be an address.
const typedDataToken = signTypeData => {
  const token = readTypedDataToken(signTypeData);
  return typeof token === 'string' && token ? token : null;
};

const readTypedDataToken = signTypeData => {
  const parsed = parseEvmTypedDataParam(signTypeData);
  if (!parsed || parsed.version !== 'V4') {
    return null;
  }
  const {primaryType} = parsed.data;
  // A site can also send null for it.
  const message = parsed.data.message || {};
  switch (primaryType) {
    case 'Permit':
    case 'TransferWithAuthorization':
    case 'ReceiveWithAuthorization':
      return signedDomainOf(parsed.data).verifyingContract;
    case 'PermitSingle':
      return message?.details?.token;
    case 'PermitTransferFrom':
    case 'PermitWitnessTransferFrom':
      return Array.isArray(message?.permitted)
        ? null
        : message?.permitted?.token;
    default:
      return null;
  }
};

// The token of a Tron approve(address,uint256), so its amount is shown in
// token units like an EVM one.
const tronApproveToken = tx => {
  const contracts = tx?.raw_data?.contract;
  if (
    !Array.isArray(contracts) ||
    contracts.length !== 1 ||
    contracts[0]?.type !== 'TriggerSmartContract'
  ) {
    return null;
  }
  const value = contracts[0].parameter?.value;
  const data = readTronCallData(value?.data);
  return data &&
    data.startsWith('095ea7b3') &&
    typeof value?.contract_address === 'string'
    ? toTronAddress(value.contract_address)
    : null;
};

const reviewRowsToken = input => {
  if (TYPED_DATA_METHODS.includes(input.method)) {
    return typedDataToken(input.signTypeData);
  }
  if (TRON_TX_METHODS.includes(input.method)) {
    return tronApproveToken(input.signTypeData);
  }
  return null;
};

// Solana's and a PSBT's fee is shown in the Network fee card instead.
const isFeeCardRow = (input, row) =>
  (SOLANA_TX_METHODS.includes(input.method) &&
    /Network fee \(max\)$/.test(String(row?.label ?? ''))) ||
  (input.method === 'signPsbt' && row?.label === 'Network fee');

const reviewRowsDetails = (input, chain) => {
  const token = reviewRowsToken(input);
  const info = token ? chain.tokenInfo(token) : null;
  const reviewRows = (input.requestReview?.rows || []).filter(
    row => !isFeeCardRow(input, row),
  );
  const rows = reviewRows.map((row, index) => {
    if (token && row.label === 'Token') {
      return tokenRow(token, chain);
    }
    if (token && row.label === AMOUNT_OR_TOKEN_ID) {
      return tokenAmountRow(row.value, info);
    }
    if (token && row.label === 'Amount') {
      const value = String(row.value);
      return /^\d+$/.test(value)
        ? amountRow(value, info)
        : {key: 'amount', label: 'Amount', kind: 'amount', value, danger: true};
    }
    // A token amount in its smallest unit: whole units for our own tokens.
    const asset = row.asset ? chain.tokenInfo(row.asset.contract) : null;
    if (!asset?.verified) {
      return genericRow(row, index, chain);
    }
    const shown = {
      // Always the exact number: a review names no asset for "Unlimited".
      ...amountRow(row.asset.amount, asset, true),
      key: `row-${index}`,
      label: row.label,
    };
    return row.asset.suffix
      ? {...shown, kind: 'text', value: `${shown.value}${row.asset.suffix}`}
      : shown;
  });
  // A Bitcoin payment spends the coin itself.
  return {
    rows: rows.filter((_, index) => !reviewRows[index].isDetail),
    more: rows.filter((_, index) => reviewRows[index].isDetail),
    balanceOf: input.method === 'sendTransfer' ? chain.native : info,
  };
};

// The requesting site. `host` is the origin WalletConnect Verify confirmed
// when it did, else the host of the URL the site gave about itself.
const siteRow = (peer, verifyContext) => {
  const {status, origin} = getWalletConnectVerifyStatus(verifyContext);
  return {
    key: 'site',
    label: 'Site',
    kind: 'site',
    value: peer?.name || hostOf(peer?.url) || 'Unknown site',
    copy: String(peer?.url || ''),
    // Where Verify saw the request come from (confirmed, another domain, or
    // a known scam) over the site's own claim.
    host:
      status !== 'unknown' && hostOf(origin)
        ? hostOf(origin)
        : hostOf(peer?.url),
    status,
  };
};

const fromRow = (address, signerName) => ({
  key: 'from',
  label: 'From',
  kind: 'wallet',
  value: signerName
    ? `${signerName} (${shortAddress(address)})`
    : shortAddress(address),
  copy: String(address || ''),
});

const networkRow = nativeCoin => ({
  key: 'network',
  label: 'Network',
  kind: 'text',
  value: String(nativeCoin?.chain_display_name || nativeCoin?.name || ''),
});

const methodRow = method => ({
  key: 'method',
  label: 'Method',
  kind: 'text',
  value: String(method || ''),
});

const BITCOIN_TITLES = {
  sendTransfer: 'Send',
  signMessage: 'Sign message',
  getAccountAddresses: 'Share addresses',
};

const titleOf = ({method, evmReview, signReview, requestReview}) => {
  if (method === 'wallet_sendCalls') {
    return 'Batch transaction';
  }
  if (evmReview) {
    switch (evmReview.risk?.kind) {
      case 'approve':
      case 'approveForAll':
        return 'Approve';
      case 'revoke':
        return 'Remove approval';
      case 'nativeTransfer':
      case 'erc20Transfer':
        return 'Send';
      case 'ownBatch':
        return 'Batch transaction';
      default:
        return 'Transaction';
    }
  }
  if (signReview) {
    return 'Sign message';
  }
  if (TYPED_DATA_METHODS.includes(method)) {
    switch (requestReview?.kind) {
      case 'permit':
      case 'permitTransfer':
        return 'Approve';
      case 'revoke':
        return 'Remove approval';
      case 'order':
        return 'Sign order';
      case 'safeTransaction':
        return 'Approve Safe transaction';
      default:
        return 'Sign';
    }
  }
  return BITCOIN_TITLES[method] || 'Transaction';
};

// The network fee card (service/walletConnectNetworkFee): what the
// transaction costs and whether the wallet can pay it, on Tron, for a single
// EVM transaction, on Solana and for a Bitcoin payment. On Tron a transaction that runs out of TRX
// is not refused: it fails and burns the TRX it used.
const TRX_DECIMALS = 6;
const WEI_DECIMALS = 18;
const LAMPORT_DECIMALS = 9;
const SAT_DECIMALS = 8;
const RUNS_OUT_OF_TRX =
  'On Tron a transaction that runs out of TRX fails and still burns the TRX it used.';
export const TRON_FEE_UNKNOWN_REASON = `The network fee could not be worked out. ${RUNS_OUT_OF_TRX} Check this wallet has enough TRX.`;
export const BITCOIN_FEE_UNKNOWN_REASON =
  'The network fee could not be worked out. This payment would be sent with a fee you have not seen. To see the fee first, reject it and let the site ask again.';
// A payment whose fee is unknown: Tron charges a failed one too, and the
// Bitcoin signer sets the fee itself.
const FEE_UNKNOWN_REASONS = {
  tron: TRON_FEE_UNKNOWN_REASON,
  bitcoin: BITCOIN_FEE_UNKNOWN_REASON,
};
const trx = sun =>
  new BigNumber(String(sun ?? 0)).shiftedBy(-TRX_DECIMALS).toFixed();
// An amount of the chain's coin: six significant digits below 1, else eight
// decimals; a fee or a total rounded up, a balance (`roundUp` false) down.
const coinAmount = (units, decimals, roundUp = true) => {
  const amount = new BigNumber(String(units ?? 0)).shiftedBy(-decimals);
  const mode = roundUp ? BigNumber.ROUND_UP : BigNumber.ROUND_DOWN;
  return (
    amount.abs().gte(1)
      ? amount.decimalPlaces(8, mode)
      : amount.precision(6, mode)
  ).toFixed();
};
const wholeNumber = value => new BigNumber(String(value)).toFormat();

const SIGN_ONLY_FEE_NOTE = 'Charged only if the site sends it';
const SIGN_ONLY_BALANCE_REASON =
  'You can still sign it, but it fails if the site sends it now.';
const isSignOnly = ({method, signTypeData}) => {
  if (method !== 'signPsbt') {
    return SIGN_ONLY_TX_METHODS.includes(method);
  }
  const data = Array.isArray(signTypeData) ? signTypeData[0] : signTypeData;
  return !data?.broadcast;
};

// Networks whose fee is only shown: they refuse a transaction that cannot pay
// it, so nothing is lost by one. TON takes it, charges the fee and sends
// nothing, so its answer also says when the wallet cannot pay.
const SHOWN_FEES = {
  aptos_signTransaction: {chain: 'aptos', decimals: 8},
  aptos_signAndSubmitTransaction: {chain: 'aptos', decimals: 8},
  polkadot_signTransaction: {chain: 'polkadot', decimals: 10},
  tezos_send: {chain: 'tezos', decimals: 6},
  ton_sendMessage: {chain: 'ton', decimals: 9},
};

const feeChainOf = method => {
  if (TRON_TX_METHODS.includes(method)) {
    return 'tron';
  }
  if (EVM_TX_METHODS.includes(method) || method === EVM_BATCH_METHOD) {
    return 'evm';
  }
  if (SOLANA_TX_METHODS.includes(method)) {
    return 'solana';
  }
  return method === 'sendTransfer' ? 'bitcoin' : SHOWN_FEES[method]?.chain;
};

// The service's answer for this request, or undefined while it is missing.
const networkFeeFor = ({method, requestId, networkFee}) =>
  feeChainOf(method) && networkFee && networkFee.requestId === requestId
    ? networkFee
    : undefined;

// The EVM transaction the fee is for: the dApp's, with the saved Advanced
// settings applied; for a batch, the one transaction its signer sends, with
// the signer's gas limit and price once `answer` has them.
const evmFeeTx = (input, answer) => {
  if (input.method === EVM_BATCH_METHOD) {
    return input.batchReview?.error
      ? null
      : evmBatchFeeTx(input.batchReview?.batch, answer?.fee);
  }
  const tx = input.evmReview?.tx;
  if (!tx || input.evmReview?.error) {
    return null;
  }
  return input.customFee?.overrides
    ? applyWalletConnectFeeOverrides(tx, input.customFee.overrides)
    : tx;
};

// The priced EVM fee: with the network figures when they came, else from the
// transaction's own limit and price (null when it has neither).
const evmFeeOf = (input, answer) => {
  const tx = evmFeeTx(input, answer);
  if (!tx) {
    return null;
  }
  return answer?.state === 'ready' && answer.fee
    ? computeEvmNetworkFee({tx, ...answer.fee})
    : computeEvmNetworkFee({tx});
};

/**
 * The highest EVM fee on the card, {gasLimit, maxPriceWei, tipWei, l1FeeWei},
 * for the signer: it works the fee out again (helper/shownFee `limitSiteFee`).
 * Null when the card had none. `input` as for getWalletConnectNetworkFeeGate.
 */
export const getShownEvmFee = input => {
  const answer = networkFeeFor(input);
  const fee =
    feeChainOf(input.method) === 'evm' && answer
      ? evmFeeOf(input, answer)
      : null;
  return (
    fee && {
      gasLimit: fee.gasLimit,
      maxPriceWei: fee.maxPriceWei,
      tipWei: fee.tipWei,
      l1FeeWei: fee.l1FeeWei,
    }
  );
};

// 'balance' in every chain's fee problems: the wallet cannot pay the fee.
const BALANCE_PROBLEM = BITCOIN_FEE_PROBLEMS.BALANCE;

// The two amounts a "Not enough …" warning shows: what is needed, and the
// balance.
const SHOWN_SHORTFALL = {
  evm: fee => [fee.totalWei, fee.balanceWei],
  tron: fee => [fee.totalSun, fee.balanceSun],
  bitcoin: fee => [fee.totalSats, fee.availableSats],
  solana: fee => [fee.totalLamports, fee.balanceLamports],
};

/**
 * What the network fee does to Confirm: `pending` while the fee is being
 * worked out, `blocked` when the wallet cannot pay it (or, on EVM, the gas
 * limit / on Tron, the fee limit is too low). When the wallet cannot pay for
 * a request it only signs, `needsAcknowledgement` (the "I understand" tick)
 * instead: nothing is charged unless the site sends it. A fee that could not
 * be worked out blocks nothing; on Tron and Bitcoin it adds a `warning`.
 * `input` is the view's input (method, requestId, networkFee; evmReview and
 * customFee for EVM).
 */
export const getWalletConnectNetworkFeeGate = input => {
  const chain = feeChainOf(input.method);
  if (!chain || (chain === 'evm' && !evmFeeTx(input))) {
    return {pending: false, blocked: false};
  }
  const answer = networkFeeFor(input);
  if (!answer) {
    return {pending: true, blocked: false};
  }
  if (answer.state !== 'ready' || !answer.fee) {
    return {
      pending: false,
      blocked: false,
      ...(FEE_UNKNOWN_REASONS[chain] && {
        warning: FEE_UNKNOWN_REASONS[chain],
      }),
    };
  }
  const problem =
    chain === 'evm' ? evmFeeOf(input, answer)?.problem : answer.fee.problem;
  if (problem === BALANCE_PROBLEM && isSignOnly(input)) {
    // The amounts the warning shows: a tick counts only for these.
    const shortfall = SHOWN_SHORTFALL[chain](
      chain === 'evm' ? evmFeeOf(input, answer) : answer.fee,
    )
      .map(String)
      .join('/');
    return {
      pending: false,
      blocked: false,
      needsAcknowledgement: true,
      shortfall,
    };
  }
  return {pending: false, blocked: !!problem};
};

/**
 * What an "I understand" tick stands for. A warning can come later (the fee
 * check, a token's fee) or change (an edited amount); the tick then no longer
 * counts, because its key is another one.
 */
export const getWalletConnectWarningKey = ({
  evmReview,
  batchReview,
  requestReview,
  networkFeeGate,
}) =>
  JSON.stringify([
    evmReview?.risk?.reasons,
    batchReview?.calls?.map(call => call.risk.reasons),
    requestReview?.reasons,
    !!networkFeeGate?.needsAcknowledgement,
    networkFeeGate?.shortfall,
    networkFeeGate?.warning,
  ]);

const view = (state, native, note, problem = null) => ({
  state,
  native,
  note,
  problem,
});

const tronFeeView = answer => {
  const {fee} = answer;
  let note = null;
  if (!fee.feeSun) {
    note = 'Covered by your energy and bandwidth';
  } else if (fee.activationSun) {
    note = `Includes ${trx(
      fee.activationSun,
    )} TRX to activate the receiver's account`;
  } else if (fee.memoSun) {
    note = `Includes ${trx(fee.memoSun)} TRX for the memo`;
  } else if (fee.feeLimitSun) {
    note = `Fee limit ${trx(fee.feeLimitSun)} TRX`;
  }
  return view('ready', trx(fee.feeSun), note, fee.problem || null);
};

const evmFeeView = (input, answer, symbol) => {
  const ready = answer.state === 'ready' && !!answer.fee;
  const fee = evmFeeOf(input, answer);
  if (!fee) {
    return view(answer.state, null, 'Could not be worked out');
  }
  const custom = input.customFee
    ? input.customFee.high
      ? 'Custom · well above the network fee'
      : 'Custom'
    : null;
  if (!ready) {
    return view(
      answer.state,
      coinAmount(fee.maxFeeWei, WEI_DECIMALS),
      custom || 'Max set by the site',
    );
  }
  const max = coinAmount(fee.maxFeeWei, WEI_DECIMALS);
  const upTo =
    BigInt(fee.maxFeeWei) > BigInt(fee.feeWei)
      ? `up to ${max} ${symbol}`.trim()
      : null;
  const note = [custom, upTo].filter(Boolean).join(' · ');
  return view(
    'ready',
    coinAmount(fee.feeWei, WEI_DECIMALS),
    note ? note.charAt(0).toUpperCase() + note.slice(1) : null,
    fee.problem,
  );
};

const solanaFeeView = answer => {
  const {fee} = answer;
  if (fee.paidBySite) {
    return view('ready', null, 'Paid by the site', fee.problem || null);
  }
  return view(
    'ready',
    coinAmount(fee.feeLamports, LAMPORT_DECIMALS),
    null,
    fee.problem || null,
  );
};

// A PSBT's fee comes from its review: its inputs and outputs fix it.
const psbtFeeView = fee => {
  if (fee?.state === 'open') {
    return view('ready', null, 'Set by whoever completes the transaction');
  }
  return fee?.state === 'ready'
    ? view(
        'ready',
        coinAmount(fee.sats, SAT_DECIMALS),
        fee.verified ? null : 'Not verified',
      )
    : view('unavailable', null, 'Could not be worked out');
};

const bitcoinFeeView = ({fee}) =>
  view(
    'ready',
    coinAmount(fee.feeSats, SAT_DECIMALS),
    'Estimate',
    fee.problem || null,
  );

const shownFeeView = (method, {fee}) =>
  fee.feeUnits === null
    ? view('ready', null, 'Could not be worked out', fee.problem)
    : view(
        'ready',
        coinAmount(fee.feeUnits, SHOWN_FEES[method].decimals),
        'Estimate',
        fee.problem || null,
      );

const FEE_VIEWS = {
  tron: tronFeeView,
  solana: solanaFeeView,
  bitcoin: bitcoinFeeView,
};

const readNetworkFeeView = input => {
  if (input.method === 'signPsbt') {
    return psbtFeeView(input.requestReview?.fee);
  }
  const chain = feeChainOf(input.method);
  if (!chain || (chain === 'evm' && !evmFeeTx(input))) {
    return null;
  }
  const answer = networkFeeFor(input);
  if (!answer) {
    return view('loading', null, 'Checking…');
  }
  if (chain === 'evm') {
    return evmFeeView(input, answer, input.nativeCoin?.chain_symbol || '');
  }
  if (answer.state !== 'ready' || !answer.fee) {
    return view(answer.state, null, 'Could not be worked out');
  }
  return SHOWN_FEES[input.method]
    ? shownFeeView(input.method, answer)
    : FEE_VIEWS[chain](answer);
};

const networkFeeView = input => {
  const feeView = readNetworkFeeView(input);
  // Nothing to add when there is no fee to charge.
  if (!isSignOnly(input) || !(Number(feeView?.native) > 0)) {
    return feeView;
  }
  return {
    ...feeView,
    note: [feeView.note, SIGN_ONLY_FEE_NOTE].filter(Boolean).join(' · '),
  };
};

const tronFeeWarning = (answer, feeView) => {
  if (feeView.state !== 'ready') {
    return {level: 'warn', reason: TRON_FEE_UNKNOWN_REASON};
  }
  const {fee} = answer;
  if (fee.problem === 'fee_limit') {
    const callerEnergy = fee.energy.needed - fee.energy.byContract;
    return {
      level: 'danger',
      reason: `The site set a fee limit of ${trx(
        fee.feeLimitSun,
      )} TRX, but this transaction needs ${trx(
        callerEnergy * fee.energy.priceSun,
      )} TRX of energy. It would fail and still burn up to ${trx(
        fee.feeLimitSun,
      )} TRX.`,
    };
  }
  if (fee.problem === 'balance') {
    return {
      level: 'danger',
      reason: `Not enough TRX: this transaction needs ${trx(
        fee.totalSun,
      )} TRX with its network fee, and this wallet has ${trx(
        fee.balanceSun,
      )} TRX. ${RUNS_OUT_OF_TRX}`,
    };
  }
  return null;
};

// On EVM and Solana a fee that could not be worked out is not warned about:
// a transaction the wallet cannot pay is refused, not charged.
const evmFeeWarning = (input, answer, symbol) => {
  const fee = answer.state === 'ready' ? evmFeeOf(input, answer) : null;
  if (fee?.problem === EVM_FEE_PROBLEMS.GAS_LIMIT) {
    return {
      level: 'danger',
      reason: `The gas limit of ${wholeNumber(
        fee.gasLimit,
      )} is below the ${wholeNumber(
        fee.gasNeeded,
      )} this transaction needs. It would run out of gas, fail and still cost up to ${coinAmount(
        fee.maxFeeWei,
        WEI_DECIMALS,
      )} ${symbol}.`,
    };
  }
  if (fee?.problem === EVM_FEE_PROBLEMS.BALANCE) {
    return {
      level: 'danger',
      reason: `Not enough ${symbol}: this transaction needs up to ${coinAmount(
        fee.totalWei,
        WEI_DECIMALS,
      )} ${symbol} with its network fee, and this wallet has ${coinAmount(
        fee.balanceWei,
        WEI_DECIMALS,
        false,
      )} ${symbol}.`,
    };
  }
  // A single transaction's own gas limit is checked by its review.
  if (
    input.method === EVM_BATCH_METHOD &&
    fee?.gasNeeded != null &&
    BigInt(fee.gasNeeded) > HIGH_GAS_LIMIT
  ) {
    return {
      level: 'warn',
      reason: `This batch uses about ${wholeNumber(
        fee.gasNeeded,
      )} gas, far more than most transactions need. You pay for the gas used.`,
    };
  }
  return null;
};

const solanaFeeWarning = answer =>
  answer.state === 'ready' &&
  answer.fee?.problem === SOLANA_FEE_PROBLEMS.BALANCE
    ? {
        level: 'danger',
        reason: `Not enough SOL: this transaction needs at least ${coinAmount(
          answer.fee.totalLamports,
          LAMPORT_DECIMALS,
        )} SOL with its network fee, and this wallet has ${coinAmount(
          answer.fee.balanceLamports,
          LAMPORT_DECIMALS,
          false,
        )} SOL.`,
      }
    : null;

const tonFeeWarning = ({state, fee}) => {
  if (state !== 'ready' || fee?.problem !== BALANCE_PROBLEM) {
    return null;
  }
  const {decimals} = SHOWN_FEES.ton_sendMessage;
  return {
    level: 'danger',
    reason: `Not enough TON: this request needs ${coinAmount(
      fee.totalUnits,
      decimals,
    )} TON ${
      fee.feeUnits === null ? 'and the network fee' : 'with its network fee'
    }, and this wallet has ${coinAmount(
      fee.balanceUnits,
      decimals,
      false,
    )} TON.`,
  };
};

const bitcoinFeeWarning = (answer, feeView) => {
  if (feeView.state !== 'ready') {
    return {level: 'warn', reason: BITCOIN_FEE_UNKNOWN_REASON};
  }
  return answer.fee.problem === BITCOIN_FEE_PROBLEMS.BALANCE
    ? {
        level: 'danger',
        reason: `Not enough BTC: this payment needs ${coinAmount(
          answer.fee.totalSats,
          SAT_DECIMALS,
        )} BTC with its network fee, and this wallet has ${coinAmount(
          answer.fee.availableSats,
          SAT_DECIMALS,
          false,
        )} BTC.`,
      }
    : null;
};

const readNetworkFeeWarning = input => {
  const feeView = networkFeeView(input);
  if (!feeView || feeView.state === 'loading') {
    return null;
  }
  const answer = networkFeeFor(input);
  const chain = feeChainOf(input.method);
  if (!chain) {
    return null;
  }
  if (chain === 'tron') {
    return tronFeeWarning(answer, feeView);
  }
  if (chain === 'bitcoin') {
    return bitcoinFeeWarning(answer, feeView);
  }
  if (chain === 'evm') {
    return evmFeeWarning(input, answer, input.nativeCoin?.chain_symbol || '');
  }
  if (chain === 'ton') {
    return tonFeeWarning(answer);
  }
  return chain === 'solana' ? solanaFeeWarning(answer) : null;
};

const networkFeeWarning = input => {
  const warning = readNetworkFeeWarning(input);
  return warning && getWalletConnectNetworkFeeGate(input).needsAcknowledgement
    ? {...warning, reason: `${warning.reason} ${SIGN_ONLY_BALANCE_REASON}`}
    : warning;
};

const buildWarning = (input, assets) => {
  let level = 'none';
  const reasons = [];
  const add = (reviewLevel, list) => {
    if (LEVEL_RANK[reviewLevel] > LEVEL_RANK[level]) {
      level = reviewLevel;
    }
    (list || []).forEach(reason => {
      if (reason && !reasons.includes(reason)) {
        reasons.push(reason);
      }
    });
  };
  if (input.signState === 'blocked') {
    add('danger', [SIGN_BLOCKED_REASON]);
  } else if (input.signState === 'opaque') {
    add('danger', [SIGN_OPAQUE_REASON]);
  }
  if (input.evmReview?.risk) {
    add(input.evmReview.risk.level, input.evmReview.risk.reasons);
  }
  if (input.batchReview) {
    add(
      input.batchReview.level,
      input.batchReview.error ? [input.batchReview.error.message] : [],
    );
    (input.batchReview.calls || []).forEach(call =>
      add(call.risk?.level, call.risk?.reasons),
    );
  }
  if (input.requestReview) {
    add(input.requestReview.level, input.requestReview.reasons);
  }
  const feeWarning = networkFeeWarning(input);
  if (feeWarning) {
    add(feeWarning.level, [feeWarning.reason]);
  }
  const previewed = assets.state === 'ready' && assets.simulated;
  return {
    level,
    reasons: previewed
      ? reasons.map(reason =>
          reason === UNDECODABLE_CALLDATA_WARNING
            ? PREVIEW_UNKNOWN_CALL_REASON
            : reason,
        )
      : reasons,
  };
};

const rawOf = ({evmReview, batchReview, signTypeData, transactionData}) => {
  if (evmReview?.tx) {
    return safeJson(evmReview.tx);
  }
  if (batchReview?.batch) {
    return safeJson(batchReview.batch);
  }
  if (typeof signTypeData === 'string') {
    return signTypeData;
  }
  if (signTypeData !== undefined && signTypeData !== null) {
    return safeJson(signTypeData);
  }
  return safeJson(transactionData?.params ?? null);
};

// A row is one line. A line break in a text of the site stays visible as a
// mark: on the phone the lines after it would look like rows of the wallet.
// So do characters nobody can see.
const markLineBreaks = value =>
  typeof value === 'string'
    ? markHiddenCharacters(value.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ⏎ '))
    : value;
const assetsOnOneLine = assets =>
  assets?.items
    ? {
        ...assets,
        items: assets.items.map(item => ({
          ...item,
          symbol: markLineBreaks(item.symbol),
          name: markLineBreaks(item.name),
        })),
      }
    : assets;
const onOneLine = ({first, more, ...rest}) => {
  const clean = rows =>
    rows?.map(row => ({
      ...row,
      label: markLineBreaks(row.label),
      value: markLineBreaks(row.value),
    }));
  return {...rest, first: clean(first), more: clean(more)};
};

export const UNREADABLE_REQUEST_REASON =
  'This request could not be read, so it cannot be confirmed.';

// A site decides what is in a request. One the wallet cannot show can only be
// rejected; without this the whole page would be gone instead.
const unreadableView = input => {
  const orNull = build => {
    try {
      return build();
    } catch {
      return null;
    }
  };
  return {
    title: 'Request',
    assets: NO_ASSETS,
    details: {
      first: [
        orNull(() => siteRow(input.peer, input.transactionData?.verifyContext)),
        orNull(() => fromRow(input.nativeCoin?.address, input.signerName)),
        orNull(() => networkRow(input.nativeCoin)),
      ].filter(Boolean),
      more: [],
    },
    calls: [],
    warning: {level: 'danger', reasons: [UNREADABLE_REQUEST_REASON]},
    needsAcknowledgement: false,
    blocked: true,
    isUnreadable: true,
    raw: orNull(() => rawOf(input)) ?? '',
    canEditFees: false,
    networkFee: null,
    nativeRate: null,
  };
};

/** Never throws: the windows build it while they render. */
export const buildWalletConnectRequestView = input => {
  try {
    return buildView(input);
  } catch (error) {
    captureError(error, {tags: {area: 'walletconnect', op: 'request_view'}});
    return unreadableView(input ?? {});
  }
};

const buildView = input => {
  const chain = createChainContext(input);
  const {method, evmReview, batchReview, nativeCoin, signerName} = input;
  const site = siteRow(input.peer, input.transactionData?.verifyContext);
  const assets = assetsOnOneLine(buildAssets(input, chain));
  const evmDetails = () =>
    evmCallDetails(withSavedFee(evmReview, input.customFee?.overrides), chain);
  const fromAddress =
    evmReview?.tx?.from || batchReview?.batch?.from || nativeCoin?.address;
  const tail = balanceOf =>
    [
      fromRow(fromAddress, signerName),
      balanceRow(balanceOf),
      networkRow(nativeCoin),
    ].filter(Boolean);

  const callViews = reviewedCalls =>
    (reviewedCalls || []).map((call, index) => {
      const callDetails = evmCallDetails(call, chain);
      return {
        title: `Call ${index + 1}`,
        details: {first: callDetails.rows, more: callDetails.more},
      };
    });

  let details;
  let calls = [];
  if (evmReview?.tx && evmReview.calls) {
    calls = callViews(evmReview.calls);
    const call = evmDetails();
    details = {first: [site, ...tail(null)], more: call.more};
  } else if (evmReview?.tx) {
    const call = evmDetails();
    details = {
      first: [site, ...call.rows, ...tail(call.balanceOf)],
      more: call.more,
    };
  } else if (method === 'wallet_sendCalls') {
    calls = callViews(batchReview?.calls);
    details = {
      first: [
        site,
        ...tail(null),
        {
          key: 'permission',
          label: 'Also changes',
          kind: 'text',
          value: BATCH_PERMISSION_NOTE,
        },
      ],
      more: [methodRow(method)],
    };
  } else {
    const review = reviewRowsDetails(input, chain);
    details = {
      first: [site, ...review.rows, ...tail(review.balanceOf)],
      more: [...review.more, methodRow(method)],
    };
  }

  // The Amount row of an approval the user may edit (the modal decides:
  // helper/walletConnectApprovalEdit + the token check), never a call in a
  // batch.
  if (input.approvalEdit?.offered) {
    details = {
      ...details,
      first: details.first.map(row =>
        row.key === 'amount'
          ? {
              ...row,
              edit: 'approval',
              ...(input.approvalEdit.edited ? {edited: true} : {}),
            }
          : row,
      ),
    };
  }

  return {
    title: titleOf(input),
    assets,
    details: onOneLine(details),
    calls: calls.map(entry => ({...entry, details: onOneLine(entry.details)})),
    warning: buildWarning(input, assets),
    needsAcknowledgement: !!input.gate?.needsAcknowledgement,
    blocked: !!input.gate?.blocked,
    raw: rawOf(input),
    canEditFees:
      EVM_TX_METHODS.includes(method) && !!evmReview?.tx && !evmReview.error,
    networkFee: networkFeeView(input),
    // Today's price of the network's coin, null without one.
    nativeRate: chain.native.rate,
  };
};
