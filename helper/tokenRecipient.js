import {getAddress, isAddress} from 'ethers';
import {notSentError} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {refuseZeroReceiver} from 'dok-wallet-blockchain-networks/helper/zeroAddress';

/*
 * A token sent to the token's own address, or on TON and Solana to somebody's
 * token account instead of their wallet, is lost: both are valid addresses, but
 * nobody can move the tokens from there. Such a payment is refused.
 */

// 0x addresses mean the same in any letter case and with or without leading
// zeros; an Aptos coin type ("0x..::module::Name") belongs to the account
// before the "::". The send form also accepts an EVM address without its 0x and
// in the ICAP form ("XE.."). Other addresses are compared as they are.
const normalizeAddress = address => {
  const trimmed = String(address ?? '').trim();
  const spelled = isAddress(trimmed) ? getAddress(trimmed) : trimmed;
  return /^0x/i.test(spelled)
    ? spelled.split('::')[0].toLowerCase().replace(/^0x0*/, '0x')
    : spelled;
};

/**
 * Whether `to` is the address of the token itself. A chain that writes one
 * address in several ways compares them itself (`isSameAddress`).
 */
export const isTokenOwnAddress = ({chain, contractAddress, to}) => {
  const token = normalizeAddress(contractAddress);
  const receiver = normalizeAddress(to);
  if (!token || !receiver) {
    return false;
  }
  return token === receiver || !!chain?.isSameAddress?.(contractAddress, to);
};

/**
 * Throws when a token payment to `to` would be lost. The messages start with
 * "The": the Transfer screen shows only those of a failed fee estimate.
 */
export const refuseTokenRecipient = async ({chain, token, to}) => {
  if (!to) {
    return;
  }
  refuseZeroReceiver({chain, to});
  if (isTokenOwnAddress({chain, contractAddress: token?.contractAddress, to})) {
    throw notSentError(
      `The receiver is the address of the ${
        token?.symbol ? `${token.symbol} ` : ''
      }token itself, not a wallet. Tokens sent there are lost.`,
    );
  }
  if (await chain?.isTokenAccount?.({address: to})) {
    throw notSentError(
      'The receiver is a token account, not a wallet. Ask for the wallet address.',
    );
  }
};

// transfer(address,uint256): the receiver is the last 20 bytes of the first
// value.
const TRANSFER = /^0xa9059cbb0{24}([0-9a-f]{40})/i;

/**
 * The same for the calls `[to, value, data]` of a batch. They are saved
 * ready-made, so one that an older version added passed none of these checks.
 */
export const refuseBatchReceivers = async ({chain, calls}) => {
  for (const [to, , data] of calls ?? []) {
    const receiver = TRANSFER.exec(data)?.[1];
    if (receiver) {
      await refuseTokenRecipient({
        chain,
        token: {contractAddress: to},
        to: `0x${receiver}`,
      });
    } else {
      refuseZeroReceiver({chain, to});
    }
  }
};
