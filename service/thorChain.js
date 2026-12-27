import axios from 'axios';
import BigNumber from 'bignumber.js';
import {getRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';

// Base URLs come from the RPC list (config thorchain rpc_urls, replaceable by
// the backend): thorchain_midgard for balances and history, thorchain_api
// (THORNode) for chain constants and the last block.
const thorUrl = (name, path) =>
  `${String(getRPCUrl(name) || '').replace(/\/+$/, '')}${path}`;
const midgardUrl = path => thorUrl('thorchain_midgard', path);
const thornodeUrl = path => thorUrl('thorchain_api', path);

export const ThorChainService = {
  getThorBalance: async address => {
    try {
      const resp = await axios.get(midgardUrl(`/v2/balance/${address}`));
      const coins = resp?.data?.coins;
      const runeBalance =
        coins?.find(item => item.asset === 'THOR.RUNE')?.amount || '0';
      return {status: resp?.status, data: runeBalance};
    } catch (e) {
      console.error('Error in getThorBalance', e);
    }
  },
  getBaseThorFee: async () => {
    try {
      const resp = await axios.get(thornodeUrl('/thorchain/constants'));
      return resp?.data?.int_64_values?.NativeTransactionFee;
    } catch (e) {
      console.error('Error in getThorFee', e);
    }
  },
  getThorTransactions: async address => {
    try {
      const [resp, latestBlock] = await Promise.all([
        axios.get(getThorTransactionUrl(address)),
        getLatestBlock(),
      ]);
      // An action without RUNE from or to this address is not its payment.
      return withoutAnsweredOrders(resp.data.actions, address)
        .map(item => parseThorTransaction(item, latestBlock, address))
        .filter(({isOwn}) => isOwn)
        .slice(0, 20);
    } catch (e) {
      console.error('Error in getThortransaction', e);
      return [];
    }
  },
  getThorTransaction: async (txHash, address) => {
    try {
      const [resp, latestBlock] = await Promise.all([
        axios.get(midgardUrl(`/v2/actions?txid=${txHash}`)),
        getLatestBlock(),
      ]);
      const found = withoutAnsweredOrders(
        resp?.data?.actions ?? [],
        address,
      ).map(item => parseThorTransaction(item, latestBlock, address));
      return found.find(({isOwn}) => isOwn) ?? found[0] ?? null;
    } catch (e) {
      console.error('Error in getThortransaction', e);
      return null;
    }
  },
  // true, false (not there yet) or {status: 'failed'}.
  getTransactionStatus: async txHash => {
    try {
      const resp = await axios.get(midgardUrl(`/v2/actions?txid=${txHash}`));
      const actions = resp?.data?.actions ?? [];
      return actions.some(isFailedAction)
        ? {status: 'failed'}
        : actions.length > 0;
    } catch (e) {
      console.error('Error in get transaction status', e);
      return false;
    }
  },
};
// More than the history shows: calls of contracts are taken out of it.
const getThorTransactionUrl = address => {
  return midgardUrl(`/v2/actions?address=${address}&asset=THOR.RUNE&limit=50`);
};

// Only shown: without it the list still comes.
const getLatestBlock = async () => {
  try {
    const resp = await axios.get(thornodeUrl('/thorchain/lastblock'));
    return resp?.data?.[0]?.thorchain ?? null;
  } catch (e) {
    console.warn('Could not read the last THORChain block', e?.message);
    return null;
  }
};

const isFailedAction = item =>
  item?.status === 'failed' || Number(item?.metadata?.send?.code ?? 0) !== 0;

// A limit order is an action of its own, and what then happened to it (the
// swap, or the money back) is another one of the same transaction. The call of
// a contract that placed it is one too, without the RUNE.
const withoutAnsweredOrders = (actions, address) => {
  const isOrder = item => item?.type === 'limit_swap';
  const txIdOf = item => item?.in?.[0]?.txID;
  const answered = new Set(
    actions
      .filter(item => !isOrder(item) && readOwnPart(item, address).isOwn)
      .map(txIdOf),
  );
  return actions.filter(item => !isOrder(item) || !answered.has(txIdOf(item)));
};

const runeOf = (side, address) =>
  (side ?? [])
    .filter(part => part.address === address)
    .flatMap(({coins}) => coins ?? [])
    .filter(({asset}) => asset === 'THOR.RUNE')
    .reduce((sum, {amount}) => sum.plus(amount), new BigNumber(0));

// What an action moved for this address. `in` is what was paid, `out` what
// came out of it: for several people, and in other coins too (swaps, fees of
// an affiliate, contract calls).
const readOwnPart = (item, address) => {
  const payer = item?.in?.[0]?.address;
  const receiver =
    item?.out?.find(out => !out.affiliate && out.address !== payer)?.address ??
    null;
  const paid = runeOf(item?.in, address);
  // The `out` of a limit order is what it asks for, not what was paid out.
  const got = runeOf(item?.type === 'limit_swap' ? [] : item?.out, address);
  if (paid.isZero() && got.isZero()) {
    return {isOwn: false, from: payer, to: receiver, amount: '0'};
  }
  const isRefund = item?.type === 'refund' && paid.gt(0);
  if (isRefund || paid.eq(got)) {
    // Money that came back, or a payment to the own address.
    const amount = paid.toFixed();
    return {isOwn: true, isRefund, from: address, to: address, amount};
  }
  const change = got.minus(paid);
  return {
    isOwn: true,
    from: change.gt(0) ? payer : address,
    to: change.gt(0) ? address : receiver,
    amount: change.abs().toFixed(),
  };
};

const parseThorTransaction = (item, latestBlock, address) => {
  const blockNumber = item?.height ?? null;
  const confirmations =
    blockNumber !== null && latestBlock !== null
      ? latestBlock - blockNumber
      : null;
  const {isRefund, ...own} = readOwnPart(item, address);
  const outcome = isFailedAction(item) ? 'FAILED' : item?.status?.toUpperCase();
  return {
    txhash: item?.in?.[0]?.txID,
    ...own,
    // Nanoseconds.
    timestamp: item?.date ? Number(item.date.slice(0, -6)) : undefined,
    status: isRefund && outcome === 'SUCCESS' ? 'RETURNED' : outcome,
    blockNumber,
    confirmations,
  };
};
