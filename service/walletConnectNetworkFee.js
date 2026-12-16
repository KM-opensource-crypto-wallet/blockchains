/*
 * The network fee of a WalletConnect transaction for the request screen, and
 * whether the wallet can pay it. Read-only, no keys.
 *
 *   NetworkFee = {requestId, state, fee}
 *   state: 'ready'       – `fee` is
 *                            Tron: a TronNetworkFee
 *                              (TronChain.estimateWalletConnectFee,
 *                              helper/tronNetworkFee);
 *                            EVM (eth_sendTransaction / eth_signTransaction):
 *                              the network figures
 *                              (EVMChain.estimateWalletConnectFee), priced by
 *                              the screen with helper/evmNetworkFee so a
 *                              saved Advanced setting is priced too;
 *                            Solana: a SolanaNetworkFee
 *                              (SolanaChain.estimateWalletConnectFee,
 *                              helper/solanaNetworkFee);
 *                            Bitcoin (sendTransfer): a BitcoinTransferFee
 *                              (BitcoinChain.estimateWalletConnectFee,
 *                              helper/bitcoinNetworkFee) over
 *                              `bitcoinAddresses`, the account's addresses;
 *          'none'        – the method has no fee to read here (a PSBT's is in
 *                          its review);
 *          'unavailable' – the transaction is of a kind it cannot price;
 *          'failed'      – the nodes failed or did not answer within 8 s.
 * Never throws.
 */
import {logger} from 'services/logger';
import {computeEvmNetworkFee} from 'dok-wallet-blockchain-networks/helper/evmNetworkFee';

export const WALLET_CONNECT_NETWORK_FEE_TIMEOUT_MS = 8000;
const TRON_METHODS = ['tron_signTransaction', 'tron_sendTransaction'];
const EVM_METHODS = ['eth_sendTransaction', 'eth_signTransaction'];
const SOLANA_METHODS = [
  'solana_signTransaction',
  'solana_signAndSendTransaction',
  'solana_signAllTransactions',
];

// Resolves the fee, null when the request cannot be priced; throws when the
// nodes failed. `failedWhenNull`: a null answer means no node answered.
const readerFor = ({
  method,
  chainName,
  transaction,
  evmTx,
  account,
  bitcoinAddresses,
}) => {
  if (TRON_METHODS.includes(method)) {
    return {
      read: () => {
        const {
          TronChain,
        } = require('dok-wallet-blockchain-networks/cryptoChain/chains/TronChain');
        return TronChain().estimateWalletConnectFee({transaction});
      },
      failedWhenNull: false,
    };
  }
  if (EVM_METHODS.includes(method)) {
    return {
      read: async () => {
        if (!evmTx || !chainName) {
          return undefined;
        }
        const {
          EVMChain,
        } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
        return EVMChain(chainName).estimateWalletConnectFee({tx: evmTx});
      },
      failedWhenNull: true,
    };
  }
  if (SOLANA_METHODS.includes(method)) {
    return {
      read: async () => {
        const transactions =
          method === 'solana_signAllTransactions'
            ? transaction?.transactions
            : [transaction?.transaction];
        if (
          !account ||
          !Array.isArray(transactions) ||
          !transactions.length ||
          !transactions.every(tx => typeof tx === 'string' && tx)
        ) {
          return undefined;
        }
        const {
          SolanaChain,
        } = require('dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain');
        return SolanaChain().estimateWalletConnectFee({transactions, account});
      },
      failedWhenNull: false,
    };
  }
  if (method === 'sendTransfer') {
    return {
      read: () => {
        const {
          BitcoinChain,
        } = require('dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain');
        return BitcoinChain().estimateWalletConnectFee({
          signTypeData: transaction,
          chain_name: chainName,
          addresses: bitcoinAddresses,
        });
      },
      failedWhenNull: false,
    };
  }
  return null;
};

const problemOf = (method, fee, evmTx) => {
  if (!fee) {
    return null;
  }
  if (EVM_METHODS.includes(method)) {
    return computeEvmNetworkFee({tx: evmTx, ...fee})?.problem ?? null;
  }
  return fee.problem ?? null;
};

export const fetchWalletConnectNetworkFee = async ({
  requestId,
  method,
  chainName,
  transaction,
  evmTx,
  account,
  bitcoinAddresses,
}) => {
  const reader = readerFor({
    method,
    chainName,
    transaction,
    evmTx,
    account,
    bitcoinAddresses,
  });
  if (!reader) {
    return {requestId, state: 'none', fee: null};
  }
  const started = Date.now();
  let timer;
  let answer;
  try {
    const work = Promise.resolve(reader.read()).then(fee => {
      if (fee) {
        return {requestId, state: 'ready', fee};
      }
      return {
        requestId,
        // undefined: nothing to price; null: as the reader defines it.
        state: fee === null && reader.failedWhenNull ? 'failed' : 'unavailable',
        fee: null,
      };
    });
    const timeout = new Promise(resolve => {
      timer = setTimeout(
        () => resolve({requestId, state: 'failed', fee: null}),
        WALLET_CONNECT_NETWORK_FEE_TIMEOUT_MS,
      );
    });
    answer = await Promise.race([work, timeout]);
  } catch (e) {
    answer = {requestId, state: 'failed', fee: null};
  } finally {
    clearTimeout(timer);
  }
  try {
    logger.info('walletconnect.network_fee', {
      chain: chainName,
      method,
      state: answer.state,
      problem: problemOf(method, answer.fee, evmTx),
      ms: Date.now() - started,
    });
  } catch (e) {
    // Never let logging change the answer.
  }
  return answer;
};
