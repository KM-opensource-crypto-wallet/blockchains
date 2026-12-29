import {LitecoinSpaceAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/litecoinSpace';
import BigNumber from 'bignumber.js';
import {BitcoinMempoolAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/bitcoinMempool';
import {collectCoinDetails, isOutputOfCoin, uniqueTxids} from './coinDetails';
import {readWalletTransfer} from './walletTransfer';
import {
  requireAmount,
  requireHistory,
} from 'dok-wallet-blockchain-networks/helper/requireHistory';

const APIProvider = {
  btc: BitcoinMempoolAPI,
  ltc: LitecoinSpaceAPI,
};

const toParty = output => ({
  address: output?.scriptpubkey_address,
  value: output?.value,
});

const parseReadableTransactions = (txs, walletAddresses) =>
  txs
    .map(tx => ({
      hash: tx.txid,
      timestamp: tx.status?.block_time
        ? new Date(tx.status.block_time * 1000)
        : null,
      status: !!tx.status?.confirmed,
      fee: new BigNumber(tx.fee || 0).toString(),
      ...readWalletTransfer({
        inputs: (tx.vin || []).map(input => toParty(input.prevout)),
        outputs: (tx.vout || []).map(toParty),
        walletAddresses,
      }),
      blockNumber: tx.status?.block_height || null,
    }))
    .sort(
      (a, b) => (b.timestamp?.getTime() || 0) - (a.timestamp?.getTime() || 0),
    );

const SEGWIT_TYPES = ['p2wsh', 'p2wpkh', 'p2sh', 'p2tr'];

export const Mempool = {
  getBalance: async ({address, chain}) => {
    const resp = await APIProvider[chain].get(`/address/${address}`);
    const {funded_txo_sum, spent_txo_sum} = resp?.data?.chain_stats ?? {};
    return new BigNumber(requireAmount(funded_txo_sum))
      .minus(requireAmount(spent_txo_sum))
      .toString();
  },
  getTransactions: async ({address, chain, derive_addresses}) => {
    const resp = await APIProvider[chain].get(`/address/${address}/txs`);
    const txs = requireHistory(resp?.data);
    const finalAddresses = Array.isArray(derive_addresses)
      ? derive_addresses
      : [address];
    return parseReadableTransactions(txs, finalAddresses);
  },
  getUTXO: async ({address, chain}) => {
    const resp = await APIProvider[chain].get(`/address/${address}/utxo`);
    const data = Array.isArray(resp?.data) ? resp?.data : [];
    return data.map(item => ({
      hash: item?.txid,
      value: item?.value,
      vout: item?.vout,
    }));
  },
  fetchTransactionHex: async ({txid, chain}) => {
    return await APIProvider[chain].get(`/tx/${txid}/hex`);
  },
  fetchTransactionDetails: async ({transactionData, chain}) => {
    try {
      const txids = uniqueTxids(transactionData);
      const resp = await Promise.all(
        txids.map(txid => APIProvider[chain].get(`/tx/${txid}`)),
      );
      const byTxid = new Map(
        txids.map((txid, index) => [txid, resp[index]?.data]),
      );
      const finalData = await collectCoinDetails({
        coins: transactionData,
        findOutput: coin => {
          const output = byTxid.get(coin.txid)?.vout?.[coin.vout];
          return (
            output &&
            isOutputOfCoin(coin, toParty(output)) && {
              scriptpubkey: SEGWIT_TYPES.some(type =>
                output.scriptpubkey_type?.includes(type),
              )
                ? output.scriptpubkey
                : undefined,
            }
          );
        },
        fetchHex: async txid =>
          (
            await APIProvider[chain].get(`/tx/${txid}/hex`)
          )?.data,
      });

      return {status: resp?.status, data: finalData};
    } catch (e) {
      console.error(`Error in get transactions details ${chain}`, e);
      throw e;
    }
  },
  createTransaction: async ({txHex, chain}) => {
    try {
      const resp = await APIProvider[chain].post('/tx', txHex, {
        headers: {
          'Content-Type': 'text/plain',
        },
      });
      // Plain-text body IS the txid — strip any stray whitespace/newline so
      // downstream hash validation never rejects it.
      return typeof resp?.data === 'string' ? resp.data.trim() : resp?.data;
    } catch (e) {
      console.error(
        `Error in ${chain} for create transactions`,
        e?.response?.data,
      );
      throw e;
    }
  },
  getTransaction: async ({transactionId, chain, address, derive_addresses}) => {
    try {
      const [resp, tipResp] = await Promise.all([
        APIProvider[chain].get(`/tx/${transactionId}`),
        APIProvider[chain].get('/blocks/tip/height').catch(() => null),
      ]);
      const tx = resp?.data;
      if (!tx) return null;
      const finalAddresses = address
        ? Array.isArray(derive_addresses)
          ? derive_addresses
          : [address]
        : [];
      const [parsed] = parseReadableTransactions([tx], finalAddresses);
      const parsedTipHeight = tipResp?.data
        ? parseInt(String(tipResp.data), 10)
        : null;
      const tipHeight = Number.isFinite(parsedTipHeight)
        ? parsedTipHeight
        : null;
      const confirmations =
        tipHeight !== null && parsed.blockNumber !== null
          ? tipHeight - parsed.blockNumber
          : null;
      return {...parsed, confirmations};
    } catch (e) {
      console.error(`Error in ${chain} for get transaction`, e?.response?.data);
      throw e;
    }
  },
  getTransactionFees: async ({chain}) => {
    const resp = await APIProvider[chain].get('/v1/fees/mempool-blocks');
    const blockSize = resp?.data?.[0]?.blockVSize || 1;
    const totalFees = resp?.data?.[0]?.totalFees || 1;
    const fees = Math.round(totalFees / blockSize);
    if (!fees || fees === 1) {
      throw new Error('Invalid fees');
    }
    return Math.round(fees);
  },
};
