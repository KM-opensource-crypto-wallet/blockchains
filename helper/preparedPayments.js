/*
 * Prepared Lightning / Spark payments, kept per wallet, recipient and amount.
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
 * forgotten (after it went through), also when the wallet's connection was
 * closed meanwhile.
 */
import {v4} from 'uuid';

const requestKeyOf = (request, amount) =>
  JSON.stringify([String(request ?? ''), String(amount ?? '')]);

const REFUSED_TAGS = new Set([
  'InsufficientFunds',
  'InvalidInput',
  'InvalidUuid',
]);

/**
 * The SDK turned the payment down before it sent anything. The phone's SDK
 * names its errors with `tag`, the browser's only in the text.
 */
export const isLightningRefusal = error =>
  REFUSED_TAGS.has(error?.tag) ||
  /^(insufficient funds|invalid (input|uuid))/i.test(
    String(error?.message ?? error ?? ''),
  );

export const createPreparedPayments = (limit = 10) => {
  // By a hash of the wallet's phrase (`owner`), so nothing here holds it.
  const byOwner = new Map();
  const entriesOf = (owner, create) => {
    if (!owner) {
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
      const {idempotencyKey = v4(), openTries = 0} = entries.get(key) ?? {};
      entries.delete(key);
      entries.set(key, {response, idempotencyKey, openTries});
      if (entries.size > limit) {
        // One that may have been sent stays: without its key it would be paid
        // again. So does the one prepared now.
        const oldest = [...entries].find(
          ([other, entry]) => other !== key && !entry.openTries,
        );
        entries.delete(oldest?.[0]);
      }
    },
    /**
     * This payment is being sent now: an open try (`openTries`), until it went
     * through (`forget`) or was refused. One whose answer was lost stays open.
     */
    startTry(owner, request, amount) {
      const entry = entriesOf(owner, false)?.get(requestKeyOf(request, amount));
      if (entry) {
        entry.openTries += 1;
      }
    },
    /** This try was refused before anything was sent. */
    endRefusedTry(owner, request, amount) {
      const entry = entriesOf(owner, false)?.get(requestKeyOf(request, amount));
      if (entry?.openTries) {
        entry.openTries -= 1;
      }
    },
    /** The payment prepared for exactly these three, or undefined. */
    find(owner, request, amount) {
      return entriesOf(owner, false)?.get(requestKeyOf(request, amount));
    },
    forget(owner, request, amount) {
      entriesOf(owner, false)?.delete(requestKeyOf(request, amount));
    },
    /**
     * The connections are closed: what was priced with them goes. One with an
     * open try keeps its key without the price, so that sending it again
     * prepares it anew and is still the same payment.
     */
    forgetPrices() {
      byOwner.forEach(entries =>
        entries.forEach((entry, key) => {
          if (entry.openTries) {
            entries.set(key, {...entry, response: undefined});
          } else {
            entries.delete(key);
          }
        }),
      );
    },
  };
};
