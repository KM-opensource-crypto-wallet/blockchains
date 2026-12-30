import {notSentError} from 'dok-wallet-blockchain-networks/helper/sendErrors';

/**
 * Whether an address consists of zeros only. It is well-formed on most
 * networks, and what a program shows when a field was never filled in, but
 * nobody has its key: money sent there is lost. `bytes` is what the network's
 * own library reads from the address.
 */
export const isAllZero = bytes =>
  !!bytes?.length && Array.from(bytes).every(byte => byte === 0);

/**
 * Throws when a payment would go to an address of zeros. The forms refuse one
 * already, but a payment saved by an older version, or the address of a sale,
 * passes no form. The message starts with "The": the Transfer screen shows
 * only those of a failed fee estimate.
 */
export const refuseZeroReceiver = ({chain, to}) => {
  let isZero = false;
  try {
    isZero = !!to && !!chain?.isZeroAddress?.({address: to});
  } catch (e) {
    // Not an address of this network: the chain says so itself.
  }
  if (isZero) {
    throw notSentError(
      'The receiver is an address of zeros only. Nobody has its key: money sent there is lost.',
    );
  }
};
