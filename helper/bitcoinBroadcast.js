/*
 * What a server's answer to a signed Bitcoin-type transaction means. Every
 * attempt pushes the SAME signed bytes, so "I know it already" is a success:
 * an earlier attempt landed and only its answer was lost.
 */

const ALREADY_KNOWN_RE =
  /already[ -]in[ -](the )?(block ?chain|mempool|utxo set)|txn-already-known|already exists|already_exists|duplicate transaction/i;

// "Inputs missing or spent" is ambiguous: the inputs are gone either because
// THIS tx already spent them (the broadcast landed) or because a conflicting
// tx did (a double spend, which will never confirm). The message alone cannot
// tell those apart, so it must never count as success on its own.
const MISSING_INPUTS_RE = /bad-txns-inputs-missingorspent|missing inputs/i;

// Electrum answers a refusal with the text of Bitcoin Core.
const ELECTRUM_REFUSAL_RE =
  /rejected by network rules|broadcast rejected|bad-txns|min relay fee|mempool min fee|dust|mandatory-script|script-verify-flag|txn-mempool-conflict|rejecting replacement|insufficient fee|tx decode failed|non-final|too-long-mempool-chain|missing inputs|missingorspent/i;

// The text of an answer: the server's own words are in the body, axios' own
// message only names the HTTP status.
const answerText = error => {
  const data = error?.response?.data;
  return `${error?.message ?? error ?? ''} ${
    typeof data === 'string' ? data : JSON.stringify(data ?? '')
  }`;
};

export const isAlreadyKnownError = error =>
  ALREADY_KNOWN_RE.test(answerText(error));

export const isMissingInputsError = error =>
  MISSING_INPUTS_RE.test(answerText(error));

/**
 * An Electrum attempt after which the transaction may be out. The client marks
 * an error with `notReached` when no server was reached.
 */
export const isElectrumAnswerLost = error =>
  !error?.notReached && !ELECTRUM_REFUSAL_RE.test(answerText(error));
