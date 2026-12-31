/*
 * One entry point for the WalletConnect review screen: the risk review of a
 * request, or null for methods without one and for messages with nothing to
 * say about. Never throws.
 *   {level: 'none'|'warn'|'danger', reasons: string[],
 *    rows: {label, value}[], blocked: boolean}
 * `danger` needs the "I understand" acknowledgement; `blocked` cannot be
 * approved at all (the chain's signer refuses it too).
 * The request is {method, chainId, signTypeData, walletAddress} plus, for the
 * reviews that use them, `verifyContext` and `peerUrl` (the site a signature
 * is bound to), `decoded` (what fetchWalletConnectDecodedRequest read over
 * the network; undefined until it answers), `knownTokens` (EVM:
 * getKnownTokenContracts of the signing wallet) and `bitcoinAddresses`
 * (bip122: getBitcoinAccountAddresses, the connected address first).
 */
import {reviewEvmTypedData} from 'dok-wallet-blockchain-networks/helper/evmTypedDataReview';
import {
  reviewBitcoinAddressRequest,
  reviewBitcoinSignMessage,
} from 'dok-wallet-blockchain-networks/helper/bitcoinAccount';
import {reviewBitcoinTransfer} from 'dok-wallet-blockchain-networks/helper/bitcoinTransfer';
import {reviewPsbt} from 'dok-wallet-blockchain-networks/helper/psbtReview';
import {reviewTronTransaction} from 'dok-wallet-blockchain-networks/helper/tronTxReview';
import {reviewSolanaRequest} from 'dok-wallet-blockchain-networks/helper/solanaTxReview';
import {reviewStellarTransaction} from 'dok-wallet-blockchain-networks/helper/stellarTxReview';
import {reviewXrplRequest} from 'dok-wallet-blockchain-networks/helper/xrplTxReview';
import {reviewHederaRequest} from 'dok-wallet-blockchain-networks/helper/hederaWalletConnect';
import {
  reviewTonSignData,
  reviewTonTransaction,
} from 'dok-wallet-blockchain-networks/helper/tonTxReview';
import {reviewTezosSend} from 'dok-wallet-blockchain-networks/helper/tezosTxReview';
import {reviewAptosTransaction} from 'dok-wallet-blockchain-networks/helper/aptosTxReview';
import {reviewPolkadotTransaction} from 'dok-wallet-blockchain-networks/helper/polkadotTxReview';
import {reviewSignInText} from 'dok-wallet-blockchain-networks/helper/signInReview';
import {getSolanaMessageRefusal} from 'dok-wallet-blockchain-networks/helper/signMessageReview';

// The wallet's addresses a bip122 request can use.
const bitcoinAddressesOf = ({bitcoinAddresses, walletAddress}) =>
  bitcoinAddresses?.length
    ? bitcoinAddresses
    : walletAddress
    ? [{address: walletAddress}]
    : [];

const reviewTypedData = ({signTypeData, chainId, walletAddress, knownTokens}) =>
  reviewEvmTypedData(signTypeData, {chainId, walletAddress, knownTokens});

const reviewSolanaMessage = ({signTypeData, walletAddress}) => {
  const refusal = getSolanaMessageRefusal(signTypeData, walletAddress);
  return refusal
    ? {level: 'danger', reasons: [refusal], rows: [], blocked: true}
    : null;
};

const REVIEWERS = {
  eth_signTypedData: reviewTypedData,
  eth_signTypedData_v3: reviewTypedData,
  eth_signTypedData_v4: reviewTypedData,
  signPsbt: request =>
    reviewPsbt(request.signTypeData, {
      chainId: request.chainId,
      walletAddresses: bitcoinAddressesOf(request).map(item => item.address),
    }),
  sendTransfer: request =>
    reviewBitcoinTransfer(request.signTypeData, {
      chainId: request.chainId,
      ownAddresses: bitcoinAddressesOf(request).map(item => item.address),
    }),
  getAccountAddresses: request =>
    reviewBitcoinAddressRequest(bitcoinAddressesOf(request)),
  signMessage: request =>
    reviewBitcoinSignMessage(request.signTypeData, bitcoinAddressesOf(request)),
  tron_signTransaction: ({signTypeData, walletAddress, knownTokens}) =>
    reviewTronTransaction(signTypeData, walletAddress, knownTokens),
  tron_sendTransaction: ({signTypeData, walletAddress, knownTokens}) =>
    reviewTronTransaction(signTypeData, walletAddress, knownTokens),
  solana_signMessage: reviewSolanaMessage,
  solana_signTransaction: ({signTypeData, walletAddress}) =>
    reviewSolanaRequest(signTypeData, walletAddress, 'solana_signTransaction'),
  solana_signAndSendTransaction: ({signTypeData, walletAddress}) =>
    reviewSolanaRequest(
      signTypeData,
      walletAddress,
      'solana_signAndSendTransaction',
    ),
  solana_signAllTransactions: ({signTypeData, walletAddress}) =>
    reviewSolanaRequest(
      signTypeData,
      walletAddress,
      'solana_signAllTransactions',
    ),
  stellar_signXDR: ({signTypeData, walletAddress}) =>
    reviewStellarTransaction(signTypeData, walletAddress),
  stellar_signAndSubmitXDR: ({signTypeData, walletAddress}) =>
    reviewStellarTransaction(signTypeData, walletAddress),
  xrpl_signTransaction: ({signTypeData, walletAddress}) =>
    reviewXrplRequest(signTypeData, walletAddress),
  xrpl_submitTransaction: ({method, signTypeData, walletAddress}) =>
    reviewXrplRequest(signTypeData, walletAddress, method),
  hedera_signAndExecuteTransaction: ({method, signTypeData, decoded}) =>
    reviewHederaRequest(method, signTypeData, decoded),
  hedera_signAndExecuteQuery: ({method, signTypeData}) =>
    reviewHederaRequest(method, signTypeData),
  ton_sendMessage: ({signTypeData, walletAddress, decoded, knownTokens}) =>
    reviewTonTransaction(signTypeData, {
      walletAddress,
      tokens: decoded?.tokens,
      knownTokens,
    }),
  ton_signData: ({signTypeData, verifyContext, peerUrl}) =>
    reviewTonSignData(signTypeData, {verifyContext, peerUrl}),
  tezos_send: ({signTypeData, walletAddress}) =>
    reviewTezosSend(signTypeData, walletAddress),
  aptos_signTransaction: reviewAptosTransaction,
  aptos_signAndSubmitTransaction: reviewAptosTransaction,
  polkadot_signTransaction: ({signTypeData, decoded}) =>
    reviewPolkadotTransaction(signTypeData, decoded),
};

const LEVELS = ['none', 'warn', 'danger'];

// A message can be a sign-in text on every network, beside what the method's
// own review says.
const withSignIn = (review, signIn) => {
  if (!review || !signIn) {
    return review || signIn;
  }
  return {
    ...review,
    level:
      LEVELS[Math.max(...[review, signIn].map(r => LEVELS.indexOf(r.level)))],
    reasons: [...signIn.reasons, ...review.reasons],
    rows: [...signIn.rows, ...review.rows],
  };
};

export const reviewWalletConnectRequest = request => {
  try {
    const review = withSignIn(
      REVIEWERS[request?.method]?.(request),
      request ? reviewSignInText(request) : null,
    );
    return review ? {blocked: false, ...review} : null;
  } catch (e) {
    return {
      level: 'danger',
      reasons: ['This request could not be read.'],
      rows: [],
      blocked: false,
    };
  }
};
