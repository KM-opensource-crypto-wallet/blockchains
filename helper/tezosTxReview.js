/*
 * Review of a Tezos WalletConnect tezos_send request (pure, never throws).
 * TezosChain.sendRawTransaction sends only transfers, and of each operation
 * only its destination and amount, so that is what is shown. Any other kind
 * of operation is refused by the signer and blocked here. Contract call data
 * in the request is not sent, which is flagged: the transfer then does
 * something else than the site intended. A batch also shows how many
 * operations it has and their total, and every transfer to a tz address can
 * burn the cost of creating that account.
 */

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const MUTEZ = 1000000n;
// A transfer to a tz address that does not exist yet burns the storage of the
// new account: 257 bytes x 250 mutez.
const NEW_ACCOUNT_BURN_MUTEZ = 64250n;
const IMPLICIT_ADDRESS = /^tz[1-4]/;
const MANY_TRANSFERS = 5;

const firstOf = data => (Array.isArray(data) ? data[0] : data);

const formatTez = mutez => {
  const value = BigInt(mutez);
  const fraction = String(value % MUTEZ)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return `${value / MUTEZ}${fraction ? `.${fraction}` : ''} XTZ`;
};

const newAddressFee = count =>
  count === 1
    ? `Up to ${formatTez(NEW_ACCOUNT_BURN_MUTEZ)} burned if the address is new`
    : `Up to ${count} × ${formatTez(
        NEW_ACCOUNT_BURN_MUTEZ,
      )} burned if the addresses are new`;

// The operations of a request, as the signer reads them.
export const getTezosSendOperations = signTypeData => {
  const operations = firstOf(signTypeData)?.operations;
  return Array.isArray(operations) ? operations : [];
};

// The amount in mutez exactly as the signer converts it (Number(amount)),
// or null when that is not a whole, non-negative number.
export const readTezosAmount = amount => {
  const mutez = Number(amount);
  return Number.isSafeInteger(mutez) && mutez >= 0 ? mutez : null;
};

export const reviewTezosSend = signTypeData => {
  const result = {level: 'none', reasons: [], rows: [], blocked: false};
  const raise = (level, reason) => {
    if (LEVEL_RANK[level] > LEVEL_RANK[result.level]) {
      result.level = level;
    }
    if (reason && !result.reasons.includes(reason)) {
      result.reasons.push(reason);
    }
  };
  try {
    const operations = getTezosSendOperations(signTypeData);
    if (!operations.length) {
      raise('danger', 'This Tezos request could not be read.');
      return result;
    }
    let total = 0n;
    // The total is shown only when every amount could be read.
    let isTotalKnown = true;
    const implicitDestinations = new Set();
    operations.forEach((op, index) => {
      const label = name =>
        operations.length > 1 ? `#${index + 1} ${name}` : name;
      if (op?.kind !== 'transaction') {
        result.rows.push({label: label('Operation'), value: String(op?.kind)});
        result.blocked = true;
        raise(
          'danger',
          'This wallet only sends Tezos transfers. This request has another kind of operation, so it cannot be sent.',
        );
        return;
      }
      const mutez = readTezosAmount(op.amount);
      if (mutez === null || typeof op.destination !== 'string') {
        result.rows.push({
          label: label('Sends'),
          value: 'An amount or address the wallet cannot read',
        });
        raise('danger', 'This Tezos request could not be read.');
        isTotalKnown = false;
        return;
      }
      result.rows.push({
        label: label('Sends'),
        value: `${formatTez(mutez)} to ${op.destination}`,
      });
      total += BigInt(mutez);
      if (IMPLICIT_ADDRESS.test(op.destination)) {
        implicitDestinations.add(op.destination);
      }
      if (op.parameters !== undefined && op.parameters !== null) {
        result.rows.push({
          label: label('Contract call data'),
          value: 'Not sent by this wallet',
        });
        raise(
          'danger',
          'This request includes a contract call that this wallet does not send: only the amount is sent to the contract address. Only continue if you know that is what you want.',
        );
      }
    });
    if (operations.length > 1) {
      result.rows.push(
        {label: 'Operations', value: String(operations.length)},
        {
          label: 'Total sent',
          value: isTotalKnown ? formatTez(total) : 'Unknown',
        },
      );
    }
    if (implicitDestinations.size) {
      result.rows.push({
        label: 'New address fee',
        value: newAddressFee(implicitDestinations.size),
      });
    }
    if (operations.length > MANY_TRANSFERS) {
      raise(
        'warn',
        'Many transfers in one request. Check every address and amount before you continue.',
      );
    }
  } catch (e) {
    raise('danger', 'This Tezos request could not be read.');
  }
  return result;
};
