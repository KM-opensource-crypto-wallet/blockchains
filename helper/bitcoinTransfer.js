/*
 * A bip122 sendTransfer request (pure, never throws). readBitcoinTransfer is
 * the one reading of it: the request screen shows what it returns and the
 * signer (BitcoinChain.sendRawTransaction) sends what it returns. A value two
 * readers could read differently is refused by both.
 */
import * as bitcoin from 'bitcoinjs-lib';
import {Buffer} from 'buffer';
import {toUtf8String} from 'ethers';
import {ensureEccInit} from 'dok-wallet-blockchain-networks/service/bitcoinEcc';
import {isUnusedSegwitAddress} from 'dok-wallet-blockchain-networks/helper/segwitAddress';
import {isPrintable} from 'dok-wallet-blockchain-networks/helper/evmSignReview';
import {
  formatBtc,
  networkFor,
} from 'dok-wallet-blockchain-networks/helper/psbtReview';

const MAX_SATS = 2100000000000000n;
// The standard OP_RETURN relay limit.
const MAX_MEMO_BYTES = 80;

const firstOf = data => (Array.isArray(data) ? data[0] : data);

// ':' first: the address library also reads prefixed Bitcoin Cash addresses
// and would build a Bitcoin output for the same key hash.
const isAddressOn = (address, network) => {
  if (
    typeof address !== 'string' ||
    !address ||
    address.includes(':') ||
    isUnusedSegwitAddress(address)
  ) {
    return false;
  }
  try {
    // Taproot addresses cannot be read before this.
    ensureEccInit();
    bitcoin.address.toOutputScript(address, network);
    return true;
  } catch (e) {
    return false;
  }
};

// Satoshis as a plain decimal string, or null.
const readSats = amount => {
  const text =
    typeof amount === 'number' && Number.isSafeInteger(amount)
      ? String(amount)
      : amount;
  if (typeof text !== 'string' || !/^\d{1,16}$/.test(text)) {
    return null;
  }
  const sats = BigInt(text);
  return sats > 0n && sats <= MAX_SATS ? String(sats) : null;
};

const isMemo = memo =>
  typeof memo === 'string' &&
  /^([0-9a-fA-F]{2})+$/.test(memo) &&
  memo.length <= MAX_MEMO_BYTES * 2;

/**
 * {recipient, amountSats, memo, error}: `amountSats` is a decimal string,
 * `memo` the OP_RETURN hex or null, `error` null or the field that cannot be
 * sent as asked ('recipient' | 'amount' | 'memo').
 */
export const readBitcoinTransfer = (signTypeData, {network}) => {
  const data = firstOf(signTypeData);
  const hasMemo = data?.memo != null && data.memo !== '';
  const transfer = {
    recipient: data?.recipientAddress ?? null,
    amountSats: readSats(data?.amount),
    memo: hasMemo ? data.memo : null,
    error: null,
  };
  if (!isAddressOn(transfer.recipient, network)) {
    return {...transfer, error: 'recipient'};
  }
  if (transfer.amountSats === null) {
    return {...transfer, error: 'amount'};
  }
  if (hasMemo && !isMemo(transfer.memo)) {
    return {...transfer, error: 'memo'};
  }
  return transfer;
};

export const BITCOIN_TRANSFER_ERRORS = {
  recipient: 'The receiver is not a Bitcoin address. It cannot be sent.',
  amount: 'The amount is not a whole number of satoshis. It cannot be sent.',
  memo: 'The memo is not valid: a Bitcoin memo is hex of at most 80 bytes. Sending without it could lose the payment, so it cannot be sent.',
};

const memoText = memo => {
  try {
    const text = toUtf8String(Buffer.from(memo, 'hex'));
    return isPrintable(text) && !/[\r\n\t]/.test(text) ? text : null;
  } catch (e) {
    return null;
  }
};

export const reviewBitcoinTransfer = (
  signTypeData,
  {chainId, ownAddresses = []} = {},
) => {
  const {recipient, amountSats, memo, error} = readBitcoinTransfer(
    signTypeData,
    {network: networkFor(chainId)},
  );
  if (error) {
    return {
      level: 'danger',
      blocked: true,
      reasons: [BITCOIN_TRANSFER_ERRORS[error]],
      rows: [],
    };
  }
  const text = memo ? memoText(memo) : null;
  return {
    level: 'none',
    blocked: false,
    reasons: [],
    rows: [
      {label: 'Receiver', value: recipient},
      {label: 'Amount', value: `${formatBtc(amountSats)} BTC`},
      ...(text ? [{label: 'Memo', value: text}] : []),
      ...(memo ? [{label: 'Memo (hex)', value: memo}] : []),
    ],
    transfer: {amountSats, toOwnAddress: ownAddresses.includes(recipient)},
  };
};
