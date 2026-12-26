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
