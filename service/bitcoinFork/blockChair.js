import {BlockChairAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/blockChair';
import BigNumber from 'bignumber.js';
import {IS_SANDBOX} from 'dok-wallet-blockchain-networks/config/config';
import {collectCoinDetails, isOutputOfCoin, uniqueTxids} from './coinDetails';
import {readWalletTransfer} from './walletTransfer';
import {requireHistory} from 'dok-wallet-blockchain-networks/helper/requireHistory';

const chainName = {
  btc: IS_SANDBOX ? 'bitcoin/testnet' : 'bitcoin',
  bch: 'bitcoin-cash',
  doge: 'dogecoin',
  ltc: 'litecoin',
  zec: 'zcash',
};

// Blockchair writes '2026-12-26 18:30:00' and means UTC. Without saying so the
// phone would read it as its own time.
const readBlockchairTime = time =>
  new Date(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time)
      ? `${time.replace(' ', 'T')}Z`
      : time,
  );

const toParties = list =>
  (list || []).map(({recipient, value}) => ({address: recipient, value}));

export const parseBlockchainTransactions = (txs, walletAddresses) =>
  txs
    .map(tx => ({
      hash: tx.transaction?.hash,
      timestamp: tx.transaction?.time
        ? readBlockchairTime(tx.transaction.time)
        : null,
      status: tx.transaction?.block_id > 0, // Blockchair uses block_id -1 for mempool txs
      fee: new BigNumber(tx.transaction?.fee || 0).toString(),
      ...readWalletTransfer({
        inputs: toParties(tx.inputs),
        outputs: toParties(tx.outputs),
        walletAddresses,
      }),
      blockNumber:
        tx.transaction?.block_id > 0 ? tx.transaction.block_id : null,
    }))
    .sort(
      (a, b) => (b.timestamp?.getTime() || 0) - (a.timestamp?.getTime() || 0),
    );

export const BlockChair = {
  getBalance: async ({chain, address}) => {
    const resp = await BlockChairAPI.get(
      `${chainName[chain]}/dashboards/address/${address}`,
      {
        params: {
          limit: '0,0',
        },
      },
    );
    return resp?.data?.data?.[address]?.address?.balance;
  },

  getTransactions: async ({chain, address, derive_addresses}) => {
    const finalAddresses =
      Array.isArray(derive_addresses) && derive_addresses?.length > 1
        ? derive_addresses
        : [address];

    let txIds;
    if (chain === 'zec') {
      // Blockchair's free tier returns 402 ("requires an API token") on the
      // batch dashboards/addresses endpoint for zcash specifically, even for
      // a single address. The singular dashboards/address endpoint is not
      // paywalled and already includes that address's transaction ids.
      const addressResps = await Promise.all(
        finalAddresses.map(addr =>
          BlockChairAPI.get(`${chainName[chain]}/dashboards/address/${addr}`, {
            params: {limit: '20,0'},
          }),
        ),
      );
      const idSet = new Set();
      addressResps.forEach((resp, index) => {
        const answer = resp?.data?.data?.[finalAddresses[index]];
        requireHistory(
          answer?.transactions ?? (answer?.address ? [] : null),
        ).forEach(id => idSet.add(id));
      });
      txIds = Array.from(idSet);
    } else {
      const addressStr = finalAddresses.join(',');
      const resp = await BlockChairAPI.get(
        `${chainName[chain]}/dashboards/addresses/${addressStr}`,
        {
          params: {
            limit: '20,0',
          },
        },
      );
      const answer = resp?.data?.data;
      txIds = requireHistory(answer?.transactions ?? (answer?.set ? [] : null));
    }

    const chunks = [];
    for (let i = 0; i < txIds.length; i += 10) {
      chunks.push(txIds.slice(i, i + 10).join(','));
    }
    const transactionResps = await Promise.all(
      chunks.map(chunk =>
        BlockChairAPI.get(
          `${chainName[chain]}/dashboards/transactions/${chunk}`,
        ),
      ),
    );
    const txs = transactionResps.flatMap(r =>
      Object.values(r?.data?.data || {}),
    );
    return parseBlockchainTransactions(txs, finalAddresses);
  },

  getUTXO: async ({chain, address}) => {
    const resp = await BlockChairAPI.get(
      `${chainName[chain]}/dashboards/address/${address}`,
      {
        params: {
          limit: '0,100',
        },
      },
    );
    const utxos = resp?.data?.data?.[address]?.utxo;
    const data = Array.isArray(utxos) ? utxos : [];
    return data.map(item => ({
      hash: item?.transaction_hash,
      value: item?.value,
      vout: item?.index,
    }));
  },
  fetchTransactionDetails: async ({chain, transactionData}) => {
    try {
      const txids = uniqueTxids(transactionData);
      const chunks = [];
      for (let i = 0; i < txids.length; i += 10) {
        chunks.push(txids.slice(i, i + 10).join(','));
      }
      const resp = await Promise.all(
        chunks.map(item =>
          BlockChairAPI.get(
            `${chainName[chain]}/dashboards/transactions/${item}`,
          ),
        ),
      );
      const byTxid = Object.assign(
        {},
        ...resp.map(item => item?.data?.data || {}),
      );
      const finalData = await collectCoinDetails({
        coins: transactionData,
        findOutput: coin => {
          const output = byTxid[coin.txid]?.outputs?.find(
            item =>
              Number(item.index) === Number(coin.vout) &&
              isOutputOfCoin(coin, {
                value: item.value,
                address: item.recipient,
              }),
          );
          return (
            output && {
              scriptpubkey: output.type?.includes('witness')
                ? output.script_hex
                : undefined,
            }
          );
        },
        fetchHex: async txid => {
          const hexResp = await BlockChairAPI.get(
            `${chainName[chain]}/raw/transaction/${txid}`,
          );
          return Object.values(hexResp?.data?.data || {})[0]?.raw_transaction;
        },
      });
      if (!finalData?.length) {
        throw new Error('not found input data in blockchair');
      }
      return {status: resp?.status, data: finalData};
    } catch (e) {
      console.error('Error in get getBlockChairTransactions', e);
      throw e;
    }
  },
  createTransaction: async ({chain, txHex}) => {
    try {
      const resp = await BlockChairAPI.post(
        `${chainName[chain]}/push/transaction`,
        {
          data: txHex,
        },
      );
      return resp?.data?.data?.transaction_hash;
    } catch (e) {
      console.error(
        `Error in BlockChair for create transactions in ${chain} `,
        e?.response?.data,
      );
      throw e;
    }
  },
  getTransaction: async ({chain, transactionId, address, derive_addresses}) => {
    try {
      const resp = await BlockChairAPI.get(
        `${chainName[chain]}/dashboards/transaction/${transactionId}`,
      );
      const txData = resp?.data?.data?.[transactionId];
      if (!txData) return null;
      const finalAddresses = address
        ? Array.isArray(derive_addresses)
          ? derive_addresses
          : [address]
        : [];
      const [parsed] = parseBlockchainTransactions([txData], finalAddresses);
      return parsed;
    } catch (e) {
      console.error(
        `Error in BlockChair for get transaction in ${chain}`,
        e?.response?.data,
      );
      throw e;
    }
  },
  getTransactionFees: async ({chain}) => {
    const resp = await BlockChairAPI.get(`${chainName[chain]}/stats`);
    const suggesterFee =
      resp?.data?.data?.suggested_transaction_fee_per_byte_sat || 20;
    return Math.round(suggesterFee);
  },
};
