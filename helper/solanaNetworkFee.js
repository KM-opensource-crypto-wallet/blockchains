/*
 * The network fee a Solana WalletConnect request costs this wallet, and
 * whether the wallet can pay it (pure, never throws). A Solana transaction
 * that fails on chain still pays its fee.
 *
 * Input: `wallet` (base58), `balanceLamports` (null when unknown) and one
 * {feePayer, feeLamports, sendsLamports} per transaction
 * (helper/solanaTxReview getSolanaFeeFacts, with the node's fee when it
 * answered).
 *
 * Output (decimal strings), or null when there is no transaction or a fee the
 * wallet pays is unknown:
 *   feeLamports   – the fees of the transactions the wallet pays for;
 *   sendsLamports – SOL the transactions send or fund from the wallet
 *                   (System transfers and new accounts only);
 *   totalLamports – fee + sent: the least the wallet needs;
 *   paidBySite    – another account pays every fee;
 *   problem       – BALANCE when the balance is below totalLamports.
 */
export const SOLANA_FEE_PROBLEMS = {BALANCE: 'balance'};

const big = value => (value == null || value === '' ? null : BigInt(value));

export const computeSolanaNetworkFee = ({
  wallet,
  balanceLamports,
  transactions,
}) => {
  try {
    if (!Array.isArray(transactions) || !transactions.length) {
      return null;
    }
    let fee = 0n;
    let sends = 0n;
    for (const item of transactions) {
      if (item?.feePayer === wallet) {
        const itemFee = big(item.feeLamports);
        if (itemFee === null) {
          return null;
        }
        fee += itemFee;
      }
      sends += big(item?.sendsLamports) ?? 0n;
    }
    const total = fee + sends;
    const balance = big(balanceLamports);
    return {
      feeLamports: String(fee),
      sendsLamports: String(sends),
      totalLamports: String(total),
      balanceLamports: balance === null ? null : String(balance),
      paidBySite: transactions.every(item => item?.feePayer !== wallet),
      problem:
        balance !== null && total > balance
          ? SOLANA_FEE_PROBLEMS.BALANCE
          : null,
    };
  } catch (e) {
    return null;
  }
};
