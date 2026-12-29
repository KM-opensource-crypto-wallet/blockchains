import BigNumber from 'bignumber.js';

const sumOf = items =>
  items.reduce(
    (sum, item) => sum.plus(new BigNumber(item.value || 0)),
    new BigNumber(0),
  );

/**
 * What a transaction moved for this wallet: {amount, from, to}.
 *
 * `inputs` and `outputs` are [{address, value}]. When the wallet paid all
 * inputs, everything that went to others is what it sent. When strangers paid
 * some of them (a payment made together with others), their money is in the
 * outputs too: then only the difference between what the wallet put in and got
 * back counts (its part of the fee included).
 */
export const readWalletTransfer = ({inputs, outputs, walletAddresses}) => {
  const wallet = new Set(
    walletAddresses.map(address => address?.toLowerCase()).filter(Boolean),
  );
  const isOwn = ({address}) => wallet.has(address?.toLowerCase());
  const ownInputs = inputs.filter(isOwn);
  const ownOutputs = outputs.filter(isOwn);
  const otherOutputs = outputs.filter(output => !isOwn(output));
  const incoming = (amount, from) => ({
    amount: amount.toString(),
    from,
    to: ownOutputs[0]?.address,
  });
  if (!ownInputs.length) {
    return incoming(sumOf(ownOutputs), inputs[0]?.address);
  }
  // An input without an address (a node did not know it) is no stranger.
  const stranger = inputs.find(input => input.address && !isOwn(input));
  if (!stranger) {
    return {
      amount: sumOf(otherOutputs).toString(),
      from: ownInputs[0].address,
      to: otherOutputs[0]?.address,
    };
  }
  const paid = sumOf(ownInputs).minus(sumOf(ownOutputs));
  if (paid.lte(0)) {
    return incoming(paid.negated(), stranger.address);
  }
  // An output larger than what the wallet paid is not its receiver.
  const receiver =
    otherOutputs.find(output => paid.gte(output.value || 0)) || otherOutputs[0];
  return {
    amount: paid.toString(),
    from: ownInputs[0].address,
    to: receiver?.address,
  };
};
