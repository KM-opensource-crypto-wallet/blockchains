/*
 * Review of a Tezos WalletConnect tezos_send request (pure, never throws).
 * TezosChain.sendRawTransaction sends only transfers, and of each operation
 * only its destination and amount, so that is what is shown. The rest is
 * refused by the signer and blocked here (getTezosRefusalReason): any other
 * kind of operation, a contract call (without its data the contract would only
 * keep the money), and a request for another account. A batch also shows how
 * many operations it has and their total, and every transfer to a tz address
 * can burn the cost of creating that account.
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

// Contract call data, except the empty call that every plain transfer is.
const isContractCall = ({parameters}) =>
  parameters !== undefined &&
  parameters !== null &&
  !(
    (parameters.entrypoint ?? 'default') === 'default' &&
    parameters.value?.prim === 'Unit' &&
    !parameters.value.args?.length
  );

/** Why a tezos_send request must not be signed, or null. */
export const getTezosRefusalReason = (signTypeData, walletAddress) => {
  const operations = getTezosSendOperations(signTypeData);
  if (!operations.length) {
    return 'This Tezos request could not be read.';
  }
  if (operations.some(op => op?.kind !== 'transaction')) {
    return 'This wallet only sends Tezos transfers. This request has another kind of operation, so it cannot be sent.';
  }
  if (operations.some(isContractCall)) {
    return 'This request calls a contract, and this wallet can only send plain Tezos transfers. Without the call the contract would just keep the money, so it cannot be sent.';
  }
  const accounts = [firstOf(signTypeData), ...operations].flatMap(item => [
    item.account,
    item.source,
  ]);
  return walletAddress &&
    accounts.some(account => account && account !== walletAddress)
    ? 'This request is for another Tezos account than the connected one, so it cannot be sent.'
    : null;
};

export const reviewTezosSend = (signTypeData, walletAddress) => {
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
    const refusal = getTezosRefusalReason(signTypeData, walletAddress);
    if (refusal) {
      result.blocked = true;
      raise('danger', refusal);
    }
    if (!operations.length) {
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
      if (isContractCall(op)) {
        result.rows.push({
          label: label('Contract call'),
          value: String(op.parameters.entrypoint ?? 'Could not be read'),
        });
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
