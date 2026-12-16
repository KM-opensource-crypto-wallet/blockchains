/*
 * Review of an Aptos WalletConnect transaction (aptos_signTransaction,
 * aptos_signAndSubmitTransaction; pure, never throws). The payload is read
 * the way AptosChain builds the transaction: an entry function, its type
 * arguments and its arguments. Plain coin and asset transfers are summarised;
 * any other function is danger; a function that hands the account's key to
 * someone else, or a function id that is not in the plain
 * `0x<address>::<module>::<name>` form, is refused (by the signer too).
 */

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const OCTAS = 100000000n;
const APTOS_COIN = '0x1::aptos_coin::AptosCoin';
const TEXT_LIMIT = 300;

const FUNCTION_ID =
  /^0x([0-9a-fA-F]{1,64})::([A-Za-z_][A-Za-z0-9_]*)::([A-Za-z_][A-Za-z0-9_]*)$/;

// Entry functions of the framework account module that change which key
// controls the account, or let another account act for it.
const TAKEOVER_FUNCTIONS = [
  '0x1::account::rotate_authentication_key',
  '0x1::account::rotate_authentication_key_call',
  '0x1::account::rotate_authentication_key_with_rotation_capability',
  '0x1::account::rotate_authentication_key_from_public_key',
  '0x1::account::offer_rotation_capability',
  '0x1::account::offer_signer_capability',
];

const clip = text =>
  text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text;

const shortAddress = hex => `0x${hex.replace(/^0+/, '').toLowerCase() || '0'}`;

/**
 * `0x0001::coin::transfer` → `0x1::coin::transfer`; null when the id is not
 * in the plain form. Module and function names are case-sensitive.
 */
export const normalizeAptosFunctionId = value => {
  const match = typeof value === 'string' ? FUNCTION_ID.exec(value) : null;
  return match ? `${shortAddress(match[1])}::${match[2]}::${match[3]}` : null;
};

/** The payload each method's signer builds the transaction from. */
export const getAptosTxPayload = (method, data) =>
  method === 'aptos_signAndSubmitTransaction'
    ? data?.transaction ?? data
    : data;

/**
 * Why a payload must not be signed, or null: its function id cannot be read,
 * or the function gives control of the account to another key.
 */
export const getAptosRefusalReason = payload => {
  const id = normalizeAptosFunctionId(payload?.function);
  if (!id) {
    return 'The function this Aptos transaction calls could not be read.';
  }
  return TAKEOVER_FUNCTIONS.includes(id)
    ? `This request (${id}) changes who controls your Aptos account.`
    : null;
};

const readAmount = value => {
  try {
    const amount = BigInt(String(value));
    return amount >= 0n ? amount : null;
  } catch (e) {
    return null;
  }
};

const formatApt = octas => {
  const fraction = (octas % OCTAS)
    .toString()
    .padStart(8, '0')
    .replace(/0+$/, '');
  return `${octas / OCTAS}${fraction ? `.${fraction}` : ''} APT`;
};

const describeArguments = args => {
  try {
    return clip(
      JSON.stringify(args, (_key, value) =>
        typeof value === 'bigint' ? value.toString() : value,
      ) ?? String(args),
    );
  } catch (e) {
    return 'Could not be shown';
  }
};

// {to, amount, asset} of the framework's transfer functions, or null.
const readTransfer = (id, typeArguments, args) => {
  if (!Array.isArray(args)) {
    return null;
  }
  if (id === '0x1::aptos_account::transfer' && args.length === 2) {
    return {to: args[0], amount: args[1], asset: APTOS_COIN};
  }
  if (
    (id === '0x1::coin::transfer' ||
      id === '0x1::aptos_account::transfer_coins') &&
    args.length === 2 &&
    typeArguments.length === 1
  ) {
    return {to: args[0], amount: args[1], asset: typeArguments[0]};
  }
  if (id === '0x1::primary_fungible_store::transfer' && args.length === 3) {
    return {to: args[1], amount: args[2], asset: `asset ${String(args[0])}`};
  }
  return null;
};

const isAptosCoin = asset => {
  const match =
    typeof asset === 'string'
      ? /^0x([0-9a-fA-F]{1,64})::aptos_coin::AptosCoin$/.exec(asset)
      : null;
  return !!match && shortAddress(match[1]) === '0x1';
};

export const reviewAptosTransaction = (method, signTypeData) => {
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
    const payload = getAptosTxPayload(method, signTypeData);
    const refusal = getAptosRefusalReason(payload);
    const id = normalizeAptosFunctionId(payload?.function);
    result.rows.push({
      label: 'Function',
      value: id ?? clip(String(payload?.function)),
    });
    if (refusal) {
      result.blocked = true;
      raise('danger', `${refusal} It cannot be signed.`);
      return result;
    }
    const typeArguments =
      payload?.type_arguments ?? payload?.typeArguments ?? [];
    const args = payload?.arguments ?? payload?.functionArguments;
    const transfer = readTransfer(
      id,
      Array.isArray(typeArguments) ? typeArguments : [],
      args,
    );
    const amount = transfer ? readAmount(transfer.amount) : null;
    if (transfer && amount !== null && typeof transfer.to === 'string') {
      result.rows.push({
        label: 'Sends',
        value: isAptosCoin(transfer.asset)
          ? `${formatApt(amount)} to ${transfer.to}`
          : `${amount} (smallest unit) of ${clip(String(transfer.asset))} to ${
              transfer.to
            }`,
      });
      return result;
    }
    if (Array.isArray(typeArguments) && typeArguments.length) {
      result.rows.push({
        label: 'Type arguments',
        value: describeArguments(typeArguments),
      });
    }
    result.rows.push({label: 'Arguments', value: describeArguments(args)});
    raise(
      'danger',
      'This transaction calls a function the wallet cannot check. Only continue if you trust this site.',
    );
  } catch (e) {
    raise('danger', 'This Aptos transaction could not be read.');
  }
  return result;
};
