/*
 * Review of a WalletConnect eth_signTypedData(_v3/_v4) request (pure, never
 * throws). Permit-style signatures (EIP-2612, DAI, Permit2) let a spender move
 * tokens without an on-chain approval, and marketplace orders (Seaport, Blur)
 * can sell items from the wallet, so they are summarised and graded like the
 * approvals in evmTxReview: unlimited → danger, bounded → warn (an amount that
 * cannot be read counts as unlimited). A domain chain other than the session
 * chain is danger too. A Safe transaction and a 1inch / CoW order are read and
 * danger, like a marketplace order. Typed data of a kind the wallet does not
 * know is danger, with every signed field listed. A row with `asset`
 * ({contract, amount}) is a token amount in its smallest unit, which the
 * screen shows in whole units for a token of the wallet. A param that cannot
 * be read is blocked:
 * parseEvmTypedDataParam is the one reading shared with EVMChain.signTypedData,
 * so the screen and the signature always come from the same data.
 */
import BigNumber from 'bignumber.js';
import {decodeEvmCalldata} from 'dok-wallet-blockchain-networks/helper/evmCalldata';
import {classifyEvmTxRisk} from 'dok-wallet-blockchain-networks/helper/evmTxReview';

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const UNLIMITED = 2n ** 128n;
const PERMIT2_ALLOWANCE_TYPES = ['PermitSingle', 'PermitBatch'];
const PERMIT2_TRANSFER_TYPES = [
  'PermitTransferFrom',
  'PermitWitnessTransferFrom',
];
const PERMIT2_BATCH_TRANSFER_TYPES = [
  'PermitBatchTransferFrom',
  'PermitBatchWitnessTransferFrom',
];
// ERC-3009: a signature that moves `value` from the signer to `to` once.
const TRANSFER_AUTHORIZATION_TYPES = [
  'TransferWithAuthorization',
  'ReceiveWithAuthorization',
];
const V1_ROW_LIMIT = 20;
const V1_VALUE_LIMIT = 200;
const FIELD_ROW_LIMIT = 40;
const ZERO_ADDRESS = /^0x0{40}$/i;
// How CoW writes "the chain's own coin" as the token to receive.
const NATIVE_COIN_ADDRESS = /^0xe{40}$/i;
const DELEGATE_CALL = 1n;
// The fields of a Permit2 transfer every version has; any other one is the
// witness: the order the signature is bound to.
const PERMIT2_TRANSFER_FIELDS = ['permitted', 'spender', 'nonce', 'deadline'];

// A JSON number is converted directly: String(1e60) is "1e+60", which BigInt
// rejects, but the signer encodes the number as 10^60.
const toBigInt = value => {
  try {
    if (value === undefined || value === null || value === '') {
      return null;
    }
    if (typeof value === 'number') {
      return Number.isInteger(value) ? BigInt(value) : null;
    }
    return BigInt(String(value));
  } catch (e) {
    return null;
  }
};

// An amount that is missing, not a whole number or negative cannot be shown
// as a real limit, so it is treated as unlimited.
const readAmount = value => {
  const amount = toBigInt(value);
  return amount === null || amount < 0n ? null : amount;
};

const describeAmount = value => {
  const amount = readAmount(value);
  if (amount === null) {
    return `${String(value)} (could not be read)`;
  }
  return amount >= UNLIMITED ? 'Unlimited' : amount.toString();
};

const isUnlimited = value => {
  const amount = readAmount(value);
  return amount === null || amount >= UNLIMITED;
};

// `zero`: what a 0 means for this field, when it is not a date. DAI's permit
// has no expiry at 0; a Permit2 allowance set to 0 ends in the block that
// sets it.
const NO_EXPIRY = 'No expiry';
const PERMIT2_ENDS_AT_ONCE = 'When it is used (same block)';
const describeTime = (seconds, zero) => {
  if (zero !== undefined && toBigInt(seconds) === 0n) {
    return zero;
  }
  const value = Number(seconds);
  const date = new Date(value * 1000);
  if (!Number.isFinite(value) || Number.isNaN(date.getTime())) {
    return NO_EXPIRY;
  }
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};

const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const hasOwn = (object, key) =>
  Object.prototype.hasOwnProperty.call(object, key);

const ARRAY_TYPE = /^(.+)\[\d*\]$/;
const INTEGER_TYPE = /^u?int\d*$/;
// The spellings of an integer that BigInt and every signer read the same.
// "0b1", "0o7", "0X10" and "12h" are read as other numbers by the mobile
// signer, so the amount shown would not be the amount signed.
const INTEGER_TEXT = /^(-?\d+|0x[0-9a-fA-F]+)$/;
const isPlainInteger = value =>
  typeof value === 'number'
    ? Number.isInteger(value)
    : typeof value === 'string' && INTEGER_TEXT.test(value);

// Every declared integer in `value`, through lists and structs. A missing
// value is left to the signer.
const hasPlainIntegers = (types, type, value) => {
  if (value === undefined || value === null) {
    return true;
  }
  const array = ARRAY_TYPE.exec(String(type));
  if (array) {
    return (
      !Array.isArray(value) ||
      value.every(item => hasPlainIntegers(types, array[1], item))
    );
  }
  if (types && hasOwn(types, type)) {
    return (
      !Array.isArray(types[type]) ||
      types[type].every(
        field =>
          typeof field?.name !== 'string' ||
          !hasOwn(Object(value), field.name) ||
          hasPlainIntegers(types, field.type, value[field.name]),
      )
    );
  }
  return !INTEGER_TYPE.test(String(type)) || isPlainInteger(value);
};

const hasReadableIntegers = ({types, primaryType, domain, message}) =>
  hasPlainIntegers(types, 'EIP712Domain', domain) &&
  hasPlainIntegers(types, primaryType, message) &&
  // Shown as the signature's chain also when the domain does not declare it.
  (domain?.chainId === undefined ||
    domain.chainId === null ||
    isPlainInteger(domain.chainId));

/**
 * The one reading of an eth_signTypedData(_v3/_v4) param, used by the review,
 * the request screen and EVMChain.signTypedData. Accepts a JSON string or a
 * plain object. Returns {data, version} or null when it cannot be read:
 *   V4 – an object with types, primaryType or domain (EIP-712);
 *   V1 – a JSON string holding the legacy list of {type, name, value}.
 * Anything else (a list passed as the param itself, a number, an object
 * without EIP-712 fields, an integer written in a way the signers read
 * differently) is not typed data and is never signed.
 */
export const parseEvmTypedDataParam = raw => {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch (e) {
      return null;
    }
  } else if (!isPlainObject(raw)) {
    return null;
  }
  if (isPlainObject(data)) {
    return (data.types || data.primaryType || data.domain) &&
      hasReadableIntegers(data)
      ? {data, version: 'V4'}
      : null;
  }
  const isLegacyList =
    Array.isArray(data) &&
    data.length > 0 &&
    data.every(
      item =>
        isPlainObject(item) &&
        typeof item.type === 'string' &&
        typeof item.name === 'string',
    );
  return isLegacyList ? {data, version: 'V1'} : null;
};

const clip = text =>
  text.length > V1_VALUE_LIMIT ? `${text.slice(0, V1_VALUE_LIMIT)}…` : text;

// Only declared fields are signed, so the review reads nothing else: a value
// is cut down to the fields its type declares, through nested structs and
// arrays of them. An undeclared field then reads as missing ("could not be
// read"). The copies have no prototype, so a field named `__proto__` is just
// a field.
const signedValue = (types, type, value) => {
  const array = ARRAY_TYPE.exec(String(type));
  if (array) {
    return Array.isArray(value)
      ? value.map(item => signedValue(types, array[1], item))
      : value;
  }
  const declared =
    types && hasOwn(types, type) && Array.isArray(types[type])
      ? types[type]
      : null;
  if (!declared || !value || typeof value !== 'object') {
    return value;
  }
  const fields = Object.create(null);
  declared.forEach(field => {
    const name = field?.name;
    if (typeof name === 'string' && hasOwn(value, name)) {
      fields[name] = signedValue(types, field?.type, value[name]);
    }
  });
  return fields;
};

// The message cut down to what the primary type declares; empty when the
// type or the message is missing.
const signedFields = (data, primaryType) => {
  const types =
    data.types && typeof data.types === 'object' ? data.types : null;
  const declared =
    types && hasOwn(types, primaryType) && Array.isArray(types[primaryType]);
  const message =
    data.message && typeof data.message === 'object' ? data.message : null;
  return declared && message && !Array.isArray(message)
    ? signedValue(types, primaryType, message)
    : Object.create(null);
};

const sameAddress = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.toLowerCase() === b.toLowerCase();

const hasChangingAmount = item =>
  item?.startAmount !== undefined &&
  item?.endAmount !== undefined &&
  String(item.startAmount) !== String(item.endAmount);

// Seaport moves an amount from startAmount to endAmount over the order period,
// so both ends are shown when they differ.
const describeOrderItem = item => {
  const amount = hasChangingAmount(item)
    ? `${item.startAmount} → ${item.endAmount}`
    : item?.endAmount ?? item?.startAmount;
  switch (Number(item?.itemType)) {
    case 0:
      return `${amount} (native coin, smallest unit)`;
    case 1:
      return `${amount} of ${item?.token}`;
    default:
      return `NFT ${item?.token} #${item?.identifierOrCriteria}`;
  }
};

const describeValue = value => {
  if (typeof value === 'string') {
    return clip(value);
  }
  return clip(JSON.stringify(value) ?? String(value));
};

// Every signed value as a row, nested structs and lists under their path
// ("order.maker", "items 1.token"). More than the limit: the last row says how
// many are left (all of them are in the raw view).
const fieldRows = (fields, path = '') => {
  const rows = [];
  const add = (value, label) => {
    if (Array.isArray(value) && value.some(item => Object(item) === item)) {
      value.forEach((item, i) => add(item, `${label} ${i + 1}`));
    } else if (isPlainObject(value)) {
      Object.keys(value).forEach(key =>
        add(value[key], label ? `${label}.${key}` : key),
      );
    } else {
      rows.push({label: clip(label), value: describeValue(value)});
    }
  };
  add(fields, path);
  const left = rows.length - FIELD_ROW_LIMIT;
  return left > 0
    ? [
        ...rows.slice(0, FIELD_ROW_LIMIT),
        {label: 'More fields', value: `${left} more, see the raw data`},
      ]
    : rows;
};

const describeNative = value => {
  const amount = readAmount(value);
  return amount === null
    ? `${String(value)} (could not be read)`
    : `${new BigNumber(amount.toString())
        .shiftedBy(-18)
        .toFixed()} of the network's coin`;
};

const tokenAmountRow = (label, token, value) => {
  if (NATIVE_COIN_ADDRESS.test(String(token))) {
    return {label, value: describeNative(value)};
  }
  const amount = readAmount(value);
  return {
    label,
    value: `${describeAmount(value)} of ${token}`,
    ...(amount !== null && amount < UNLIMITED
      ? {asset: {contract: String(token), amount: amount.toString()}}
      : {}),
  };
};

// 1inch `makerTraits` (v4): the order is filled whole or not at all; it has an
// extension, which can hold a contract that decides the amounts.
const NO_PARTIAL_FILLS = 2n ** 255n;
const HAS_EXTENSION = 2n ** 249n;

// A swap order another service fills later: {maker, receiver, sellToken,
// sellAmount, buyToken, buyAmount, validTo, isFilledInParts, canAmountChange},
// or null when it is not one.
const readSwapOrder = (primaryType, message) => {
  if (primaryType !== 'Order') {
    return null;
  }
  // 1inch limit orders (every version).
  if (hasOwn(message, 'makerAsset') && hasOwn(message, 'takerAsset')) {
    // Null before v4, where a contract could always decide the amounts.
    const traits = readAmount(message.makerTraits);
    return {
      maker: message.maker,
      receiver: message.receiver,
      sellToken: message.makerAsset,
      sellAmount: message.makingAmount ?? message.makerAmount,
      buyToken: message.takerAsset,
      buyAmount: message.takingAmount ?? message.takerAmount,
      isFilledInParts: traits !== null && !(traits & NO_PARTIAL_FILLS),
      canAmountChange: traits === null || !!(traits & HAS_EXTENSION),
    };
  }
  // CoW Protocol, and others with the same fields.
  if (hasOwn(message, 'sellToken') && hasOwn(message, 'buyToken')) {
    const sell = readAmount(message.sellAmount);
    const fee = readAmount(message.feeAmount ?? 0);
    return {
      receiver: message.receiver,
      sellToken: message.sellToken,
      // The fee is taken from the sold token on top of the amount.
      sellAmount:
        sell === null || fee === null
          ? message.sellAmount
          : (sell + fee).toString(),
      buyToken: message.buyToken,
      buyAmount: message.buyAmount,
      validTo: message.validTo,
      // Like the signer, which reads every value but an empty one as yes.
      isFilledInParts: !!message.partiallyFillable,
    };
  }
  return null;
};

const reviewSwapOrder = (order, walletAddress, {result, raise}) => {
  result.kind = 'order';
  const isOwnOrder = !order.maker || sameAddress(order.maker, walletAddress);
  const isPaidToMaker =
    !order.receiver || ZERO_ADDRESS.test(String(order.receiver));
  const isPaidToWallet = isPaidToMaker
    ? isOwnOrder
    : sameAddress(order.receiver, walletAddress);
  if (!isOwnOrder) {
    result.rows.push({label: 'Order of', value: String(order.maker)});
  }
  result.rows.push(
    tokenAmountRow('You give', order.sellToken, order.sellAmount),
    tokenAmountRow(
      order.canAmountChange ? 'You get' : 'You get at least',
      order.buyToken,
      order.buyAmount,
    ),
    ...(order.canAmountChange
      ? [
          {
            label: 'What you get can change',
            value: 'Yes, a contract can decide the final amount',
          },
        ]
      : []),
    ...(order.isFilledInParts
      ? [{label: 'Can be filled in parts', value: 'Yes'}]
      : []),
    {
      label: 'Paid to',
      value: isPaidToWallet
        ? 'This wallet'
        : String(isPaidToMaker ? order.maker : order.receiver),
    },
  );
  if (order.validTo !== undefined) {
    result.rows.push({
      label: 'Valid until',
      value: describeTime(order.validTo),
    });
  }
  raise(
    'danger',
    'This signature lets a swap service take what you give from your wallet. Check what you give, what you get and who is paid.',
  );
  if (!isPaidToWallet) {
    raise('danger', 'What you get is not paid to this wallet.');
  }
  if (isUnlimited(order.sellAmount)) {
    raise('danger', 'It can take all of this token from your wallet.');
  }
};

const reviewSafeTransaction = (
  message,
  domain,
  {result, raise, knownTokens},
) => {
  result.kind = 'safeTransaction';
  const safe = String(domain.verifyingContract);
  const data = message.data === undefined ? '0x' : String(message.data);
  const isDelegateCall = toBigInt(message.operation) !== 0n;
  const decoded = decodeEvmCalldata(data);
  result.rows.push(
    {label: 'Safe account', value: safe},
    {label: 'To', value: String(message.to)},
    {label: 'Amount', value: describeNative(message.value)},
  );
  if (isDelegateCall) {
    result.rows.push({
      label: 'Type',
      value:
        toBigInt(message.operation) === DELEGATE_CALL
          ? 'Delegate call'
          : `Unknown (${String(message.operation)})`,
    });
  }
  // What the Safe itself does, read like a transaction sent from it.
  const call = classifyEvmTxRisk({
    tx: {from: safe, to: String(message.to), data, value: '0x0'},
    decoded,
    knownTokens,
  });
  if (decoded.kind === 'decoded') {
    result.rows.push(
      {label: 'Call', value: decoded.signature},
      ...call.rows
        .filter(row => row.label !== 'Function')
        .map(row => ({label: `Call: ${row.label}`, value: row.value})),
    );
  } else if (decoded.kind === 'unknown') {
    result.rows.push({label: 'Call data', value: clip(data)});
  }
  const gasPrice = readAmount(message.gasPrice ?? 0);
  if (gasPrice !== 0n) {
    result.rows.push(
      {label: 'Gas refund price', value: describeAmount(message.gasPrice)},
      {label: 'Gas refund token', value: String(message.gasToken)},
      {label: 'Gas refund to', value: String(message.refundReceiver)},
    );
  }
  result.rows.push({label: 'Safe nonce', value: String(message.nonce)});
  raise(
    'danger',
    `Approves a transaction of the Safe account ${safe}. With enough approvals, anyone can send it.`,
  );
  if (isDelegateCall) {
    raise(
      'danger',
      "It runs another contract's code with full control over the Safe account.",
    );
  }
  if (gasPrice !== 0n) {
    raise('danger', 'It also pays a gas refund out of the Safe account.');
  }
  call.reasons.forEach(reason => raise('danger', `In the Safe: ${reason}`));
};

export const reviewEvmTypedData = (
  signTypeData,
  {chainId, walletAddress, knownTokens} = {},
) => {
  const result = {level: 'none', kind: 'typedData', reasons: [], rows: []};
  const raise = (level, reason) => {
    if (LEVEL_RANK[level] > LEVEL_RANK[result.level]) {
      result.level = level;
    }
    if (reason) {
      result.reasons.push(reason);
    }
  };
  const parsed = parseEvmTypedDataParam(signTypeData);
  if (!parsed) {
    return {
      ...result,
      level: 'danger',
      kind: 'unreadable',
      blocked: true,
      reasons: ['This request could not be read, so it cannot be signed.'],
    };
  }
  const {data} = parsed;
  if (parsed.version === 'V1') {
    result.kind = 'typedDataV1';
    data.slice(0, V1_ROW_LIMIT).forEach(item =>
      result.rows.push({
        label: clip(item.name),
        value: clip(
          typeof item.value === 'string'
            ? item.value
            : JSON.stringify(item.value) ?? String(item.value),
        ),
      }),
    );
    raise(
      'warn',
      'This site uses an older signing format. Check every value before you approve.',
    );
    return result;
  }
  const domain = data.domain || {};
  const primaryType = data.primaryType;
  const message = signedFields(data, primaryType);

  const sessionChain = toBigInt(String(chainId || '').split(':')[1]);
  const domainChain = toBigInt(domain.chainId);
  if (
    sessionChain !== null &&
    domainChain !== null &&
    sessionChain !== domainChain
  ) {
    result.rows.push({label: 'Signature chain', value: domainChain.toString()});
    raise(
      'danger',
      `This signature is for chain ${domainChain}, but the site is connected on chain ${sessionChain}.`,
    );
  }

  const swapOrder = readSwapOrder(primaryType, message);
  const tokenLabel = domain.name
    ? `${domain.name} (${domain.verifyingContract})`
    : domain.verifyingContract;
  // `until`: EIP-2612 / DAI allowances last until revoked (their deadline only
  // limits when the signature can be used); Permit2 allowances expire.
  const gradeAllowance = (spender, unlimited, until) =>
    unlimited
      ? raise(
          'danger',
          `Lets ${spender} move all of this token from your wallet ${until}, without another approval.`,
        )
      : raise(
          'warn',
          `Lets ${spender} move up to this amount of the token from your wallet without another approval.`,
        );

  if (primaryType === 'Permit') {
    result.kind = 'permit';
    const spender = message.spender;
    // `message` holds declared fields only, so DAI's `allowed` counts only
    // when the Permit type declares it.
    const isDai = hasOwn(message, 'allowed');
    if (isDai && !message.allowed) {
      result.kind = 'revoke';
      result.rows.push({label: 'Spender', value: String(spender)});
      return result;
    }
    // EIP-2612 names the amount `value`; some tokens name it `amount`.
    const amount = hasOwn(message, 'value') ? message.value : message.amount;
    const unlimited = isDai || isUnlimited(amount);
    result.rows.push(
      {label: 'Spender', value: String(spender)},
      {label: 'Token', value: String(tokenLabel)},
      {
        label: 'Amount',
        value: isDai ? 'Unlimited' : describeAmount(amount),
      },
      {
        label: 'Signature valid until',
        value: isDai
          ? describeTime(message.expiry, NO_EXPIRY)
          : describeTime(message.deadline),
      },
    );
    gradeAllowance(spender, unlimited, 'until you revoke it');
  } else if (PERMIT2_ALLOWANCE_TYPES.includes(primaryType)) {
    result.kind = 'permit';
    const spender = message.spender;
    result.rows.push({label: 'Spender', value: String(spender)});
    if (Array.isArray(message.details)) {
      message.details.forEach((detail, i) =>
        result.rows.push(
          {
            label: `Token ${i + 1}`,
            value: `${detail?.token}: ${describeAmount(detail?.amount)}`,
          },
          {
            label: `Token ${i + 1} allowance expires`,
            value: describeTime(detail?.expiration, PERMIT2_ENDS_AT_ONCE),
          },
        ),
      );
      result.rows.push({
        label: 'Signature valid until',
        value: describeTime(message.sigDeadline),
      });
      gradeAllowance(
        spender,
        message.details.some(detail => isUnlimited(detail?.amount)),
        'until the allowance expires',
      );
    } else {
      const detail = message.details || {};
      result.rows.push(
        {label: 'Token', value: String(detail.token)},
        {label: 'Amount', value: describeAmount(detail.amount)},
        {
          label: 'Allowance expires',
          value: describeTime(detail.expiration, PERMIT2_ENDS_AT_ONCE),
        },
        {
          label: 'Signature valid until',
          value: describeTime(message.sigDeadline),
        },
      );
      gradeAllowance(
        spender,
        isUnlimited(detail.amount),
        'until the allowance expires',
      );
    }
  } else if (
    PERMIT2_TRANSFER_TYPES.includes(primaryType) ||
    PERMIT2_BATCH_TRANSFER_TYPES.includes(primaryType)
  ) {
    result.kind = 'permitTransfer';
    const spender = message.spender;
    const permitted = Array.isArray(message.permitted)
      ? message.permitted
      : [message.permitted || {}];
    result.rows.push({label: 'Spender', value: String(spender)});
    if (permitted.length === 1 && !Array.isArray(message.permitted)) {
      result.rows.push(
        {label: 'Token', value: String(permitted[0].token)},
        {label: 'Amount', value: describeAmount(permitted[0].amount)},
      );
    } else {
      permitted.forEach((item, i) =>
        result.rows.push({
          label: `Token ${i + 1}`,
          value: `${item?.token}: ${describeAmount(item?.amount)}`,
        }),
      );
    }
    result.rows.push({
      label: 'Signature valid until',
      value: describeTime(message.deadline),
    });
    // The order behind the transfer (UniswapX and others): what is paid back,
    // and to whom, is only in here.
    const witness = Object.keys(message).filter(
      name => !PERMIT2_TRANSFER_FIELDS.includes(name),
    );
    witness.forEach(name =>
      result.rows.push(...fieldRows(message[name], name)),
    );
    if (permitted.some(item => isUnlimited(item?.amount))) {
      raise(
        'danger',
        `Lets ${spender} take all of this token from your wallet once, without another approval.`,
      );
    } else {
      raise(
        'warn',
        `Lets ${spender} take this amount of the token from your wallet once, without another approval.`,
      );
    }
  } else if (
    primaryType === 'OrderComponents' ||
    (primaryType === 'Order' && /blur/i.test(String(domain.name || '')))
  ) {
    result.kind = 'order';
    const offerer = message.offerer ?? message.trader;
    const offer = Array.isArray(message.offer) ? message.offer : [];
    const paidToYou = (
      Array.isArray(message.consideration) ? message.consideration : []
    ).filter(item => sameAddress(item?.recipient, offerer));
    if (primaryType === 'OrderComponents') {
      result.rows.push(
        {label: 'You give', value: `${offer.length} item(s)`},
        {
          label: 'Paid to you',
          value: paidToYou.length
            ? paidToYou.map(describeOrderItem).join(', ')
            : 'Nothing',
        },
      );
      if ([...offer, ...paidToYou].some(hasChangingAmount)) {
        result.rows.push({
          label: 'Order period',
          value: `${describeTime(message.startTime)} to ${describeTime(
            message.endTime,
          )}`,
        });
      }
    } else {
      result.rows.push(
        {label: 'Collection', value: String(message.collection)},
        {label: 'Price', value: String(message.price)},
      );
    }
    raise(
      'danger',
      'This signature creates a marketplace order that can sell items from your wallet. Check what you give and what is paid to you.',
    );
  } else if (TRANSFER_AUTHORIZATION_TYPES.includes(primaryType)) {
    result.kind = 'permitTransfer';
    const receiver = message.to;
    result.rows.push(
      {label: 'To', value: String(receiver)},
      {label: 'Token', value: String(tokenLabel)},
      {label: 'Amount', value: describeAmount(message.value)},
      {
        label: 'Signature valid until',
        value: describeTime(message.validBefore),
      },
    );
    if (isUnlimited(message.value)) {
      raise(
        'danger',
        `Moves all of this token from your wallet to ${receiver}, without another approval.`,
      );
    } else {
      raise(
        'warn',
        `Moves this amount of the token from your wallet to ${receiver} once, without another approval.`,
      );
    }
  } else if (primaryType === 'SafeTx') {
    reviewSafeTransaction(message, domain, {result, raise, knownTokens});
  } else if (swapOrder) {
    reviewSwapOrder(swapOrder, walletAddress, {result, raise});
  } else {
    result.rows.push({label: 'Type', value: String(primaryType)});
    if (domain.verifyingContract || domain.name) {
      result.rows.push({label: 'For', value: String(tokenLabel)});
    }
    result.rows.push(...fieldRows(message));
    raise(
      'danger',
      'The wallet does not know this kind of signature, so it cannot tell you what it allows. It could let someone move your funds. Check every value, and sign only if you trust this site.',
    );
  }
  return result;
};
