/*
 * Network figures for the WalletConnect review of an EVM transaction whose
 * gas price the site set: what the node estimates the gas to be and what the
 * network currently charges. Read-only; the result only feeds
 * reviewEvmFeeEstimate (helper/evmTxReview), never the transaction itself.
 * `customRpcUrl`: the wallet's own node, asked instead of ours.
 */
import {isEvmFeeSetBySite} from 'dok-wallet-blockchain-networks/helper/evmTxReview';

// The review screen waits for this before Approve is enabled, so it is
// bounded: after the limit the fee is treated as "could not be worked out".
export const WALLET_CONNECT_FEE_ESTIMATE_TIMEOUT_MS = 6000;

/**
 * Resolves {gasLimit, gasPrice, maxFeePerGas, maxPriorityFeePerGas,
 * baseFeePerGas} (decimal strings or null), or null when the site set no price,
 * the chain is unknown, no node answered or the time limit passed. Never rejects.
 */
export const fetchEvmWalletConnectFeeEstimate = async ({
  chain_name,
  tx,
  customRpcUrl,
}) =>
  isEvmFeeSetBySite(tx) ? estimateWithin({chain_name, tx, customRpcUrl}) : null;

/**
 * What Advanced starts from, whoever set the fee: {gasLimit, gasPrice,
 * maxFeePerGas, maxPriorityFeePerGas, nonce} (decimal strings or null), or
 * null when the chain is unknown, no node answered or the time limit passed.
 * Read-only. Never rejects.
 */
export const fetchEvmWalletConnectFeeDefaults = async ({
  chain_name,
  tx,
  customRpcUrl,
}) => (tx ? estimateWithin({chain_name, tx, customRpcUrl}) : null);

const estimateWithin = async ({chain_name, tx, customRpcUrl}) => {
  if (!chain_name) {
    return null;
  }
  let timer;
  try {
    const {
      EVMChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
    const timeout = new Promise(resolve => {
      timer = setTimeout(
        () => resolve(null),
        WALLET_CONNECT_FEE_ESTIMATE_TIMEOUT_MS,
      );
    });
    const estimate = await Promise.race([
      EVMChain(chain_name, undefined, customRpcUrl).estimateWalletConnectTx({
        tx,
      }),
      timeout,
    ]);
    return estimate ?? null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
};
