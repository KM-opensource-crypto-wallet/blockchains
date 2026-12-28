import {ethers} from 'ethers';
import erc20 from '../../abis/erc20.json';
import {
  getRevertReason,
  isAllowanceMissing,
  isCallReverted,
} from '../../helper/evmCallError';

/**
 * Gas limit of a deposit, 10 % above what the node measured.
 *
 * A deposit the pool refuses (full, paused) is refused here with the reason:
 * with a guessed limit it would fail on the network and cost the fee. The
 * fixed `fallback` is only for a node that does not know the approval yet,
 * which was confirmed a moment ago. An error that is no refusal is thrown as
 * it is, so the next node is asked.
 */
export const estimateDepositGas = async ({
  estimate,
  fallback,
  providerName,
  contractAddress,
  owner,
  spender,
  amountInWei,
  walletSigner,
}) => {
  try {
    return ((await estimate()) * 110n) / 100n;
  } catch (e) {
    if (!isCallReverted(e)) {
      throw e;
    }
    const token = new ethers.Contract(contractAddress, erc20, walletSigner);
    // Behind one address the test run and the allowance can come from two
    // servers, one of them a block late.
    if (
      isAllowanceMissing(e) ||
      (await token.allowance(owner, spender)) < amountInWei
    ) {
      return fallback;
    }
    const reason = getRevertReason(e);
    throw Object.assign(
      new Error(
        `The ${providerName} pool does not accept this deposit now${
          reason ? ` (${reason})` : ''
        }. Nothing was sent. Try a smaller amount or another provider.`,
      ),
      {userTitle: 'Transaction not sent', isPoolRefusal: true},
    );
  }
};
