/*
 * Review of a WalletConnect eth_signTypedData(_v3/_v4) request (pure, never
 * throws). Permit-style signatures (EIP-2612, DAI, Permit2) let a spender move
 * tokens without an on-chain approval, and marketplace orders (Seaport, Blur)
 * can sell items from the wallet, so they are summarised and graded like the
 * approvals in evmTxReview: unlimited → danger, bounded → warn (an amount that
 * cannot be read counts as unlimited). A domain chain other than the session
 * chain is danger too, and so is a permit that names no chain. The domain is
 * read like the message: only what its type declares is signed. A Safe
 * transaction and a 1inch / CoW order are read and danger, like a marketplace
 * order. Typed data of a kind the wallet does not know is danger, with every
 * signed field listed. A row with `asset`
 * ({contract, amount}) is a token amount in its smallest unit, which the
 * screen shows in whole units for a token of the wallet. A param that cannot
 * be read is blocked:
 * parseEvmTypedDataParam is the one reading shared with EVMChain.signTypedData,
 * so the screen and the signature always come from the same data.
 */
import BigNumber from 'bignumber.js';
import {
  describeTime,
  NO_EXPIRY,
  PERMIT2_ENDS_AT_ONCE,
} from 'dok-wallet-blockchain-networks/helper/describeTime';
import {decodeEvmCalldata} from 'dok-wallet-blockchain-networks/helper/evmCalldata';
import {classifyEvmTxRisk} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {isUnlimitedAmount} from 'dok-wallet-blockchain-networks/helper/unlimitedAmount';

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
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
// Signatures for the token whose contract the domain names.
const TOKEN_CONTRACT_TYPES = ['Permit', ...TRANSFER_AUTHORIZATION_TYPES];
// The fields of a token's Permit. Other contracts use the name for more, such
// as the calls of the Ethereum Vault Connector.
const PERMIT_AMOUNT_FIELDS = ['value', 'amount', 'allowed', 'tokenId'];
const PERMIT_FIELDS = [
  ...PERMIT_AMOUNT_FIELDS,
  'owner',
  'holder',
  'spender',
  'nonce',
  'deadline',
  'expiry',
];
// Signatures that let someone move tokens.
const TOKEN_MOVE_TYPES = [
  ...TOKEN_CONTRACT_TYPES,
  ...PERMIT2_ALLOWANCE_TYPES,
  ...PERMIT2_TRANSFER_TYPES,
  ...PERMIT2_BATCH_TRANSFER_TYPES,
];
const NOT_NAMED = 'not named';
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
  return isUnlimitedAmount(amount) ? 'Unlimited' : amount.toString();
};

const isUnlimited = value => {
  const amount = readAmount(value);
  return amount === null || isUnlimitedAmount(amount);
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
// The signers read other text as another address than the one shown.
const ADDRESS_TEXT = /^0x[0-9a-fA-F]{40}$/;
// Any other text, "false" too, is signed as true.
const BOOLEANS = [true, false, 1, 0, 'true'];
const HEX_BYTES = /^(0x([0-9a-fA-F]{2})*)?$/;
const BYTES_TYPE = /^bytes(\d*)$/;
const BUILT_IN_TYPE = /^(address|bool|string|bytes\d*|u?int\d*)$/;
// A type and its list endings, such as "Item[][2]".
const TYPE_TEXT = /^([^[\]]+)(\[\d*\])*$/;
// Real sites use names like "HyperliquidTransaction:UsdSend".
const STRUCT_NAME = /^[^\s,()[\]]+$/;
// With these a name spells out further fields, which the signers sign too.
const FIELD_SEPARATOR = /[,()]/;
// Sites of Cosmos networks name no real contract; MetaMask allows these too.
const NO_CONTRACT = ['cosmos', ''];

const isPlainInteger = value =>
  typeof value === 'number'
    ? Number.isInteger(value)
    : typeof value === 'string' && INTEGER_TEXT.test(value);

const isPlainBytes = (size, value) =>
  typeof value === 'string' &&
  HEX_BYTES.test(value) &&
  (!size || value.length <= 2 + 2 * Number(size));

// A value of a built-in type, written the way every signer reads it.
const isPlainValue = (type, value) => {
  const bytes = BYTES_TYPE.exec(type);
  if (bytes) {
    return isPlainBytes(bytes[1], value);
  }
  switch (type) {
    case 'address':
      return typeof value === 'string' && ADDRESS_TEXT.test(value);
    case 'bool':
      return BOOLEANS.includes(value);
    case 'string':
      return typeof value === 'string';
    default:
      return !INTEGER_TYPE.test(type) || isPlainInteger(value);
  }
};

// The signers turn any name or type into text and also find types under
// `__proto__`, so a field the review cannot see could still be signed.
const hasPlainTypes = types => {
  const isKnownType = type => {
    const base = typeof type === 'string' && TYPE_TEXT.exec(type)?.[1];
    return !!base && (BUILT_IN_TYPE.test(base) || hasOwn(types, base));
  };
  const isPlainStruct = name =>
    name !== '__proto__' &&
    STRUCT_NAME.test(name) &&
    !BUILT_IN_TYPE.test(name) &&
    Array.isArray(types[name]) &&
    types[name].every(
      field =>
        typeof field?.name === 'string' &&
        !FIELD_SEPARATOR.test(field.name) &&
        isKnownType(field.type),
    );
  return (
    !types || (isPlainObject(types) && Object.keys(types).every(isPlainStruct))
  );
};

// Every declared value of a kind the signers can read differently, through
// lists and structs. A missing value is left to the signer.
const hasPlainValues = (types, type, value) => {
  if (value === undefined || value === null) {
    return true;
  }
  const array = ARRAY_TYPE.exec(String(type));
  if (array) {
    return (
      !Array.isArray(value) ||
      value.every(item => hasPlainValues(types, array[1], item))
    );
  }
  if (types && hasOwn(types, type)) {
    return types[type].every(
      field =>
        !hasOwn(Object(value), field.name) ||
        hasPlainValues(types, field.type, value[field.name]),
    );
  }
  return isPlainValue(String(type), value);
};

// The signers read V1 `bytes` without 0x as plain text.
const isPlainLegacyValue = ({type, value}) =>
  (type === 'bytes' && typeof value === 'string' && !/^0x/i.test(value)) ||
  hasPlainValues(null, type, value);

const hasReadableValues = ({types, primaryType, domain, message}) =>
  hasPlainTypes(types) &&
  hasPlainValues(
    types,
    'EIP712Domain',
    NO_CONTRACT.includes(domain?.verifyingContract)
      ? {...domain, verifyingContract: undefined}
      : domain,
  ) &&
  hasPlainValues(types, primaryType, message) &&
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
 * without EIP-712 fields, types or values written in a way the signers
 * read differently) is not typed data and is never signed.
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
      hasReadableValues(data)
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
        typeof item.name === 'string' &&
        isPlainLegacyValue(item),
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
  const declared = types && hasOwn(types, type) ? types[type] : null;
  if (!declared || !value || typeof value !== 'object') {
    return value;
  }
  const fields = Object.create(null);
  declared.forEach(field => {
    if (hasOwn(value, field.name)) {
      fields[field.name] = signedValue(types, field.type, value[field.name]);
    }
  });
  return fields;
};

// The message cut down to what the primary type declares; empty when the
// type or the message is missing.
const signedFields = (data, primaryType) => {
  const types =
    data.types && typeof data.types === 'object' ? data.types : null;
  const declared = types && hasOwn(types, primaryType);
  const message =
    data.message && typeof data.message === 'object' ? data.message : null;
  return declared && message && !Array.isArray(message)
    ? signedValue(types, primaryType, message)
    : Object.create(null);
};

/** The domain as it is signed: only the fields its type declares. */
export const signedDomainOf = data =>
  signedFields({types: data.types, message: data.domain}, 'EIP712Domain');

// The bridged tokens of Polygon sign their chain id as the salt of the domain
// (bytes32), without a chainId. Any other salt is far above every chain id.
const chainOfSalt = salt => {
  const number = /^0x[0-9a-f]{64}$/i.test(salt) ? BigInt(salt) : 0n;
  return number > 0n && number <= BigInt(Number.MAX_SAFE_INTEGER)
    ? number
    : null;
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
// An item for a whole collection, or for a list of its NFTs, names no number.
const orderItemRow = (label, item) => {
  const isChanging = hasChangingAmount(item);
  const amount = item?.endAmount ?? item?.startAmount;
  const isMore = isChanging || toBigInt(amount) !== 1n;
  const count = isChanging
    ? `${item.startAmount} → ${item.endAmount}`
    : describeAmount(amount);
  switch (Number(item?.itemType)) {
    case 0:
      return {
        label,
        value: isChanging
          ? `${describeNative(item.startAmount)} → ${describeNative(
              item.endAmount,
            )}`
          : describeNative(amount),
      };
    case 1:
      return isChanging
        ? {label, value: `${count} of ${item?.token}`}
        : tokenAmountRow(label, item?.token, amount);
    case 4:
    case 5:
      return {
        label,
        value: `${isMore ? `${count} × ` : ''}${
          toBigInt(item?.identifierOrCriteria) === 0n
            ? 'Any NFT'
            : 'One of a list of NFTs'
        } of ${item?.token}`,
      };
    default:
      return {
        label,
        value: `${isMore ? `${count} × ` : ''}NFT ${item?.token} #${
          item?.identifierOrCriteria
        }`,
      };
  }
};

const describeValue = value => {
  if (typeof value === 'string') {
    return clip(value);
  }
  return clip(JSON.stringify(value) ?? String(value));
};

// At most FIELD_ROW_LIMIT rows; the last one says how many are left out.
const limitRows = rows => {
  const left = rows.length - FIELD_ROW_LIMIT;
  return left > 0
    ? [
        ...rows.slice(0, FIELD_ROW_LIMIT),
        {label: 'More fields', value: `${left} more, see the raw data`},
      ]
    : rows;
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
  return limitRows(rows);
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
    ...(amount !== null && !isUnlimitedAmount(amount)
      ? {asset: {contract: String(token), amount: amount.toString()}}
      : {}),
  };
};

const ORDER_REASON =
  'This signature creates a marketplace order that can sell items from your wallet. Check what you give and what is paid to you.';

// Seaport (OpenSea and others): everything the offerer gives, what the buyer
// must pay to them, and what the buyer must pay to somebody else.
const reviewSeaportOrder = (message, walletAddress, {result, raise}) => {
  result.kind = 'order';
  const {offerer} = message;
  const owner = walletAddress || offerer;
  const itemsOf = value => (Array.isArray(value) ? value : []);
  const offer = itemsOf(message.offer);
  const paid = itemsOf(message.consideration);
  const paidToYou = paid.filter(item => sameAddress(item?.recipient, owner));
  const paidToOthers = paid.filter(item => !paidToYou.includes(item));
  if (!sameAddress(offerer, owner)) {
    result.rows.push({label: 'Order of', value: String(offerer)});
  }
  result.rows.push(
    ...(offer.length
      ? limitRows(offer.map(item => orderItemRow('You give', item)))
      : [{label: 'You give', value: 'Nothing'}]),
    ...(paidToYou.length
      ? limitRows(paidToYou.map(item => orderItemRow('Paid to you', item)))
      : [{label: 'Paid to you', value: 'Nothing'}]),
    ...limitRows(
      paidToOthers.map(item => {
        const row = orderItemRow('Paid to others', item);
        const suffix = ` to ${item?.recipient}`;
        return {
          ...row,
          value: `${row.value}${suffix}`,
          ...(row.asset ? {asset: {...row.asset, suffix}} : {}),
        };
      }),
    ),
    [...offer, ...paid].some(hasChangingAmount)
      ? {
          label: 'Order period',
          value: `${describeTime(message.startTime)} to ${describeTime(
            message.endTime,
          )}`,
        }
      : {label: 'Valid until', value: describeTime(message.endTime)},
  );
  raise('danger', ORDER_REASON);
  if (offer.length && !paidToYou.length) {
    raise('danger', 'Nothing is paid to this wallet for what it gives.');
  }
};

// A Seaport bulk listing: one signature for a whole tree of orders. Places in
// the tree that are not used hold empty orders. Null for anything else.
const BULK_ORDER_LIMIT = 50;
const readBulkOrders = ({primaryType, types}, message) => {
  const fields = primaryType === 'BulkOrder' ? types?.BulkOrder : null;
  if (
    fields?.length !== 1 ||
    !/^OrderComponents(\[\d*\])+$/.test(String(fields[0].type))
  ) {
    return null;
  }
  const orders = [message[fields[0].name]]
    .flat(Infinity)
    .filter(order => order?.offer?.length || order?.consideration?.length);
  return orders.length ? orders : null;
};

const reviewBulkOrders = (orders, walletAddress, {result, raise}) => {
  result.kind = 'order';
  // Every order is checked, also those without a place on the screen; the ones
  // with a warning of their own come first.
  const reviewed = orders.map((order, index) => {
    const one = {rows: [], index, isRisky: false};
    reviewSeaportOrder(order, walletAddress, {
      result: one,
      raise: (level, reason) => {
        one.isRisky = one.isRisky || reason !== ORDER_REASON;
        if (!result.reasons.includes(reason)) {
          raise(level, reason);
        }
      },
    });
    return one;
  });
  [
    ...reviewed.filter(one => one.isRisky),
    ...reviewed.filter(one => !one.isRisky),
  ]
    .slice(0, BULK_ORDER_LIMIT)
    .forEach(one =>
      result.rows.push(
        ...one.rows.map(row => ({
          ...row,
          label: `Order ${one.index + 1}: ${row.label}`,
        })),
      ),
    );
  if (orders.length > BULK_ORDER_LIMIT) {
    result.rows.push({
      label: 'More orders',
      value: `${orders.length - BULK_ORDER_LIMIT} more, see the raw data`,
    });
    raise(
      'danger',
      `This signs ${orders.length} orders, and only ${BULK_ORDER_LIMIT} of them are shown here.`,
    );
  }
};

// Blur counts fees in hundredths of a percent.
const BLUR_FULL_RATE = 10000n;
const HIGH_FEE_RATE = 1000n;
const BLUR_SIDES = {0: 'Buy', 1: 'Sell'};
// ETH kept in Blur's own pool contract.
const BLUR_POOL = /^0x0000000000a39bb272e79075ade125fd351887ac$/i;
const BLUR_SHOWN_FIELDS = [
  'trader',
  'side',
  'collection',
  'tokenId',
  'amount',
  'paymentToken',
  'price',
  'fees',
  'makerFee',
  'expirationTime',
];

const describeRate = rate => `${Number(rate) / 100} %`;

const reviewBlurOrder = (message, walletAddress, {result, raise}) => {
  result.kind = 'order';
  if (walletAddress && !sameAddress(message.trader, walletAddress)) {
    result.rows.push({label: 'Order of', value: String(message.trader)});
  }
  if (hasOwn(message, 'side')) {
    result.rows.push({
      label: 'Order',
      value: BLUR_SIDES[message.side] ?? `Unknown (${String(message.side)})`,
    });
  }
  if (hasOwn(message, 'tokenId')) {
    const count = readAmount(message.amount ?? 1);
    result.rows.push({
      label: 'Item',
      value: `${
        count === 1n ? '' : `${describeAmount(message.amount)} × `
      }NFT ${message.collection} #${message.tokenId}`,
    });
  } else {
    result.rows.push({label: 'Collection', value: String(message.collection)});
  }
  if (hasOwn(message, 'price')) {
    const token = String(message.paymentToken);
    result.rows.push(
      ZERO_ADDRESS.test(token) || BLUR_POOL.test(token)
        ? {label: 'Price', value: describeNative(message.price)}
        : tokenAmountRow('Price', token, message.price),
    );
  } else {
    result.rows.push({label: 'Price', value: 'Not in this request'});
  }
  const fees = Array.isArray(message.fees)
    ? message.fees
    : message.makerFee
    ? [message.makerFee]
    : [];
  result.rows.push(
    ...limitRows(
      fees.map(fee => {
        const rate = readAmount(fee?.rate);
        return {
          label: 'Fee',
          value: `${
            rate === null
              ? `${String(fee?.rate)} (could not be read)`
              : describeRate(rate)
          } to ${fee?.recipient}`,
        };
      }),
    ),
    {label: 'Valid until', value: describeTime(message.expirationTime)},
    ...fieldRows(
      Object.fromEntries(
        Object.entries(message).filter(
          ([name]) => !BLUR_SHOWN_FIELDS.includes(name),
        ),
      ),
    ),
  );
  raise('danger', ORDER_REASON);
  if (!hasOwn(message, 'price')) {
    raise(
      'danger',
      'This order names only a code for its items and prices, so the wallet cannot show them.',
    );
  }
  const totalRate = fees.reduce(
    (sum, fee) => sum + (readAmount(fee?.rate) ?? BLUR_FULL_RATE),
    0n,
  );
  if (totalRate >= HIGH_FEE_RATE) {
    raise(
      'danger',
      `${describeRate(totalRate)} of the price goes to somebody else as a fee.`,
    );
  }
};

const isTokenPermit = message => {
  const names = Object.keys(message);
  return (
    names.every(name => PERMIT_FIELDS.includes(name)) &&
    names.filter(name => PERMIT_AMOUNT_FIELDS.includes(name)).length <= 1
  );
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
  // 1inch limit orders. The first versions name no maker, and hide who is paid
  // in `takerAssetData`.
  if (
    hasOwn(message, 'maker') &&
    hasOwn(message, 'makerAsset') &&
    hasOwn(message, 'takerAsset')
  ) {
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
  const safe = String(domain.verifyingContract ?? NOT_NAMED);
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
    // `dataGas` is the name in the first Safe versions.
    const baseGas = message.baseGas ?? message.dataGas ?? 0;
    const fixedRefund = new BigNumber(message.gasPrice)
      .times(baseGas)
      .toFixed();
    result.rows.push(
      {label: 'Gas refund price', value: describeAmount(message.gasPrice)},
      ZERO_ADDRESS.test(String(message.gasToken))
        ? {label: 'Fixed gas refund', value: describeNative(fixedRefund)}
        : tokenAmountRow('Fixed gas refund', message.gasToken, fixedRefund),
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
    result.rows = limitRows(
      data.map(item => ({
        label: clip(item.name),
        value: describeValue(item.value),
      })),
    );
    raise(
      'warn',
      'This site uses an older signing format. Check every value before you approve.',
    );
    return result;
  }
  const domain = signedDomainOf(data);
  const primaryType = data.primaryType;
  const message = signedFields(data, primaryType);

  const sessionChain = toBigInt(String(chainId || '').split(':')[1]);
  const domainChain = toBigInt(domain.chainId) ?? chainOfSalt(domain.salt);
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
  if (domainChain === null) {
    result.rows.push({label: 'Signature chain', value: NOT_NAMED});
    if (TOKEN_MOVE_TYPES.includes(primaryType)) {
      raise(
        'danger',
        'This signature does not name its network, so it can count on another one too.',
      );
    }
  }
  if (TOKEN_CONTRACT_TYPES.includes(primaryType) && !domain.verifyingContract) {
    raise(
      'danger',
      'This signature does not name the contract of the token, so the wallet cannot tell which token it is for.',
    );
  }

  const swapOrder = readSwapOrder(primaryType, message);
  const bulkOrders = readBulkOrders(data, message);
  const contract = domain.verifyingContract ?? `contract ${NOT_NAMED}`;
  const tokenLabel = domain.name ? `${domain.name} (${contract})` : contract;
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

  if (primaryType === 'Permit' && isTokenPermit(message)) {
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
    // The permit of an NFT collection names one NFT, not an amount.
    if (hasOwn(message, 'tokenId')) {
      const number = String(message.tokenId);
      result.rows.push(
        {label: 'Spender', value: String(spender)},
        {label: 'NFT collection', value: String(tokenLabel)},
        {label: 'NFT number', value: number},
        {
          label: 'Signature valid until',
          value: describeTime(message.deadline),
        },
      );
      raise(
        'danger',
        `Lets ${spender} take NFT number ${number} of this collection from your wallet, without another approval.`,
      );
      return result;
    }
    // EIP-2612 names the amount `value`; some tokens name it `amount`.
    const amount = hasOwn(message, 'value') ? message.value : message.amount;
    const unlimited = isDai || isUnlimited(amount);
    result.rows.push(
      {label: 'Spender', value: String(spender)},
      {label: 'Token', value: String(tokenLabel)},
      {label: 'Amount', value: isDai ? 'Unlimited' : describeAmount(amount)},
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
  } else if (primaryType === 'OrderComponents') {
    reviewSeaportOrder(message, walletAddress, {result, raise});
  } else if (bulkOrders) {
    reviewBulkOrders(bulkOrders, walletAddress, {result, raise});
  } else if (
    primaryType === 'Order' &&
    /blur/i.test(String(domain.name || ''))
  ) {
    reviewBlurOrder(message, walletAddress, {result, raise});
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
