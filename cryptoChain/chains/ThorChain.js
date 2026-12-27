import {assetAmount, assetToBase} from '@xchainjs/xchain-util';
import {decode} from 'bech32-buffer';
import {ThorChainService} from 'dok-wallet-blockchain-networks/service/thorChain';
import {getRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {
  getExplorerTxUrl,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {
  markMaybeSent,
  refuseOtherWalletPhrase,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';

export const THOR_FEE_UNKNOWN_MESSAGE =
  'The network fee could not be read. Check your connection and try again.';

const THOR_BROADCAST_FAILED = /can not broadcast transaction/i;

export const ThorChain = () => {
  return {
    isValidAddress: ({address}) => {
      try {
        return decode(address).prefix === 'thor';
      } catch {
        return false;
      }
    },
    getBalance: async ({address}) => {
      try {
        const resp = await ThorChainService.getThorBalance(address);
        return resp?.data.toString();
      } catch (e) {
        console.error('error in get balance from ThorChain', e);
        return '0';
      }
    },

    getEstimateFee: async () => {
      try {
        const fee = await ThorChainService.getBaseThorFee();
        // The network always takes its fee: without the number Max would send
        // too much, and the screen would promise a free payment.
        if (!(Number(fee) > 0)) {
          throw new Error(THOR_FEE_UNKNOWN_MESSAGE);
        }
        const parseFee = parseBalance(fee, 8);
        return {
          fee: parseFee?.toString(),
        };
      } catch (e) {
        console.error('Error in thor gas fee', e);
        throw e;
      }
    },
    send: async ({from, to, amount, phrase, memo}) => {
      return new Promise((resolve, reject) => {
        setTimeout(async () => {
          try {
            const {
              AssetRuneNative,
              Client,
            } = require('@xchainjs/xchain-thorchain');
            const {Network} = require('@xchainjs/xchain-client');
            // The library's built-in nodes are not used: their hosts are gone
            // in some versions. The RPC list's node is the only one.
            const thorClient = new Client({
              phrase,
              network: Network.Mainnet,
              clientUrls: {[Network.Mainnet]: [getRPCUrl('thorchain_rpc')]},
            });
            refuseOtherWalletPhrase(await thorClient.getAddressAsync(), from);
            const finalAmount = assetToBase(assetAmount(amount, 8));
            const txid = await thorClient.transfer({
              amount: finalAmount,
              recipient: to,
              memo: memo || '',
              asset: AssetRuneNative,
            });
            resolve(txid);
          } catch (e) {
            console.error('Error in send ThorChain transaction', e);
            // The library signs and broadcasts in one call, and its
            // roundRobinBroadcast catches every node error (a refusal, or a
            // lost answer with its txId) and throws "Can not broadcast
            // transaction" instead. Either way the signed transaction may
            // have reached the node. An error before that keeps its meaning.
            const broadcastFailed =
              typeof e?.txId === 'string' ||
              THOR_BROADCAST_FAILED.test(e?.message ?? '');
            reject(broadcastFailed ? markMaybeSent(e) : e);
          }
        }, 600);
      });
    },

    getTransactions: async ({address}) => {
      try {
        const transactions = await ThorChainService.getThorTransactions(
          address,
        );
        return transactions.map(item => {
          const txHash = item?.txhash;
          return {
            amount: item?.amount,
            link: txHash,
            url: getExplorerTxUrl('thorchain', txHash),
            status: item?.status || 'PENDING',
            date: item?.timestamp, //new Date(transaction.raw_data.timestamp),
            from: item?.from,
            to: item?.to,
            totalCourse: '0$',
            transactionType: 'regular',
            blockNumber: item.blockNumber,
            confirmations: item.confirmations,
          };
        });
      } catch (e) {
        console.error('error getting transactions for ThorChain', e);
        return [];
      }
    },
    getTransaction: async ({txHash, address}) => {
      try {
        const transaction = await ThorChainService.getThorTransaction(
          txHash,
          address,
        );
        if (transaction) {
          return {
            data: {
              isStatusOnly: !transaction.isOwn,
              amount: transaction.amount,
              link: txHash,
              url: getExplorerTxUrl('thorchain', txHash),
              status: transaction?.status || 'PENDING',
              date: transaction?.timestamp, //new Date(transaction.raw_data.timestamp),
              from: transaction?.from,
              to: transaction?.to,
              totalCourse: '0$',
              blockNumber: transaction.blockNumber,
              confirmations: transaction.confirmations,
            },
          };
        }
        return {data: null};
      } catch (e) {
        console.error('error getting transactions for ThorChain', e);
        return {data: null};
      }
    },

    waitForConfirmation: async ({
      transaction,
      interval = 3000,
      retries = 5,
    }) => {
      const transactionID = transaction;
      if (!transactionID) {
        console.error('No transaction id found for thorchain');
        return null;
      }
      return new Promise((resolve, reject) => {
        let numberOfRetries = 0;
        let timer = setInterval(async () => {
          try {
            numberOfRetries += 1;
            const response = await ThorChainService.getTransactionStatus(
              transactionID,
            );
            if (response) {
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
    },
  };
};
