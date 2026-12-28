import {BlockDaemonAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/BlockDaemon';
import BigNumber from 'bignumber.js';
import {Mempool} from './mempool';
import {collectCoinDetails} from './coinDetails';
import {readWalletTransfer} from './walletTransfer';
import {convertToSmallAmount} from 'dok-wallet-blockchain-networks/helper';
import {IS_SANDBOX} from 'dok-wallet-blockchain-networks/config/config';
import {requireHistory} from 'dok-wallet-blockchain-networks/helper/requireHistory';

const chainName = {
  btc: 'bitcoin',
  bch: 'bitcoincash',
  doge: 'dogecoin',
  ltc: 'litecoin',
};

const network = IS_SANDBOX ? 'testnet' : 'mainnet';

const parseBlockdaemonTransactions = (txs, walletAddresses) =>
  txs
    .map(tx => {
      const eventsOf = type =>
        (tx.events || []).filter(event => event.type === type);
      return {
        hash: tx.id,
        timestamp: tx.date ? new Date(tx.date * 1000) : null,
        status: tx.status === 'completed',
        fee: new BigNumber(eventsOf('fee')[0]?.amount || 0).toString(),
        ...readWalletTransfer({
          inputs: eventsOf('utxo_input').map(({source, amount}) => ({
            address: source,
            value: amount,
          })),
          outputs: eventsOf('utxo_output').map(({destination, amount}) => ({
            address: destination,
            value: amount,
          })),
          walletAddresses,
        }),
        blockNumber: tx?.block_number,
        confirmations: tx?.confirmations,
      };
    })
    .sort(
      (a, b) => (b.timestamp?.getTime() || 0) - (a.timestamp?.getTime() || 0),
    );

export const BlockDaemon = {
  getBalance: async ({chain, address}) => {
    const resp = await BlockDaemonAPI.get(
      `universal/v1/${chainName[chain]}/${network}/account/${address}`,
    );
    return resp?.data?.[0]?.confirmed_balance;
  },

  getTransactions: async ({chain, address, derive_addresses}) => {
    const resp = await BlockDaemonAPI.get(
      `universal/v1/${chainName[chain]}/${network}/account/${address}/txs?order=desc&limit=20`,
    );
    const txs = requireHistory(
      resp?.data?.data ?? (resp?.data?.total === 0 ? [] : null),
    );
    const finalAddresses = Array.isArray(derive_addresses)
      ? derive_addresses
      : [address];
    return parseBlockdaemonTransactions(txs, finalAddresses);
  },

  getUTXO: async ({chain, address}) => {
    const resp = await BlockDaemonAPI.get(
      `universal/v1/${chainName[chain]}/${network}/account/${address}/utxo?spent=false`,
    );
    const data = Array.isArray(resp?.data?.data) ? resp?.data?.data : [];
    return data.map(item => ({
      hash: item?.mined?.tx_id,
      value: item?.value,
      vout: item?.mined?.index,
    }));
  },
  fetchTransactionDetails: async ({chain, transactionData, address}) => {
    try {
      const resp = await BlockDaemonAPI.get(
        `universal/v1/${chainName[chain]}/${network}/account/${address}/utxo?spent=false`,
      );

      const data = Array.isArray(resp?.data?.data) ? resp?.data?.data : [];
      const finalData = await collectCoinDetails({
        coins: transactionData,
        findOutput: coin => {
          const mined = data.find(
            item =>
              item?.mined?.tx_id === coin.txid &&
              Number(item.mined.index) === Number(coin.vout),
          )?.mined;
          return (
            mined && {
              scriptpubkey: mined.meta?.script_type
                ?.toLowerCase()
                ?.includes('witness')
                ? mined.meta.script
                : undefined,
            }
          );
        },
        fetchHex: async txid =>
          (
            await Mempool.fetchTransactionHex({chain, txid})
          )?.data,
      });
      if (!finalData?.length) {
        throw new Error('Something went wrong get transactions in blockdaemon');
      }
      return {status: resp?.status, data: finalData};
    } catch (e) {
      console.error('Error in get getblockdaemonTransactions', e);
      throw e;
    }
  },
  createTransaction: async ({chain, txHex}) => {
    try {
      const resp = await BlockDaemonAPI.post(
        `/tx/v1/${chainName[chain]}-${network}/send`,
        {
          tx: txHex,
        },
      );
      return resp?.data?.id;
    } catch (e) {
      console.error(
        `Error in blockdaemon for create transactions in ${chain} `,
        e?.response?.data,
      );
      throw e;
    }
  },
  getTransaction: async ({chain, transactionId, address, derive_addresses}) => {
    try {
      const resp = await BlockDaemonAPI.get(
        `universal/v1/${chainName[chain]}/${network}/tx/${transactionId}`,
      );
      const tx = resp?.data;
      if (!tx) return null;
      const finalAddresses = address
        ? Array.isArray(derive_addresses)
          ? derive_addresses
          : [address]
        : [];
      const [parsed] = parseBlockdaemonTransactions([tx], finalAddresses);
      return parsed;
    } catch (e) {
      console.error(
        `Error in blockdaemon for get transaction in ${chain}`,
        e?.response?.data,
      );
      throw e;
    }
  },
  getTransactionFees: async ({chain}) => {
    const resp = await BlockDaemonAPI.get(
      `universal/v1/${chainName[chain]}/${network}/tx/estimate_fee`,
    );
    let highestFee = resp?.data?.estimated_fees?.fast || 20;
    if (chain === 'doge' && highestFee?.toString()?.includes('.')) {
      highestFee = Number(convertToSmallAmount(highestFee?.toString(), 8));
    }
    return Math.round(highestFee);
  },
};
