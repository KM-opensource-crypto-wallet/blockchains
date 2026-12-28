import {BlockCypherAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/blockCypher';
import BigNumber from 'bignumber.js';
import {collectCoinDetails, isOutputOfCoin} from './coinDetails';
import {readWalletTransfer} from './walletTransfer';
import {requireHistory} from 'dok-wallet-blockchain-networks/helper/requireHistory';

const toParties = (list, valueField) =>
  (Array.isArray(list) ? list : []).map(item => ({
    address: item?.addresses?.[0],
    value: item?.[valueField],
  }));

const readTransfer = (item, walletAddresses) =>
  readWalletTransfer({
    inputs: toParties(item?.inputs, 'output_value'),
    outputs: toParties(item?.outputs, 'value'),
    walletAddresses,
  });

export const BlockCypher = {
  getBalance: async ({chain, address}) => {
    const resp = await BlockCypherAPI.get(
      `/v1/${chain}/main/addrs/${address}/balance`,
    );
    return resp?.data?.final_balance?.toString();
  },

  getTransactions: async ({chain, address}) => {
    const resp = await BlockCypherAPI.get(
      `/v1/${chain}/main/addrs/${address}/full?limit=20`,
    );
    // An address that was never used can come without the list.
    const txs = requireHistory(
      resp?.data?.txs ?? (resp?.data?.final_n_tx === 0 ? [] : null),
    );
    return txs.map(item => ({
      hash: item?.hash,
      status: !!item?.confirmed,
      timestamp: new Date(item?.received), //new Date(transaction.raw_data.timestamp),
      ...readTransfer(item, [address]),
    }));
  },

  getUTXO: async ({chain, address}) => {
    const resp = await BlockCypherAPI.get(
      `/v1/${chain}/main/addrs/${address}?unspentOnly=true`,
    );
    const data = Array.isArray(resp?.data?.txrefs) ? resp?.data?.txrefs : [];
    return data.map(item => ({
      hash: item?.tx_hash,
      value: item?.value,
      vout: item?.tx_output_n,
    }));
  },
  fetchTransactionDetails: async ({chain, transactionData}) => {
    try {
      const resp = await Promise.all(
        transactionData.map(item =>
          BlockCypherAPI.get(
            `/v1/${chain}/main/txs/${item.txid}?outstart=${item?.vout || 0}`,
          ),
        ),
      );

      const finalData = await collectCoinDetails({
        coins: transactionData,
        // Asked per coin, from its own output on.
        findOutput: coin => {
          const output = resp[
            transactionData.indexOf(coin)
          ]?.data?.outputs?.find(item =>
            isOutputOfCoin(coin, {
              value: item?.value,
              address: item?.addresses?.[0],
            }),
          );
          return (
            output && {
              scriptpubkey: [
                'pay-to-witness-pubkey-hash',
                'pay-to-witness-script-hash',
              ].includes(output.script_type)
                ? output.script
                : undefined,
            }
          );
        },
        fetchHex: async txid =>
          (
            await BlockCypherAPI.get(
              `/v1/${chain}/main/txs/${txid}?includeHex=true`,
            )
          )?.data?.hex,
      });
      if (!finalData?.length) {
        throw new Error('Something went wrong get transactions in blockcypher');
      }
      return {status: resp?.status, data: finalData};
    } catch (e) {
      console.error('Error in get getBlockcypherTransactions', e);
      throw e;
    }
  },
  createTransaction: async ({chain, txHex}) => {
    try {
      const resp = await BlockCypherAPI.post(
        `/v1/${chain}/main/txs/push`,
        JSON.stringify({tx: txHex}),
        {
          headers: {
            'Content-Type': 'text/plain',
          },
        },
      );
      return resp?.data?.tx?.hash;
    } catch (e) {
      console.error(
        `Error in Blockcypher for create transactions in ${chain} `,
        e?.response?.data,
      );
      throw e;
    }
  },
  getTransaction: async ({chain, transactionId, address, derive_addresses}) => {
    try {
      const resp = await BlockCypherAPI.get(
        `/v1/${chain}/main/txs/${transactionId}`,
      );
      const item = resp?.data;
      if (!item) return null;
      const finalAddresses = address
        ? Array.isArray(derive_addresses)
          ? derive_addresses
          : [address]
        : [];
      return {
        hash: item?.hash,
        timestamp: new Date(item?.received),
        status: !!item?.confirmed,
        fee: new BigNumber(item?.fees || 0).toString(),
        ...readTransfer(item, finalAddresses),
        blockNumber: item?.block_height > 0 ? item.block_height : null,
        confirmations: item?.confirmations ?? null,
      };
    } catch (e) {
      console.error(
        `Error in Blockcypher for get transaction in ${chain}`,
        e?.response?.data,
      );
      throw e;
    }
  },
  getTransactionFees: async ({chain}) => {
    const resp = await BlockCypherAPI.get(`/v1/${chain}/main`);
    const highestFee = resp?.data?.high_fee_per_kb || 15360;
    return Math.round(highestFee / 1024);
  },
};
