import BigNumber from 'bignumber.js';
import {
  isBitcoinTypeChain,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {getDustLimit} from 'dok-wallet-blockchain-networks/helper/bitcoinCoins';

/**
 * Why the amount of a payment is too small for the network, or ''. The fee can
 * take it below the limit, also one the user sets on the confirm screen.
 */
export const getSmallestPaymentProblem = ({currentCoin, amount} = {}) => {
  if (!isBitcoinTypeChain(currentCoin?.chain_name)) {
    return '';
  }
  const smallest = parseBalance(
    getDustLimit(currentCoin.chain_name).toString(),
    currentCoin.decimal,
  );
  return new BigNumber(amount).lt(smallest)
    ? `The smallest payment this wallet sends is ${smallest} ${currentCoin.symbol}.`
    : '';
};
