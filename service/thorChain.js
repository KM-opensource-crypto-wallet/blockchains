import axios from 'axios';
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
      const [resp, latestBlockResp] = await Promise.all([
        axios.get(getThorTransactionUrl(address)),
        axios.get(thornodeUrl('/thorchain/lastblock')),
      ]);
      const latestBlock = latestBlockResp?.data?.[0]?.thorchain ?? null;
      return resp.data.actions.map(item =>
        parseThorTransaction(item, latestBlock),
      );
    } catch (e) {
      console.error('Error in getThortransaction', e);
      return [];
    }
  },
  getThorTransaction: async txHash => {
    try {
      const [resp, latestBlockResp] = await Promise.all([
        axios.get(midgardUrl(`/v2/actions?txid=${txHash}`)),
        axios.get(thornodeUrl('/thorchain/lastblock')),
      ]);
      const item = resp?.data?.actions?.[0];
      if (!item) {
        return null;
      }
      const latestBlock = latestBlockResp?.data?.[0]?.thorchain ?? null;
      return parseThorTransaction(item, latestBlock);
    } catch (e) {
      console.error('Error in getThortransaction', e);
      return null;
    }
  },
  getTransactionStatus: async txHash => {
    try {
      const resp = await axios.get(midgardUrl(`/v2/actions?txid=${txHash}`));
      return !!resp?.data?.actions?.length;
    } catch (e) {
      console.error('Error in get transaction status', e);
      return false;
    }
  },
};
const getThorTransactionUrl = address => {
  return midgardUrl(`/v2/actions?address=${address}&asset=THOR.RUNE&limit=20`);
};

const parseThorTransaction = (item, latestBlock) => {
  const blockNumber = item?.height ?? null;
  const confirmations =
    blockNumber !== null && latestBlock !== null
      ? latestBlock - blockNumber
      : null;
  return {
    txhash: item?.in?.[0]?.txID,
    from: item?.in?.[0]?.address,
    to: item?.out?.[0]?.address,
    amount: item?.in?.[0]?.coins?.find?.(
      subItem => subItem.asset === 'THOR.RUNE',
    )?.amount,
    timestamp: item?.date?.slice(0, -6),
    status: item?.status?.toUpperCase(),
    blockNumber,
    confirmations,
  };
};
