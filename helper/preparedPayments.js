/*
 * Prepared Lightning / Spark payments, kept per wallet connection, recipient
 * and amount.
 *
 * A payment is prepared (priced) when its fee is estimated and sent later.
 * What is sent must be the payment prepared for exactly that wallet,
 * recipient and amount, never whichever one was prepared last: the fee is
 * re-estimated on a timer, and another wallet or another amount may have
 * been priced in between.
 *
 * Each entry also carries the key the SDK uses to recognise a repeated
 * request, so sending the same payment again after an attempt that got no
 * answer cannot pay twice. The key stays the same until the payment is
 * forgotten (after it went through).
 */
import {v4} from 'uuid';

const requestKeyOf = (request, amount) =>
  JSON.stringify([String(request ?? ''), String(amount ?? '')]);

export const createPreparedPayments = (limit = 10) => {
  // Keyed by the wallet's SDK connection object, so nothing here holds a
  // recovery phrase and an entry goes away with its connection.
  const byOwner = new WeakMap();
  const entriesOf = (owner, create) => {
    if (owner === null || typeof owner !== 'object') {
      return null;
    }
    let entries = byOwner.get(owner);
    if (!entries && create) {
      entries = new Map();
      byOwner.set(owner, entries);
    }
    return entries ?? null;
  };
  return {
    /** Keeps what was prepared for this wallet, recipient and amount. */
    remember(owner, request, amount, response) {
      const entries = entriesOf(owner, true);
      if (!entries) {
        return;
      }
      const key = requestKeyOf(request, amount);
      const idempotencyKey = entries.get(key)?.idempotencyKey ?? v4();
      entries.delete(key);
      entries.set(key, {response, idempotencyKey});
      if (entries.size > limit) {
        entries.delete(entries.keys().next().value);
      }
    },
    /** The payment prepared for exactly these three, or undefined. */
    find(owner, request, amount) {
      return entriesOf(owner, false)?.get(requestKeyOf(request, amount));
    },
    forget(owner, request, amount) {
      entriesOf(owner, false)?.delete(requestKeyOf(request, amount));
    },
  };
};
