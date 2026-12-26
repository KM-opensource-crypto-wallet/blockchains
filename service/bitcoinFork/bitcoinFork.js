import {BlockCypher} from 'dok-wallet-blockchain-networks/service/bitcoinFork/blockCypher';
import {Mempool} from './mempool';
import {commonRetryFunc} from '../../helper';
import {isAlreadyKnownError} from '../../helper/bitcoinBroadcast';
import {broadcastToServers, isServerRefusal} from '../../helper/sendErrors';
import {BlockDaemon} from './blockDaemon';
import {BlockChair} from './blockChair';
import {PremiumBlockChair} from './premiumBlockChair';
import {Cipherscan} from './cipherscan';

const providerName = {
  ltc: [
    'LitecoinPremiumBlockChair',
    'LitecoinSpace',
    'LitecoinBlockCypher',
    'LitecoinBlockChair',
    'LitecoinBlockDaemon',
  ],
  btc: [
    'BitcoinPremiumBlockChair',
    'BitcoinMempool',
    'BitcoinBlockChair',
    'BitcoinBlockDaemon',
  ],
  doge: [
    'DogePremiumBlockChair',
    'DogeBlockChair',
    'DogeBlockCypher',
    'DogeBlockDaemon',
  ],
  bch: [
    'BCHPremiumBlockChair',
    'BCHBlockChair',
    'BCHBlockDaemon',
    'BCHMempool',
  ],
  zec: ['ZcashPremiumBlockChair', 'ZcashCipherscan', 'ZcashBlockChair'],
};
const providers = {
  ltc: [PremiumBlockChair, Mempool, BlockCypher, BlockChair, BlockDaemon],
  btc: [PremiumBlockChair, Mempool, BlockChair, BlockDaemon],
  doge: [PremiumBlockChair, BlockChair, BlockCypher, BlockDaemon],
  bch: [PremiumBlockChair, BlockChair, BlockDaemon],
  zec: [PremiumBlockChair, Cipherscan, BlockChair],
};

export const BitcoinFork = {
  getBalance: ({chain, address}) =>
    commonRetryFunc(
      providers[chain],
      async provider => {
        return await provider.getBalance({chain, address});
      },
      '0',
      providerName[chain],
    ),
  // Throws when no server answered, where getBalance says 0.
  getBalanceOrThrow: ({chain, address}) =>
    commonRetryFunc(
      providers[chain],
      async provider => {
        const balance = await provider.getBalance({chain, address});
        if (balance == null || !Number.isFinite(Number(balance))) {
          throw new Error('The server did not answer with a balance');
        }
        return balance;
      },
      undefined,
      providerName[chain],
    ),
  getTransactions: ({chain, address, derive_addresses}) =>
    commonRetryFunc(
      providers[chain],
      async provider => {
        return await provider.getTransactions({
          chain,
          address,
          derive_addresses,
        });
      },
      [],
      providerName[chain],
    ),
  getUTXO: ({chain, address}) =>
    commonRetryFunc(
      providers[chain],
      async provider => {
        return await provider.getUTXO({chain, address});
      },
      null,
      providerName[chain],
    ),
  fetchTransactionDetails: ({chain, transactionData, address}) =>
    commonRetryFunc(
      providers[chain],
      async provider => {
        return await provider.fetchTransactionDetails({
          chain,
          transactionData,
          address,
        });
      },
      null,
      providerName[chain],
    ),
  getTransactionFees: ({chain}) =>
    commonRetryFunc(
      providers[chain],
      async provider => {
        return await provider.getTransactionFees({chain});
      },
      null,
      providerName[chain],
    ),
  // The id of the transaction, or an error: the last provider's own reason
  // (bad-txns-*, insufficient fee, etc.) when every one of them refused it,
  // else one marked as maybe sent. `txid` is the id of the signed bytes.
  createTransaction: ({chain, txHex, txid}) =>
    broadcastToServers(
      providers[chain],
      async provider => {
        try {
          const answer = await provider.createTransaction({chain, txHex});
          if (typeof answer !== 'string' || !answer) {
            throw new Error('The server did not name the transaction');
          }
          return answer;
        } catch (e) {
          if (txid && isAlreadyKnownError(e)) {
            return txid;
          }
          throw e;
        }
      },
      isServerRefusal,
      txid,
    ),
  getTransaction: ({chain, transactionId, address, derive_addresses}) =>
    commonRetryFunc(
      providers[chain],
      async provider => {
        return await provider.getTransaction({
          chain,
          transactionId,
          address,
          derive_addresses,
        });
      },
      null,
      providerName[chain],
    ),
};
