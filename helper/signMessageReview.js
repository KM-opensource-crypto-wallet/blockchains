/*
 * Non-EVM WalletConnect sign-message requests (pure, never throws). One reader
 * per method (`TEXT`), the same as the signer's, for the request screen, its
 * warnings, the sign-in check (helper/signInReview) and the check of the
 * params: Solana base58, Polkadot hex or text (without the <Bytes> wrapper), a
 * Tezos Micheline string or raw hex payload, and the plain texts of the others.
 */
import bs58 from 'bs58';
import {Buffer} from 'buffer';
import {getBytes, isHexString, toUtf8String} from 'ethers';
import {
  isPrintable,
  isReadableText,
} from 'dok-wallet-blockchain-networks/helper/evmSignReview';

const firstOf = data => (Array.isArray(data) ? data[0] : data);
const withHexPrefix = value =>
  value.startsWith('0x') || value.startsWith('0X') ? value : `0x${value}`;

// The UTF-8 text of `bytes` when it is all printable, else null.
const readableText = bytes => {
  try {
    const text = toUtf8String(bytes);
    return isPrintable(text) ? text : null;
  } catch (e) {
    return null;
  }
};

const unwrapPolkadotBytes = text =>
  text.startsWith('<Bytes>') && text.endsWith('</Bytes>')
    ? text.slice('<Bytes>'.length, -'</Bytes>'.length)
    : text;

/**
 * The text a tezos_sign payload carries: a Micheline-packed string
 * (05 01 <4-byte length> <utf-8>) or plain UTF-8 bytes. Null when the payload
 * is not printable text, so the screen shows it as sent.
 */
export const decodeTezosSignMessage = data => {
  try {
    const payload = firstOf(data)?.payload ?? firstOf(data);
    const bytes = getBytes(withHexPrefix(payload));
    if (bytes[0] === 0x05 && bytes[1] === 0x01 && bytes.length >= 6) {
      const length =
        bytes[2] * 2 ** 24 + bytes[3] * 2 ** 16 + bytes[4] * 2 ** 8 + bytes[5];
      if (length === bytes.length - 6) {
        return readableText(bytes.slice(6));
      }
    }
    return readableText(bytes);
  } catch (e) {
    return null;
  }
};

// The message as the request carries it, where the signer takes it from.
const MESSAGE = {
  solana_signMessage: data => data,
  polkadot_signMessage: data => data?.message ?? data,
  tron_signMessage: data => data,
  xrpl_signMessage: data => data,
  stellar_signMessage: data => data,
  hedera_signMessage: data => data?.message,
  aptos_signMessage: data => (typeof data === 'string' ? data : data?.message),
  tezos_sign: data => firstOf(data)?.payload ?? firstOf(data),
  signMessage: data => firstOf(data)?.message ?? firstOf(data),
};

// The text these messages stand for; the others are signed as they are.
const TEXT = {
  solana_signMessage: message => toUtf8String(getBytes(bs58.decode(message))),
  polkadot_signMessage: message =>
    unwrapPolkadotBytes(isHexString(message) ? toUtf8String(message) : message),
  tezos_sign: decodeTezosSignMessage,
};

const hasOwn = (object, key) =>
  Object.prototype.hasOwnProperty.call(object, key);

/** Whether the message of a sign-message request is not a text at all. */
export const isSignMessageNotText = (method, signTypeData) =>
  hasOwn(MESSAGE, method) && typeof MESSAGE[method](signTypeData) !== 'string';

/**
 * The text a non-EVM sign-message request signs, or null when it is not text
 * or the method is not one of them.
 */
export const readSignMessageText = (method, signTypeData) => {
  if (!hasOwn(MESSAGE, method)) {
    return null;
  }
  try {
    const message = MESSAGE[method](signTypeData);
    if (typeof message !== 'string') {
      return null;
    }
    return hasOwn(TEXT, method) ? TEXT[method](message) : message;
  } catch (e) {
    return null;
  }
};

// How a Solana message starts that names its signers and, by this start, can
// never be a transaction.
const SOLANA_OFFCHAIN_START = Buffer.from('\xffsolana offchain', 'latin1');

/**
 * Why a Solana message (base58) is not signed for `address`, or null. A
 * transaction of any version holds the key of each signer as bytes; a text
 * has an address only as letters.
 */
export const getSolanaMessageRefusal = (message, address) => {
  try {
    const bytes = Buffer.from(bs58.decode(message));
    const isTransaction =
      bytes.includes(Buffer.from(bs58.decode(address))) &&
      !bytes
        .subarray(0, SOLANA_OFFCHAIN_START.length)
        .equals(SOLANA_OFFCHAIN_START);
    return isTransaction
      ? 'This message can be a Solana transaction, so it cannot be signed.'
      : null;
  } catch (e) {
    return null;
  }
};

/**
 * {digestSized, readable}, the shape of reviewEvmSignMessage, so the request
 * screen shows the same "unreadable code" warning and tick; null for a method
 * that is not a sign-message request (ton_signData has a review of its own).
 */
export const reviewNonEvmSignMessage = (method, signTypeData) => {
  if (!hasOwn(MESSAGE, method)) {
    return null;
  }
  const text = readSignMessageText(method, signTypeData);
  let readable = text !== null && isReadableText(text);
  if (
    readable &&
    method === 'aptos_signMessage' &&
    signTypeData?.nonce != null
  ) {
    // Signed too (AptosChain.signMessage).
    readable = isPrintable(String(signTypeData.nonce));
  }
  return {digestSized: false, readable};
};
