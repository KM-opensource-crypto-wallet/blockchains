import BigNumber from 'bignumber.js';

const toPlainAmount = (value, decimals) =>
  new BigNumber(value.toString()).shiftedBy(-decimals).toFixed();

/**
 * What a token itself takes on a transfer, from what `left` the sender and
 * what the receiver got (`received`), both BigInt in the token's smallest
 * unit: {tokenFee, receiverGets} in the token, or null when it takes nothing.
 */
export const toTokenTransferFee = ({left, received, decimals}) => {
  const fee = left - received;
  // Tokens that count in shares round a transfer by a unit or two.
  const isRounding = fee <= 2n && decimals >= 6;
  return left <= 0n || received < 0n || fee <= 0n || isRounding
    ? null
    : {
        tokenFee: toPlainAmount(fee, decimals),
        receiverGets: toPlainAmount(received, decimals),
      };
};
