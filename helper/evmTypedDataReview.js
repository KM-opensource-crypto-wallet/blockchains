/*
 * Review of a WalletConnect eth_signTypedData(_v3/_v4) request (pure, never
 * throws). Permit-style signatures (EIP-2612, DAI, Permit2) let a spender move
 * tokens without an on-chain approval, and marketplace orders (Seaport, Blur)
 * can sell items from the wallet, so they are summarised and graded like the
 * approvals in evmTxReview: unlimited → danger, bounded → warn (an amount that
 * cannot be read counts as unlimited). A domain chain other than the session
 * chain is danger too. Typed data of a kind the wallet does not know is warn,
 * with its type and contract shown. A param that cannot be read is blocked:
 * parseEvmTypedDataParam is the one reading shared with EVMChain.signTypedData,
 * so the screen and the signature always come from the same data.
 */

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

const describeTime = seconds => {
  const value = Number(seconds);
  const date = new Date(value * 1000);
  if (!Number.isFinite(value) || Number.isNaN(date.getTime())) {
    return 'No expiry';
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

export const reviewEvmTypedData = (signTypeData, {chainId} = {}) => {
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
        value: describeTime(isDai ? message.expiry : message.deadline),
      },
    );
    gradeAllowance(spender, unlimited, 'until you revoke it');
  } else if (PERMIT2_ALLOWANCE_TYPES.includes(primaryType)) {
    result.kind = 'permit';
    const spender = message.spender;
    result.rows.push({label: 'Spender', value: String(spender)});
    if (Array.isArray(message.details)) {
      message.details.forEach((detail, i) =>
        result.rows.push({
          label: `Token ${i + 1}`,
          value: `${detail?.token}: ${describeAmount(detail?.amount)}`,
        }),
      );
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
        {label: 'Allowance expires', value: describeTime(detail.expiration)},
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
  } else {
    result.rows.push({label: 'Type', value: String(primaryType)});
    if (domain.verifyingContract || domain.name) {
      result.rows.push({label: 'For', value: String(tokenLabel)});
    }
    raise(
      'warn',
      'The wallet does not recognise this kind of signature. Sign it only if you trust this site.',
    );
  }
  return result;
};
