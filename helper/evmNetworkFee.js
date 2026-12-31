/*
 * The network fee of one EVM WalletConnect transaction, priced the way the
 * signer fills in what the site left out (ethers populateTransaction: the
 * node's gas estimate and fee data), and whether the wallet can pay it (pure,
 * never throws).
 *
 * Input: `tx` – the canonical tx (helper/evmTxReview), with any Advanced
 * overrides applied; the network figures from
 * EVMChain.estimateWalletConnectFee: `gasNeeded` (the node's gas estimate,
 * null when it reverted), `gasPrice`, `maxFeePerGas`, `maxPriorityFeePerGas`
 * (ethers getFeeData), `baseFeePerGas` (null when unknown), `balanceWei`
 * (null when unknown) and `l1FeeWei`, what a
 * rollup charges on top for the bytes, whatever the gas price is. Numbers are
 * decimal or 0x strings.
 *
 * Output (decimal strings), or null when no gas limit or price is known:
 *   gasLimit    – the site's limit, else the node's estimate;
 *   priceWei    – the likely price per gas: the gas price, or for EIP-1559
 *                 base fee + tip, at most the max fee;
 *   maxPriceWei – the most it can be charged per gas;
 *   tipWei      – the tip that is part of it, null without EIP-1559;
 *   feeWei      – the likely fee: gas used (the estimate, at most the limit)
 *                 x the likely price, plus the L1 fee;
 *   l1FeeWei    – that L1 fee, null when it is unknown: then it is in no
 *                 number here;
 *   maxFeeWei   – gas limit x max price plus the L1 fee, what the node needs
 *                 the balance to cover;
 *   totalWei    – value + maxFeeWei;
 *   problem     – GAS_LIMIT when the site's limit is below the estimate (it
 *                 would run out of gas, fail and still pay), else BALANCE
 *                 when the balance does not cover totalWei, else null.
 */
export const EVM_FEE_PROBLEMS = {GAS_LIMIT: 'gas_limit', BALANCE: 'balance'};

class Unreadable extends Error {}

// undefined / null → null; anything else must be an integer.
const big = value => {
  if (value == null || value === '') {
    return null;
  }
  try {
    return BigInt(value);
  } catch (e) {
    throw new Unreadable();
  }
};

const isLegacy = (tx, networkMaxFee) =>
  tx.gasPrice != null ||
  tx.type === 0 ||
  tx.type === 1 ||
  (tx.maxFeePerGas == null &&
    tx.maxPriorityFeePerGas == null &&
    networkMaxFee == null);

export const computeEvmNetworkFee = ({
  tx,
  gasNeeded,
  gasPrice,
  maxFeePerGas,
  maxPriorityFeePerGas,
  baseFeePerGas,
  balanceWei,
  l1FeeWei,
}) => {
  try {
    if (!tx) {
      return null;
    }
    const siteLimit = big(tx.gasLimit);
    const needed = big(gasNeeded);
    const gasLimit = siteLimit ?? needed;
    const networkPrice = big(gasPrice);
    const networkMaxFee = big(maxFeePerGas);
    const networkTip = big(maxPriorityFeePerGas);
    let priceWei;
    let maxPriceWei;
    let tip = null;
    if (isLegacy(tx, networkMaxFee)) {
      priceWei = big(tx.gasPrice) ?? networkPrice;
      maxPriceWei = priceWei;
    } else {
      maxPriceWei = big(tx.maxFeePerGas) ?? networkMaxFee;
      tip = big(tx.maxPriorityFeePerGas) ?? networkTip;
      const baseFee = big(baseFeePerGas);
      priceWei =
        maxPriceWei !== null && baseFee !== null && tip !== null
          ? baseFee + tip < maxPriceWei
            ? baseFee + tip
            : maxPriceWei
          : maxPriceWei;
    }
    if (gasLimit === null || priceWei === null || maxPriceWei === null) {
      return null;
    }
    const gasUsed = needed !== null && needed < gasLimit ? needed : gasLimit;
    const valueWei = big(tx.value) ?? 0n;
    const knownL1Fee = big(l1FeeWei);
    const l1Fee = knownL1Fee ?? 0n;
    const maxFeeWei = gasLimit * maxPriceWei + l1Fee;
    const totalWei = valueWei + maxFeeWei;
    const balance = big(balanceWei);
    let problem = null;
    if (siteLimit !== null && needed !== null && needed > siteLimit) {
      problem = EVM_FEE_PROBLEMS.GAS_LIMIT;
    } else if (balance !== null && totalWei > balance) {
      problem = EVM_FEE_PROBLEMS.BALANCE;
    }
    return {
      gasLimit: String(gasLimit),
      gasNeeded: needed === null ? null : String(needed),
      priceWei: String(priceWei),
      maxPriceWei: String(maxPriceWei),
      tipWei: tip === null ? null : String(tip),
      feeWei: String(gasUsed * priceWei + l1Fee),
      l1FeeWei: knownL1Fee === null ? null : String(knownL1Fee),
      maxFeeWei: String(maxFeeWei),
      valueWei: String(valueWei),
      totalWei: String(totalWei),
      balanceWei: balance === null ? null : String(balance),
      problem,
    };
  } catch (e) {
    return null;
  }
};

/**
 * The transaction a wallet_sendCalls batch is priced as: the one execute()
 * the wallet sends to its own account, which pays the calls' values from its
 * balance (`value` is their sum), with the gas limit and price the batch
 * signer sets (`fee.signer` from EVMChain.estimateWalletConnectBatchFee) once
 * they are known. Null for a batch it cannot read.
 */
export const evmBatchFeeTx = (batch, fee) => {
  try {
    if (!batch?.from || !Array.isArray(batch.calls)) {
      return null;
    }
    const value = batch.calls.reduce(
      (sum, call) => sum + (big(call?.value) ?? 0n),
      0n,
    );
    return {
      from: batch.from,
      to: batch.from,
      value: String(value),
      ...fee?.signer,
    };
  } catch (e) {
    return null;
  }
};
