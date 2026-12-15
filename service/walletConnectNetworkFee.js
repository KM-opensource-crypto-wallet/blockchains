/*
 * The exact network fee of a WalletConnect transaction for the request
 * screen, on a chain that charges a failed transaction: on Tron a call that
 * runs out of TRX still burns all the TRX it used, so the screen shows the
 * fee and blocks Confirm when the wallet cannot pay it
 * (helper/tronNetworkFee). Read-only, no keys.
 *
 *   NetworkFee = {requestId, state, fee}
 *   state: 'ready'       – `fee` is a TronNetworkFee
 *                          (TronChain.estimateWalletConnectFee);
 *          'none'        – the method has no fee to read here;
 *          'unavailable' – the transaction is of a kind it cannot price;
 *          'failed'      – the nodes failed or did not answer within 8 s.
 * Never throws.
 */
import {logger} from 'services/logger';

export const WALLET_CONNECT_NETWORK_FEE_TIMEOUT_MS = 8000;
const TRON_METHODS = ['tron_signTransaction', 'tron_sendTransaction'];

export const fetchWalletConnectNetworkFee = async ({
  requestId,
  method,
  chainName,
  transaction,
}) => {
  if (!TRON_METHODS.includes(method)) {
    return {requestId, state: 'none', fee: null};
  }
  const started = Date.now();
  let timer;
  let answer;
  try {
    const {
      TronChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/TronChain');
    const work = TronChain()
      .estimateWalletConnectFee({transaction})
      .then(fee =>
        fee
          ? {requestId, state: 'ready', fee}
          : {requestId, state: 'unavailable', fee: null},
      );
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
      problem: answer.fee?.problem ?? null,
      ms: Date.now() - started,
    });
  } catch (e) {
    // Never let logging change the answer.
  }
  return answer;
};
