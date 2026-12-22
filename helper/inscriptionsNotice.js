import {isBitcoinChain} from 'dok-wallet-blockchain-networks/helper';

// The wallet does not track inscriptions (Ordinals) or runes, and its coin
// selection does not keep them apart, so a send can spend them as plain BTC.
export const INSCRIPTIONS_NOTICE =
  "This wallet doesn't track inscriptions or runes. Don't use it to hold them: a send can spend them.";

// Receive: the Taproot address, where these assets are usually sent. Send:
// every Bitcoin address type, since any of them can hold one.
export const showsInscriptionsNotice = (chainName, {isReceive = false} = {}) =>
  isReceive ? chainName === 'bitcoin_taproot' : isBitcoinChain(chainName);
