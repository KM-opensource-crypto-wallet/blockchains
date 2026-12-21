import {findWalletConnectOwner} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';

// Same text as the signer's own wrong-account refusal (walletsSlice).
export const WALLET_CONNECT_WRONG_ACCOUNT_MESSAGE =
  'The dApp requested a signature from a different address than the connected wallet.';

// A request is answered with the wallet that holds its pairing
// (`sessionId`, findWalletConnectOwner: the same wallet whose data and key
// the request screen uses), and only when that wallet's stored session for
// the pairing is the session that sent it (`topic`). An older session on the
// same pairing, still live until it is disconnected, would otherwise be
// answered with the wallet of the newer one.
export const isRequestFromStoredSession = (state, sessionId, topic) =>
  !!sessionId &&
  !!topic &&
  findWalletConnectOwner(state, sessionId)?.session?.[sessionId]?.topic ===
    topic;

export const selectIsRequestFromStoredSession = (sessionId, topic) => state =>
  isRequestFromStoredSession(state, sessionId, topic);
