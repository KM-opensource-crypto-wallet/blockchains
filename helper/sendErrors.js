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

/** The app does not know the network of the coin: nothing can be sent. */
export const NETWORK_NOT_AVAILABLE_MESSAGE =
  'This network could not be loaded. Please try again.';

/** A token whose decimals on the network are not the ones the wallet shows. */
export const TOKEN_DECIMALS_CHANGED_MESSAGE =
  'This token now reports different decimals from the ones the wallet shows, so the amount cannot be sent as shown. Nothing was sent.';

/** The transaction succeeded, but the token contract moved nothing. */
export const TOKEN_NOT_MOVED_MESSAGE =
  'The network took the transaction, but the token did not move: its contract refused the payment. You still have your tokens. Only the network fee was paid.';

/** A refusal before signing, shown to the user as it is. */
export const notSentError = message =>
  Object.assign(new Error(message), {userTitle: NOT_SENT_TITLE});

/**
 * For chains whose library signs for whatever phrase it is given: refuses,
 * before anything is signed, a phrase that is not the one of the sending
 * address.
 */
export const refuseOtherWalletPhrase = (phraseAddress, from) => {
  if (!phraseAddress || phraseAddress !== from) {
    throw notSentError(
      'The keys of this wallet do not belong to the sending address. Nothing was sent.',
    );
  }
};

export const ALREADY_SENT_TITLE = 'Already sent';
export const ALREADY_SENT_MESSAGE =
  'This payment is already in your history. Press Send again to make another one.';

/**
 * An earlier attempt at the same payment (same sender, receiver, amount and
 * memo), whose answer was lost, is on the ledger. Nothing new is signed: the
 * press may be a retry of it. The chain forgets that attempt, so the next
 * press makes a new payment. `sentHash`: the id of the earlier one.
 */
export const alreadySentError = sentHash =>
  Object.assign(new Error(ALREADY_SENT_MESSAGE), {
    userTitle: ALREADY_SENT_TITLE,
    sentHash,
  });

/**
 * Marks an error of the broadcast step (or later): it may have been sent.
 * `txHash` is the id of the signed transaction, where the chain knows it, so
 * the user can look the payment up.
 */
export const markMaybeSent = (error, txHash) => {
  const marked =
    error instanceof Error
      ? error
      : new Error(String(error?.message ?? error ?? 'Broadcast failed'));
  marked.maybeSent = true;
  if (txHash) {
    marked.txHash = txHash;
  }
  return marked;
};

export const isMaybeSent = error => error?.maybeSent === true;

/** What to show for an approval that did not complete. */
export const approvalErrorToast = (error, failedTitle = 'Approval failed') =>
  isMaybeSent(error)
    ? {
        type: 'warningToast',
        title: 'Approval not confirmed',
        message:
          'We could not confirm this approval. It may have been sent: check your history before you try again.',
      }
    : {
        type: 'errorToast',
        title: error?.userTitle || failedTitle,
        message: error?.message || 'Something went wrong',
      };

/**
 * Runs a chain's broadcast step. Anything it throws may have reached the
 * network, so it is marked as maybe sent, except an answer `isRefusal` reads
 * as the node turning the transaction down (then nothing was sent).
 */
export const broadcastStep = async (
  broadcast,
  isRefusal = () => false,
  txHash,
) => {
  try {
    return await broadcast();
  } catch (e) {
    throw isRefusal(e) ? e : markMaybeSent(e, txHash);
  }
};

/**
 * Offers one signed transaction to several servers, one after the other: the
 * answer of the first that takes it. "Not sent" (the last refusal) only when
 * every server turned it down. One lost answer is enough for "maybe sent":
 * that server may have passed it on, whatever the next one says.
 */
export const broadcastToServers = async (servers, send, isRefusal, txHash) => {
  let refusal = null;
  let lost = null;
  for (const server of servers) {
    try {
      return await send(server);
    } catch (e) {
      console.log('Broadcast error of one server:', e?.message ?? e);
      if (isRefusal(e)) {
        refusal = e;
      } else {
        lost = lost ?? e ?? new Error('Broadcast failed');
      }
    }
  }
  throw lost ? markMaybeSent(lost, txHash) : refusal;
};

/**
 * An HTTP server turned the transaction down: a 4xx, except 408 (it gave up
 * waiting). Our backend passes the refusal of a server on inside its own 500.
 */
export const isServerRefusal = error => {
  const {status, data} = error?.response ?? {};
  const relayed =
    status === 500 && /status code (\d{3})/.exec(JSON.stringify(data ?? ''));
  const code = Number(relayed ? relayed[1] : status);
  return code >= 400 && code < 500 && code !== 408;
};

/**
 * Waits for a payment that is out. An error here says nothing about the
 * payment, only that nobody could say what became of it, and so does no
 * answer at all: 'pending', never a failure. An error that is an answer
 * carries `isOutcome`.
 */
export const waitForSent = async wait => {
  try {
    return (await wait()) ?? 'pending';
  } catch (e) {
    if (e?.isOutcome) {
      throw e;
    }
    console.warn('The status of a payment could not be read:', e?.message ?? e);
    return 'pending';
  }
};

/** What to show when "Remove Delegation" / "Switch off batch sending" is done. */
export const delegationRemovalToast = (status, doneTitle) => {
  if (status === 'maybeSent') {
    return {
      type: 'warningToast',
      title: 'Removal not confirmed',
      message:
        'We could not confirm it. It may have been sent: check your history before you try again.',
    };
  }
  return status === 'pending'
    ? {
        type: 'successToast',
        title: 'Removal submitted',
        message: 'It should finish within a minute.',
      }
    : {type: 'successToast', title: doneTitle};
};
