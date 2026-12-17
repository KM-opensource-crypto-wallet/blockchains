/*
 * The coins a Bitcoin-style transaction spends, as the previous transactions
 * themselves say. The coin list and the details come from a server; if it
 * understates a coin, the difference silently becomes network fee. A previous
 * transaction is proven by its id (the hash of its bytes), so whenever its
 * bytes are there the value and script are read from them, and a value that
 * differs from the coin list stops the send.
 *
 * A segwit coin can come with only a value and script. Its signature commits
 * to that value (a wrong one makes the transaction invalid), but not to the
 * values of the other inputs, so the bytes are still asked for through
 * `fetchRawTx`; only when they cannot be had is the listed value used.
 */
import * as bitcoin from 'bitcoinjs-lib';

const RAW_TX_TIMEOUT_MS = 8000;

export const PREVOUT_VALUE_MISMATCH_MESSAGE =
  'The value of one of your coins does not match the blockchain, so the transaction was not created. Please try again later.';
export const PREVOUT_MISSING_MESSAGE =
  'One of your coins could not be checked on the blockchain, so the transaction was not created. Please try again later.';

// `userTitle`: sendFunds shows the message instead of a general error.
const refusal = message =>
  Object.assign(new Error(message), {userTitle: 'Transaction not sent'});

const parseTx = hex => {
  try {
    return typeof hex === 'string' && hex
      ? bitcoin.Transaction.fromHex(hex.trim())
      : null;
  } catch (e) {
    return null;
  }
};

const withTimeout = promise => {
  let timer;
  return Promise.race([
    promise,
    new Promise(resolve => {
      timer = setTimeout(() => resolve(null), RAW_TX_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * @param requested coins to spend, {txid, vout, value, …}, in input order
 * @param rows what fetchTransactionDetails answered: {txid, vout, value,
 *   scriptpubkey} and / or the previous transaction's bytes (`txhash`, or
 *   `prevtx` next to a scriptpubkey)
 * @param fetchRawTx async txid → hex, for coins without bytes
 * @param isEstimate only a fee is worked out: fetch no more than the coins
 *   that got no answer at all (some servers answer once per transaction, also
 *   when two of its coins are spent)
 * @returns {Promise<object[]>} each requested coin with its checked `value`
 *   and what its input needs: `scriptpubkey` (segwit) or `txhash` (legacy)
 */
export const provePrevouts = async ({
  requested,
  rows,
  fetchRawTx,
  isEstimate = false,
}) => {
  const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
  const rawById = new Map();
  const addRaw = hex => {
    const tx = parseTx(hex);
    if (tx) {
      rawById.set(tx.getId(), {tx, hex: hex.trim()});
    }
  };
  list.forEach(row => {
    addRaw(row.txhash);
    addRaw(row.prevtx);
  });
  const rowOf = coin =>
    list.find(
      row =>
        row.txid === coin.txid &&
        Number(row.vout) === Number(coin.vout) &&
        row.scriptpubkey,
    );
  if (fetchRawTx) {
    const unproven = new Set(
      requested
        .filter(coin => !rawById.has(coin.txid) && !(isEstimate && rowOf(coin)))
        .map(coin => coin.txid),
    );
    await Promise.all(
      [...unproven].map(async txid => {
        try {
          addRaw(await withTimeout(fetchRawTx(txid)));
        } catch (e) {
          console.warn('previous transaction not available', e?.message);
        }
      }),
    );
  }
  return requested.map(coin => {
    const raw = rawById.get(coin.txid);
    const row = rowOf(coin);
    const output = raw?.tx.outs[coin.vout];
    if (raw ? !output : !row) {
      throw refusal(PREVOUT_MISSING_MESSAGE);
    }
    const value = Number(output ? output.value : row.value);
    if (!Number.isSafeInteger(value) || value !== Number(coin.value)) {
      throw refusal(PREVOUT_VALUE_MISMATCH_MESSAGE);
    }
    const {scriptpubkey: _script, txhash: _hash, prevtx: _prev, ...own} = coin;
    return {
      ...own,
      value,
      ...(row
        ? {
            scriptpubkey: output
              ? output.script.toString('hex')
              : row.scriptpubkey,
          }
        : {txhash: raw.hex}),
    };
  });
};
