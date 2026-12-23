import BigNumber from 'bignumber.js';
import {getTransferData} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSelector';
import {selectExchangeAmountFrom} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSelectors';

/*
 * The Transfer screen asks for the password after the user taps Confirm. A
 * fee estimate that was already on its way can still change the amount or
 * the fee while the password is asked. The screen keeps what it showed at
 * Confirm and, after the password, sends only if the store still says the
 * same.
 */

export const TRANSFER_CHANGED_TITLE = 'Transaction not sent';
export const TRANSFER_CHANGED_MESSAGE =
  'The amount or fee changed. Check it and confirm again.';

/**
 * The amount and network fees the Transfer screen shows, read from the store.
 * `sendsTransferAmount`: the screen sends transferData.amount (send, sell,
 * staking); `isExchange`: it sends the exchange amount; otherwise no amount.
 * `fee` is the Network Fee (the Max Fee on EIP-1559 chains), `estimatedFee`
 * the Estimated Fee of EIP-1559 chains, `maxNetworkFee` the Max Fee of Tron
 * token sends; `tokenFee` and `receiverGets` are the rows of a token that
 * takes a fee itself.
 */
export const getShownTransfer = (state, {sendsTransferAmount, isExchange}) => {
  const transferData = getTransferData(state);
  return {
    amount: sendsTransferAmount
      ? transferData?.amount
      : isExchange
      ? selectExchangeAmountFrom(state)
      : '0',
    fee: transferData?.transactionFee,
    estimatedFee: transferData?.estimatedFee,
    maxNetworkFee: transferData?.maxNetworkFee,
    tokenFee: transferData?.tokenTransferFee?.tokenFee,
    receiverGets: transferData?.tokenTransferFee?.receiverGets,
  };
};

const sameNumber = (a, b) => {
  const left = new BigNumber(a ?? 0);
  const right = new BigNumber(b ?? 0);
  if (left.isNaN() || right.isNaN()) {
    return String(a ?? '') === String(b ?? '');
  }
  return left.eq(right);
};

/** Whether the amount or a fee now differ from what the user confirmed. */
export const hasTransferChanged = (confirmed, current) =>
  !confirmed ||
  !current ||
  !sameNumber(confirmed.amount, current.amount) ||
  !sameNumber(confirmed.fee, current.fee) ||
  !sameNumber(confirmed.estimatedFee, current.estimatedFee) ||
  !sameNumber(confirmed.maxNetworkFee, current.maxNetworkFee) ||
  !sameNumber(confirmed.tokenFee, current.tokenFee) ||
  !sameNumber(confirmed.receiverGets, current.receiverGets);
