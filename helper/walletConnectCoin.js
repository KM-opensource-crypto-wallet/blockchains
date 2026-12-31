/*
 * Pure helpers for executing an approved WalletConnect session_request
 * (redux/wallets/walletsSlice.js `walletConnect` thunk). Kept free of
 * react-native imports so they can be unit tested in a node environment.
 */

import {isPhrase} from 'dok-wallet-blockchain-networks/helper/secretForms';
import {isMaybeSent} from 'dok-wallet-blockchain-networks/helper/sendErrors';

const WALLET_CONNECT_GENERIC_ERROR_CODE = 5000;
const MAYBE_SENT_SITE_MESSAGE =
  'The network did not answer. The transaction may have been sent: check the history of the account before you send it again.';

/**
 * The wallet coin a session_request runs against: the native coin of the
 * session chain, preferring the one whose address matches the session account.
 * The address match is a tie-breaker only (Hedera sessions carry `0.0.N` while
 * the coin stores the EVM address), and there is deliberately no fallback to
 * another chain's coin.
 */
export const resolveWalletConnectCoin = ({
  walletCoins = [],
  chain_name,
  walletAddress,
}) => {
  if (!chain_name) {
    return null;
  }
  const nativeCoins = walletCoins.filter(
    coin => coin?.chain_name === chain_name && coin?.type === 'coin',
  );
  const address = walletAddress?.toLowerCase();
  return (
    nativeCoins.find(
      coin => address && coin?.address?.toLowerCase() === address,
    ) ||
    nativeCoins[0] ||
    null
  );
};

/**
 * A chain may serve two CAIP-2 namespaces (Hedera: `hedera:*` natively and
 * `eip155:*` through its JSON-RPC relay). `chain.evm` is the executor for the
 * eip155 methods; everything else runs on the chain itself.
 */
export const getWalletConnectExecutor = (chain, chainId) =>
  typeof chainId === 'string' && chainId.startsWith('eip155:') && chain?.evm
    ? chain.evm
    : chain;

// Libraries repeat in their errors what they were given, such as a whole
// transaction or the address of the user's own server. A long run of letters and
// digits is never part of a sentence.
const MAX_SITE_MESSAGE_LENGTH = 300;
const CARRIES_DATA_RE = /:\/\/|value=|(?=[a-z]*\d)[a-z\d]{20,}/i;
const isSentence = text =>
  typeof text === 'string' &&
  text.length > 0 &&
  text.length <= MAX_SITE_MESSAGE_LENGTH &&
  !CARRIES_DATA_RE.test(text) &&
  !isPhrase([text]);

/**
 * What a site may read of an error. The short sentence of the library (ethers)
 * comes first, because the message holds all details. The whole error stays in
 * our own log.
 */
export const getSiteErrorMessage = (error, fallbackMessage) =>
  [error?.shortMessage, error?.message].find(isSentence) ?? fallbackMessage;

/**
 * JSON-RPC error for a failed request. Chains attach `jsonRpcError` when the
 * protocol defines a specific error (HIP-820 code 9000 with the node status);
 * anything else is the generic user-facing failure. A transaction that may have
 * been sent always says so.
 */
export const toWalletConnectError = (
  error,
  fallbackMessage = 'Transaction error',
) => {
  const specific = error?.jsonRpcError;
  // A site that reads "failed" asks again, and the user would pay twice.
  const maybeSentMessage = isMaybeSent(error) && MAYBE_SENT_SITE_MESSAGE;
  if (specific?.code) {
    return {
      code: specific.code,
      message:
        maybeSentMessage ||
        getSiteErrorMessage(
          specific.message ? specific : error,
          fallbackMessage,
        ),
      ...(specific.data !== undefined && {data: specific.data}),
    };
  }
  return {
    code: WALLET_CONNECT_GENERIC_ERROR_CODE,
    message: maybeSentMessage || getSiteErrorMessage(error, fallbackMessage),
  };
};
