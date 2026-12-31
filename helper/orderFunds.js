import BigNumber from 'bignumber.js';

/*
 * A provider waits for the amount of its order: a swap or a sale is paid with
 * that amount or not at all. The confirm screen keeps its form and says what is
 * missing, so that the user can still choose a lower fee.
 */

/**
 * Why an order cannot be paid, '' when it can (or needs no coins: a token).
 * `transferData.orderFunds`: {balance, kept, symbol} at the last estimate,
 * `balance` already without what the network keeps in the account (`kept`).
 */
export const getOrderFundsProblem = (transferData, amount) => {
  const {orderFunds, transactionFee: fee} = transferData ?? {};
  if (!orderFunds) {
    return '';
  }
  const {balance, kept, symbol} = orderFunds;
  const canSendBN = new BigNumber(balance).minus(fee);
  if (new BigNumber(amount).lte(canSendBN)) {
    return '';
  }
  return `${
    Number(kept) > 0
      ? `The network keeps ${kept} ${symbol} in this account.`
      : `The balance does not cover the ${amount} ${symbol} and the network fee of ${fee} ${symbol}.`
  } You can send up to ${BigNumber.max(canSendBN, 0).toFixed()} ${symbol}.`;
};

/** What an order was made for, kept with it (`transferData.orderForm`). */
export const getOrderForm = exchange =>
  [
    exchange?.selectedFromWallet?.clientId,
    exchange?.selectedFromAsset?._id,
    exchange?.selectedFromAsset?.address,
    exchange?.amountFrom,
    exchange?.selectedToAsset?._id,
    exchange?.exchangeToAddress,
    exchange?.amountTo,
    exchange?.selectedExchangeChain?.providerName,
  ].join('|');

/**
 * The confirm page of a swap shows the swap form, but pays to the address of the
 * order. In a browser the form can be changed behind it (Back, then Forward),
 * and another payment opened meanwhile replaces the order: it has no form.
 * The other way round, a swap can replace the payment of any other page.
 */
export const getChangedOrderProblem = (
  transferData,
  exchange,
  isSwapPage = true,
) => {
  if (!isSwapPage) {
    return transferData?.orderForm
      ? 'A swap was started after this payment. Go back and enter the payment again.'
      : '';
  }
  return transferData?.orderForm !== getOrderForm(exchange)
    ? 'The swap was changed after this order was made. Go back and press Next again.'
    : '';
};
