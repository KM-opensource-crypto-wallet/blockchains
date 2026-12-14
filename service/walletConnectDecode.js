/*
 * What the WalletConnect review screen can only learn over the network: for
 * polkadot_signTransaction, the call inside the payload decoded with the
 * chain's metadata. Read-only and time-limited; the result only feeds
 * reviewWalletConnectRequest ({decoded}), never the request that is signed.
 */

// Methods whose review improves with a decode fetched here.
export const WALLET_CONNECT_DECODED_METHODS = ['polkadot_signTransaction'];
export const WALLET_CONNECT_DECODE_TIMEOUT_MS = 8000;

/**
 * Resolves the decoded request, or null when the method needs none, no node
 * answered, it could not be decoded, or the time limit passed. Never rejects.
 */
export const fetchWalletConnectDecodedRequest = async ({
  method,
  signTypeData,
}) => {
  if (!WALLET_CONNECT_DECODED_METHODS.includes(method)) {
    return null;
  }
  let timer;
  try {
    const {
      PolkadotChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain');
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => resolve(null), WALLET_CONNECT_DECODE_TIMEOUT_MS);
    });
    const decoded = await Promise.race([
      PolkadotChain().describeWalletConnectCall({signTypeData}),
      timeout,
    ]);
    return decoded ?? null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
};
