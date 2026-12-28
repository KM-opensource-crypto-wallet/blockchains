/*
 * The memo of a WalletConnect transaction as a row of the request screen
 * (pure, never throws): its text when the bytes are readable text, else the
 * hex, so hidden characters and codes are never shown as a normal text.
 */
import {getBytes, hexlify, toUtf8String} from 'ethers';
import {isPrintable} from 'dok-wallet-blockchain-networks/helper/evmSignReview';

const toBytes = data =>
  getBytes(typeof data === 'string' && !/^0x/i.test(data) ? `0x${data}` : data);

/** `data`: the bytes, or their hex with or without "0x". */
export const memoRow = data => {
  try {
    const bytes = toBytes(data);
    try {
      const text = toUtf8String(bytes);
      if (text && isPrintable(text)) {
        return {label: 'Memo', value: text};
      }
    } catch (e) {
      // Not text: shown as hex.
    }
    return {label: 'Memo (hex)', value: hexlify(bytes).slice(2)};
  } catch (e) {
    return {label: 'Memo', value: 'Could not be read'};
  }
};
