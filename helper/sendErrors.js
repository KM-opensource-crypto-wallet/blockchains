/*
 * How a send that did not complete tells sendFunds what to show.
 *
 * - A refusal before anything was signed carries `userTitle`: sendFunds shows
 *   its title and message, and nothing was sent.
 * - An error raised by the broadcast step, or after it, carries `maybeSent`:
 *   the node may have taken the payment and only its answer was lost. Saying
 *   "failed" there invites a second payment, so sendFunds tells the user to
 *   check the history first.
 */

export const NOT_SENT_TITLE = 'Transaction not sent';

export const MAYBE_SENT_TITLE = 'Payment not confirmed';
export const MAYBE_SENT_MESSAGE =
  'We could not confirm this payment. It may have been sent: check your history before you try again.';

/** A refusal before signing, shown to the user as it is. */
export const notSentError = message =>
  Object.assign(new Error(message), {userTitle: NOT_SENT_TITLE});

export const ALREADY_SENT_TITLE = 'Already sent';
export const ALREADY_SENT_MESSAGE =
  'This payment is already in your history. Press Send again to make another one.';

/**
 * An earlier attempt at the same payment (same sender, receiver, amount and
 * memo), whose answer was lost, is on the ledger. Nothing new is signed: the
 * press may be a retry of it. The chain forgets that attempt, so the next
 * press makes a new payment.
 */
export const alreadySentError = () =>
  Object.assign(new Error(ALREADY_SENT_MESSAGE), {
    userTitle: ALREADY_SENT_TITLE,
  });

/** Marks an error of the broadcast step (or later): it may have been sent. */
export const markMaybeSent = error => {
  const marked =
    error instanceof Error
      ? error
      : new Error(String(error?.message ?? error ?? 'Broadcast failed'));
  marked.maybeSent = true;
  return marked;
};

export const isMaybeSent = error => error?.maybeSent === true;

/**
 * Runs a chain's broadcast step. Anything it throws may have reached the
 * network, so it is marked as maybe sent, except an answer `isRefusal` reads
 * as the node turning the transaction down (then nothing was sent).
 */
export const broadcastStep = async (broadcast, isRefusal = () => false) => {
  try {
    return await broadcast();
  } catch (e) {
    throw isRefusal(e) ? e : markMaybeSent(e);
  }
};
