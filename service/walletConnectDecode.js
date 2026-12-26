/*
 * What the WalletConnect review screen can only learn over the network: for
 * polkadot_signTransaction, the call inside the payload decoded with the
 * chain's metadata; for hedera_signAndExecuteTransaction, the fees the moved
 * tokens charge ({tokenFees: {[tokenId]: fees}}, a token that could not be
 * read is left out); for ton_sendMessage, which token each token account holds
 * ({tokens: {[account]: token}}, the same). Read-only and time-limited; the
 * result only feeds reviewWalletConnectRequest ({decoded}), never the request
 * that is signed.
 */

const decodePolkadot = signTypeData => {
  const {
    PolkadotChain,
  } = require('dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain');
  return PolkadotChain().describeWalletConnectCall({signTypeData});
};

const readHederaTokenFees = async signTypeData => {
  const {
    getHederaMovedTokens,
  } = require('dok-wallet-blockchain-networks/helper/hederaWalletConnect');
  const tokenIds = getHederaMovedTokens(signTypeData);
  if (!tokenIds.length) {
    return null;
  }
  const {HEDERA} = require('dok-wallet-blockchain-networks/service/Hedera');
  const tokenFees = {};
  await Promise.all(
    tokenIds.map(async tokenId => {
      try {
        tokenFees[tokenId] = await HEDERA.getTokenFees(tokenId);
      } catch (e) {
        console.warn('token fees not available', e?.message);
      }
    }),
  );
  return {tokenFees};
};

const readTonTokens = async signTypeData => {
  const {
    getTonTokenAccounts,
  } = require('dok-wallet-blockchain-networks/helper/tonTxReview');
  const accounts = getTonTokenAccounts(signTypeData);
  if (!accounts.length) {
    return null;
  }
  const {
    TonChain,
  } = require('dok-wallet-blockchain-networks/cryptoChain/chains/TonChain');
  return {tokens: await TonChain().readTokensOfAccounts({accounts})};
};

const DECODERS = {
  polkadot_signTransaction: decodePolkadot,
  hedera_signAndExecuteTransaction: readHederaTokenFees,
  ton_sendMessage: readTonTokens,
};

// Methods whose review improves with a decode fetched here.
export const WALLET_CONNECT_DECODED_METHODS = Object.keys(DECODERS);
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
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => resolve(null), WALLET_CONNECT_DECODE_TIMEOUT_MS);
    });
    const decoded = await Promise.race([
      DECODERS[method](signTypeData),
      timeout,
    ]);
    return decoded ?? null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
};
