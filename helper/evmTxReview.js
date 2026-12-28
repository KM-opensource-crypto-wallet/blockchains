/**
 * Review of a WalletConnect eth_sendTransaction / eth_signTransaction request.
 *
 * Pure and platform-free; unit-tested in node. Three jobs:
 *  - buildEvmWalletConnectTx: the ONE canonical, allow-listed transaction
 *    object. The approval UI renders it, the thunk re-derives it from the store
 *    and compares digests, and the EVM signer signs exactly it (KIML-002).
 *  - classifyEvmTxRisk: what the user must be warned about (unlimited
 *    approvals, operator grants, opaque calldata, contract creation).
 *  - reviewEvmWalletConnectTx: the two above plus the decoded calldata, never
 *    throwing so the modal can always render something and refuse approval.
 */
import {ethers} from 'ethers';
import {describeTime, PERMIT2_ENDS_AT_ONCE} from './describeTime';
import {UNKNOWN_TOKEN_NOTE} from './tokenReview';
import {isUnlimitedAmount} from './unlimitedAmount';
import {
  decodeBatchExecuteCalls,
  decodeEvmCalldata,
  PERMIT2_STANDARD,
  UNDECODABLE_CALLDATA_WARNING,
} from './evmCalldata';

export class EvmWalletConnectTxError extends Error {
  constructor(message, field, code = -32602) {
    super(message);
    this.name = 'EvmWalletConnectTxError';
    this.field = field;
    this.code = code;
  }
}

const fail = (message, field, code) => {
  throw new EvmWalletConnectTxError(message, field, code);
};

// EIP-5792 wallet_sendCalls error codes.
const UNSUPPORTED_CAPABILITY = 5700;
export const UNSUPPORTED_CHAIN = 5710;
const BATCH_TOO_LARGE = 5740;
// The batch contract's MAX_CALLS (BatchExecutor): a larger batch only reverts
// on-chain. Also caps the in-app batch (batchTransactionSlice).
export const BATCH_MAX_CALLS = 32;
// Every batch also signs an EIP-7702 permission for the batch contract.
export const BATCH_PERMISSION_NOTE =
  'Sending a batch switches on batch sending for this account. It stays on until you tap "Remove Delegation" on the coin\'s page.';
// Nested call keys too: a replacer array filters keys at every level.
const WALLET_SEND_CALLS_DIGEST_KEYS = [
  'calls',
  'chainId',
  'data',
  'from',
  'to',
  'value',
];

/** 'eip155:137' | '0x89' | '137' | 137 | 137n -> 137; anything else -> null */
export const parseEip155ChainId = chainId => {
  if (chainId == null || chainId === '') {
    return null;
  }
  let raw = chainId;
  if (typeof raw === 'string') {
    if (raw.includes(':')) {
      const [namespace, reference] = raw.split(':');
      if (namespace !== 'eip155' || !reference) {
        return null;
      }
      raw = reference;
    }
  }
  try {
    const value = BigInt(raw);
    if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      return null;
    }
    return Number(value);
  } catch (e) {
    return null;
  }
};

const toQuantity = (raw, field, {required = false} = {}) => {
  if (raw == null || raw === '') {
    if (required) {
      fail(`Missing ${field}`, field);
    }
    return undefined;
  }
  try {
    const value =
      typeof raw === 'bigint'
        ? raw
        : typeof raw === 'number'
        ? BigInt(raw)
        : BigInt(String(raw).trim());
    if (value < 0n) {
      fail(`Negative ${field}`, field);
    }
    return ethers.toQuantity(value);
  } catch (e) {
    if (e instanceof EvmWalletConnectTxError) {
      throw e;
    }
    return fail(`Invalid ${field}`, field);
  }
};

const toAddress = (raw, field) => {
  try {
    return ethers.getAddress(String(raw)).toLowerCase();
  } catch (e) {
    return fail(`Invalid ${field} address`, field);
  }
};

const toData = raw => {
  if (raw == null || raw === '' || raw === '0x' || raw === '0x0') {
    return '0x';
  }
  if (typeof raw !== 'string' || !ethers.isHexString(raw)) {
    fail('Invalid data: not hex calldata', 'data');
  }
  return raw.toLowerCase();
};

// Nodes take the call data as `data` and as `input`. A request with both must
// say the same in them: the wallet cannot tell which one the site means.
const readCallData = params => {
  const [data, input] = [params?.data, params?.input].map(raw =>
    raw == null || raw === '' ? null : toData(raw),
  );
  if (data !== null && input !== null && data !== input) {
    fail('Invalid data: "data" and "input" are different', 'data');
  }
  return data ?? input ?? '0x';
};

const SUPPORTED_TYPES = new Set([0, 1, 2]);

/**
 * Canonical allow-listed transaction. Everything the dApp sent that is not in
 * the allow-list is dropped; everything kept is normalised so the same request
 * always yields the same digest.
 */
export const buildEvmWalletConnectTx = (params0, {chainId} = {}) => {
  const p = params0 && typeof params0 === 'object' ? params0 : {};
  const sessionChainId = parseEip155ChainId(chainId);
  if (sessionChainId == null) {
    fail('Invalid chainId: not an eip155 chain', 'chainId');
  }
  if (p.chainId != null) {
    const requested = parseEip155ChainId(p.chainId);
    if (requested !== sessionChainId) {
      fail(
        `Request chainId ${String(
          p.chainId,
        )} does not match session chain ${sessionChainId}`,
        'chainId',
      );
    }
  }
  if (
    p.authorizationList != null ||
    p.blobVersionedHashes != null ||
    p.blobs != null
  ) {
    fail('Unsupported transaction type', 'type');
  }
  let type;
  if (p.type != null && p.type !== '') {
    try {
      type = Number(BigInt(String(p.type)));
    } catch (e) {
      fail('Invalid transaction type', 'type');
    }
    if (!SUPPORTED_TYPES.has(type)) {
      fail('Unsupported transaction type', 'type');
    }
  }

  if (p.from == null || p.from === '') {
    fail('Missing from address', 'from');
  }
  const tx = {
    from: toAddress(p.from, 'from'),
    to: p.to == null || p.to === '' ? null : toAddress(p.to, 'to'),
    data: readCallData(p),
    value: toQuantity(p.value, 'value') ?? '0x0',
  };
  const nonce = toQuantity(p.nonce, 'nonce');
  const gasLimit = toQuantity(p.gas ?? p.gasLimit, 'gas');
  const maxFeePerGas = toQuantity(p.maxFeePerGas, 'maxFeePerGas');
  const maxPriorityFeePerGas = toQuantity(
    p.maxPriorityFeePerGas,
    'maxPriorityFeePerGas',
  );
  // ethers refuses a type-2 tx that also carries gasPrice; 1559 fields win.
  const gasPrice =
    maxFeePerGas === undefined ? toQuantity(p.gasPrice, 'gasPrice') : undefined;

  if (nonce !== undefined) {
    tx.nonce = nonce;
  }
  if (gasLimit !== undefined) {
    tx.gasLimit = gasLimit;
  }
  if (gasPrice !== undefined) {
    tx.gasPrice = gasPrice;
  }
  if (maxFeePerGas !== undefined) {
    tx.maxFeePerGas = maxFeePerGas;
  }
  if (maxPriorityFeePerGas !== undefined) {
    tx.maxPriorityFeePerGas = maxPriorityFeePerGas;
  }
  if (type !== undefined) {
    tx.type = type;
  }
  tx.chainId = sessionChainId;
  return tx;
};

/** keccak256 of the canonical JSON (sorted keys). Never throws on partial txs. */
export const getEvmWalletConnectTxDigest = tx =>
  ethers.keccak256(
    ethers.toUtf8Bytes(JSON.stringify(tx, Object.keys(tx || {}).sort())),
  );

/** Shape ethers' populateTransaction / signTransaction accept. */
export const toEthersTransactionRequest = tx => ({
  from: tx.from,
  to: tx.to ?? undefined,
  data: tx.data,
  value: tx.value,
  nonce: tx.nonce,
  gasLimit: tx.gasLimit,
  gasPrice: tx.gasPrice,
  maxFeePerGas: tx.maxFeePerGas,
  maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
  type: tx.type,
  chainId: tx.chainId,
});

/** gasLimit * (gasPrice ?? maxFeePerGas) in wei, or null when not knowable. */
export const getEvmTxMaxFeeWei = tx => {
  const limit = tx?.gasLimit;
  const price = tx?.gasPrice ?? tx?.maxFeePerGas;
  if (limit == null || price == null) {
    return null;
  }
  try {
    return BigInt(limit) * BigInt(price);
  } catch (e) {
    return null;
  }
};

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const APPROVAL_TRANSFER_METHODS = new Set([
  'transferFrom',
  'safeTransferFrom',
  'safeBatchTransferFrom',
]);

const arg = (args, ...names) => {
  for (const name of names) {
    if (args?.[name] !== undefined) {
      return args[name];
    }
  }
  return undefined;
};

const describeAllowance = value => {
  if (value === ethers.MaxUint256) {
    return 'Unlimited';
  }
  if (isUnlimitedAmount(value)) {
    return `${value} (very large)`;
  }
  return value.toString();
};

// ERC-20 and ERC-721 share approve, transfer and transferFrom, so for a
// contract the wallet does not know the number is an amount or an NFT's ID.
export const AMOUNT_OR_TOKEN_ID = 'Amount / Token ID';

/**
 * The contracts of the wallet's own tokens on one chain, lower case: the only
 * ones whose approve / transfer number is known to be an amount. `coins` are
 * the signing wallet's coins.
 */
export const getKnownTokenContracts = (coins, chainName) =>
  (Array.isArray(coins) ? coins : [])
    .filter(
      coin =>
        coin &&
        coin.type !== 'coin' &&
        coin.chain_name === chainName &&
        !!coin.contractAddress,
    )
    .map(coin => String(coin.contractAddress).toLowerCase());

const MAY_BE_NFT_REASON =
  'This contract is not a token of this wallet. If it is an NFT collection, the number is the ID of an NFT, and that NFT is moved.';
const MAX_ARG_ROWS = 12;
const MAX_ARG_LENGTH = 200;
const describeArg = value => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > MAX_ARG_LENGTH
    ? `${text.slice(0, MAX_ARG_LENGTH)}…`
    : text;
};

// The one address of Permit2, the contract that spends tokens for others.
const PERMIT2_ADDRESS = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const MORE_ALLOWANCE_METHODS = ['increaseAllowance', 'increaseApproval'];
// A call that lets someone spend tokens and is not a plain approve:
// {token, spender, amount, isMore (added to what is allowed already),
// expires}, or null. A contract at another address than Permit2 can do
// anything with a call of the same form.
const readAllowanceGrant = (tx, decoded) => {
  const args = decoded.args || {};
  if (MORE_ALLOWANCE_METHODS.includes(decoded.method)) {
    return {
      token: tx.to,
      spender: String(arg(args, 'spender', '_spender')),
      amount: String(arg(args, 'addedValue', '_addedValue')),
      isMore: true,
    };
  }
  if (
    decoded.standard === PERMIT2_STANDARD &&
    String(tx.to).toLowerCase() === PERMIT2_ADDRESS
  ) {
    return {
      token: args.token,
      spender: args.spender,
      amount: args.amount,
      isMore: false,
      expires: describeTime(args.expiration, PERMIT2_ENDS_AT_ONCE),
    };
  }
  return null;
};

/**
 * `knownTokens`: getKnownTokenContracts of the signing wallet; a contract not
 * in it may be an NFT collection.
 * `grant` (readAllowanceGrant) comes with the kinds 'approve' and 'revoke'
 * when the call is not a plain approve.
 * @returns {{level:'none'|'warn'|'danger', kind:string, reasons:string[], rows:{label:string,value:string}[], grant?:object}}
 */
export const classifyEvmTxRisk = ({tx, decoded, knownTokens}) => {
  const result = {level: 'none', kind: 'contractCall', reasons: [], rows: []};
  const raise = (level, reason) => {
    if (LEVEL_RANK[level] > LEVEL_RANK[result.level]) {
      result.level = level;
    }
    if (reason) {
      result.reasons.push(reason);
    }
  };
  const args = decoded?.args || {};
  const isKnownToken =
    tx?.to != null && (knownTokens || []).includes(String(tx.to).toLowerCase());
  const grant =
    tx?.to != null && decoded?.kind === 'decoded'
      ? readAllowanceGrant(tx, decoded)
      : null;

  if (tx?.to == null) {
    result.kind = 'contractCreation';
    raise('danger', 'This transaction deploys a new contract.');
  } else if (!decoded || decoded.kind === 'empty') {
    result.kind = 'nativeTransfer';
  } else if (decoded.kind === 'unknown') {
    result.kind = 'unknown';
    raise('danger', UNDECODABLE_CALLDATA_WARNING);
    if (decoded.selector) {
      result.rows.push({label: 'Selector', value: decoded.selector});
    }
  } else if (grant) {
    const {spender, token, isMore, expires} = grant;
    const amount = BigInt(grant.amount);
    result.grant = grant;
    // Adding nothing takes nothing away.
    result.kind = amount === 0n && !isMore ? 'revoke' : 'approve';
    result.rows.push(
      {label: 'Spender', value: spender},
      {label: 'Token', value: token},
      {
        label: isMore ? 'Added amount' : 'Amount',
        value: describeAllowance(amount),
      },
      ...(expires ? [{label: 'Valid until', value: expires}] : []),
    );
    if (isUnlimitedAmount(amount)) {
      raise(
        'danger',
        `Gives ${spender} unlimited access to this token. It can move your entire balance at any time.`,
      );
    } else if (amount > 0n) {
      raise(
        'warn',
        isMore
          ? `Lets ${spender} spend this amount of the token on your behalf, on top of what it may spend already.`
          : `Lets ${spender} spend this amount of the token on your behalf.`,
      );
    }
    if (
      result.kind === 'approve' &&
      !isUnlimitedAmount(amount) &&
      !(knownTokens || []).includes(String(token).toLowerCase())
    ) {
      raise('warn', UNKNOWN_TOKEN_NOTE);
    }
  } else if (
    decoded.method === 'approve' &&
    decoded.standard !== PERMIT2_STANDARD
  ) {
    // ERC-20 and ERC-721 share this selector; the decoder labels it ERC-20.
    const spender = arg(args, '_spender', 'to');
    const amount = BigInt(arg(args, '_value', 'tokenId') ?? 0);
    result.rows.push({label: 'Spender', value: String(spender)});
    if (amount === 0n && isKnownToken) {
      result.kind = 'revoke';
    } else {
      result.kind = 'approve';
      result.rows.push({
        label: isKnownToken ? 'Amount' : AMOUNT_OR_TOKEN_ID,
        value: describeAllowance(amount),
      });
      if (isUnlimitedAmount(amount)) {
        raise(
          'danger',
          `Gives ${spender} unlimited access to this token. It can move your entire balance at any time.`,
        );
      } else if (amount === 0n) {
        raise(
          'warn',
          `This contract is not a token of this wallet. If it is a normal token, this removes ${spender}'s approval. If it is an NFT collection, this lets ${spender} take your NFT number 0.`,
        );
      } else {
        raise(
          'warn',
          isKnownToken
            ? `Lets ${spender} spend this amount of the token on your behalf.`
            : `Lets ${spender} spend this amount of the token, or transfer this NFT, on your behalf.`,
        );
      }
    }
  } else if (decoded.method === 'setApprovalForAll') {
    const operator = arg(args, 'operator');
    const approved = arg(args, '_approved', 'approved');
    result.rows.push({label: 'Operator', value: String(operator)});
    if (approved === true || approved === 'true') {
      result.kind = 'approveForAll';
      raise(
        'danger',
        `Gives ${operator} control over every token you own in this collection.`,
      );
    } else {
      result.kind = 'revoke';
    }
  } else if (APPROVAL_TRANSFER_METHODS.has(decoded.method)) {
    result.kind = 'tokenTransfer';
    const from = arg(args, '_from', 'from');
    const to = arg(args, '_to', 'to');
    result.rows.push({label: 'From', value: String(from)});
    result.rows.push({label: 'To', value: String(to)});
    const id = arg(args, 'tokenId', 'id', 'ids');
    const amount = arg(args, '_value', 'amount', 'amounts');
    if (id !== undefined) {
      result.rows.push({label: 'Token ID', value: String(id)});
    }
    if (amount !== undefined) {
      result.rows.push({
        label: id !== undefined || isKnownToken ? 'Amount' : AMOUNT_OR_TOKEN_ID,
        value: String(amount),
      });
    }
    raise('warn', 'Moves tokens out of an account using an existing approval.');
    if (id === undefined && !isKnownToken) {
      raise('warn', MAY_BE_NFT_REASON);
    }
  } else if (decoded.method === 'transfer') {
    result.kind = 'erc20Transfer';
    result.rows.push({label: 'To', value: String(arg(args, '_to', 'to'))});
    result.rows.push({
      label: isKnownToken ? 'Amount' : AMOUNT_OR_TOKEN_ID,
      value: String(arg(args, '_value')),
    });
    if (!isKnownToken) {
      raise('warn', MAY_BE_NFT_REASON);
    }
  } else {
    // A function the wallet can name but does not know the effect of: the
    // contract decides what it does, whatever it is called.
    result.rows.push({label: 'Function', value: String(decoded.method)});
    Object.entries(args)
      .slice(0, MAX_ARG_ROWS)
      .forEach(([name, value]) =>
        result.rows.push({label: name, value: describeArg(value)}),
      );
    raise(
      'danger',
      `This calls "${decoded.method}" on the contract. The wallet cannot tell what the contract does with it. Only continue if you trust this site.`,
    );
  }

  let value = 0n;
  try {
    value = BigInt(tx?.value ?? 0);
  } catch (e) {
    value = 0n;
  }
  if (value > 0n && tx?.data && tx.data !== '0x') {
    raise('warn', 'Also sends native value to the contract.');
  }
  return result;
};

const toReviewError = e =>
  e instanceof EvmWalletConnectTxError
    ? e
    : new EvmWalletConnectTxError(e?.message || 'Invalid transaction');

const reviewCall = (tx, knownTokens) => {
  const decoded = decodeEvmCalldata(tx.data);
  return {decoded, risk: classifyEvmTxRisk({tx, decoded, knownTokens})};
};

/**
 * The calls of a transaction to the wallet's own account that runs the batch
 * contract's `execute` (the account can be delegated to it, EIP-7702), each
 * reviewed like a single transaction; null for any other transaction.
 */
const reviewOwnBatch = (tx, knownTokens) => {
  if (tx.to === null || tx.to !== tx.from) {
    return null;
  }
  const calls = decodeBatchExecuteCalls(tx.data).map(call => {
    const inner = {
      from: tx.from,
      to: toAddress(call.to, 'to'),
      value: toQuantity(call.value, 'value') ?? '0x0',
      data: toData(call.data),
    };
    return {tx: inner, ...reviewCall(inner, knownTokens)};
  });
  if (!calls.length) {
    return null;
  }
  return {
    calls,
    risk: {
      level: 'danger',
      kind: 'ownBatch',
      reasons: [
        calls.length === 1
          ? 'This runs 1 action from your account in one transaction. Check it before you approve.'
          : `This runs ${calls.length} actions from your account in one transaction. Check each one before you approve.`,
        ...new Set(calls.flatMap(call => call.risk.reasons)),
      ],
      rows: [],
    },
  };
};

export const FEE_SET_WHEN_SIGNING = 'Set by the wallet when signing';
// Most transactions need far less gas than this; a contract can use up the
// whole limit, and the sender pays for it.
export const HIGH_GAS_LIMIT = 2000000n;

const toBigIntOrNull = value => {
  try {
    return value == null ? null : BigInt(value);
  } catch (e) {
    return null;
  }
};

const GWEI = 1000000000n;
const formatGwei = wei => {
  const fraction = (wei % GWEI).toString().padStart(9, '0').replace(/0+$/, '');
  return `${wei / GWEI}${fraction ? `.${fraction}` : ''} gwei`;
};

/**
 * The rows for gas limit, nonce and gas price of a single transaction.
 * `saved` holds the fields the user set under Advanced, already in `tx`.
 */
export const evmFeeRows = (tx, saved) => {
  const setBy = field =>
    saved?.[field] != null ? '(set by you)' : '(set by the site)';
  const gasLimit = toBigIntOrNull(tx.gasLimit);
  const rows = [
    {
      label: 'Gas limit',
      value: gasLimit === null ? FEE_SET_WHEN_SIGNING : gasLimit.toString(),
    },
  ];
  // A number the site chose can replace a payment that still waits, or keep
  // this one back until the account gets there.
  const nonce = toBigIntOrNull(tx.nonce);
  if (nonce !== null) {
    rows.push({label: `Nonce ${setBy('nonce')}`, value: nonce.toString()});
  }
  const sitePrice = toBigIntOrNull(tx.gasPrice ?? tx.maxFeePerGas);
  if (tx.gasPrice == null && tx.maxFeePerGas == null) {
    rows.push({label: 'Network fee', value: FEE_SET_WHEN_SIGNING});
  } else if (sitePrice !== null) {
    rows.push({
      label:
        tx.gasPrice == null
          ? `Max gas price ${setBy('maxFeePerGas')}`
          : `Gas price ${setBy('gasPrice')}`,
      value: formatGwei(sitePrice),
    });
    const tip = toBigIntOrNull(tx.maxPriorityFeePerGas);
    if (tx.gasPrice == null && tip !== null) {
      rows.push({
        label: `Priority fee ${setBy('maxPriorityFeePerGas')}`,
        value: formatGwei(tip),
      });
    }
  }
  return rows;
};

// Single transactions only (batch calls carry no gas fields): the gas limit,
// the gas price when the site sets one, that the signer fills the fee in when
// the site sets no gas price (most sites leave it to the wallet, so that
// alone is no warning), and a warning for an unusually high gas limit.
const withFeeReview = (risk, tx) => {
  const gasLimit = toBigIntOrNull(tx.gasLimit);
  const reviewed = {...risk, rows: [...risk.rows, ...evmFeeRows(tx)]};
  if (gasLimit === null || gasLimit <= HIGH_GAS_LIMIT) {
    return reviewed;
  }
  return {
    ...reviewed,
    level: LEVEL_RANK[risk.level] > LEVEL_RANK.warn ? risk.level : 'warn',
    reasons: [
      ...risk.reasons,
      `This transaction allows up to ${gasLimit} gas, far more than most transactions need. A contract can use all of it, and you pay for the gas used.`,
    ],
  };
};

// How far above the network's current price a site-set price may be before
// it is flagged (sites often add a buffer; several times the price is not one).
const SITE_PRICE_WARN_FACTOR = 3n;
const SITE_PRICE_DANGER_FACTOR = 10n;

/** True when the site set the gas price, so the fee is not the wallet's. */
export const isEvmFeeSetBySite = tx =>
  tx != null && (tx.gasPrice != null || tx.maxFeePerGas != null);

/**
 * The fee of a transaction whose gas price the site set, checked against what
 * the node reports (pure, never throws). `estimate` is
 * {gasLimit, gasPrice, maxFeePerGas, maxPriorityFeePerGas} from
 * EVMChain.estimateWalletConnectTx, with null for what could not be read, or
 * null when the node could not be asked at all.
 * Returns {maxFeeWei, estimated, level, reasons}:
 *   maxFeeWei – gas limit (the site's, else the node's estimate) x the site's
 *               price, or null when no gas limit is known;
 *   estimated – the gas limit came from the node, not from the site;
 *   level     – warn / danger when the price the transaction is likely to pay
 *               is several times the network's current price, or when no fee
 *               can be worked out at all.
 * For EIP-1559 fields the likely price is min(max fee, base fee + tip): a high
 * max fee alone costs nothing extra, a high tip does.
 */
export const reviewEvmFeeEstimate = (tx, estimate) => {
  const result = {
    maxFeeWei: null,
    estimated: false,
    level: 'none',
    reasons: [],
  };
  try {
    if (!isEvmFeeSetBySite(tx)) {
      return result;
    }
    const sitePrice = toBigIntOrNull(tx.gasPrice ?? tx.maxFeePerGas);
    if (sitePrice === null) {
      return result;
    }
    const siteLimit = toBigIntOrNull(tx.gasLimit);
    const gasLimit = siteLimit ?? toBigIntOrNull(estimate?.gasLimit);
    if (gasLimit !== null) {
      result.maxFeeWei = gasLimit * sitePrice;
      result.estimated = siteLimit === null;
    }
    const networkMaxFee = toBigIntOrNull(estimate?.maxFeePerGas);
    const networkTip = toBigIntOrNull(estimate?.maxPriorityFeePerGas);
    const networkPrice = toBigIntOrNull(estimate?.gasPrice) ?? networkMaxFee;
    // ethers reports maxFeePerGas as 2 x base fee + tip.
    const baseFee =
      networkMaxFee !== null &&
      networkTip !== null &&
      networkMaxFee > networkTip
        ? (networkMaxFee - networkTip) / 2n
        : null;
    let likelyPrice = sitePrice;
    if (tx.gasPrice == null) {
      const tip = toBigIntOrNull(tx.maxPriorityFeePerGas);
      if (tip === null) {
        // The wallet fills the tip in from the network: nothing to compare.
        likelyPrice = null;
      } else if (baseFee !== null && baseFee + tip < sitePrice) {
        likelyPrice = baseFee + tip;
      }
    }
    if (networkPrice === null || networkPrice <= 0n) {
      if (gasLimit === null) {
        result.level = 'warn';
        result.reasons.push(
          'This site set the gas price, and the wallet could not work out the network fee. Check the gas price before you approve.',
        );
      }
      return result;
    }
    if (likelyPrice !== null) {
      const times = likelyPrice / networkPrice;
      if (likelyPrice > networkPrice * SITE_PRICE_DANGER_FACTOR) {
        result.level = 'danger';
        result.reasons.push(
          `This site set a gas price about ${times} times the network's current price (${formatGwei(
            likelyPrice,
          )} against ${formatGwei(
            networkPrice,
          )}). You pay that price for all the gas the transaction uses.`,
        );
      } else if (likelyPrice > networkPrice * SITE_PRICE_WARN_FACTOR) {
        result.level = 'warn';
        result.reasons.push(
          `This site set a gas price about ${times} times the network's current price (${formatGwei(
            likelyPrice,
          )} against ${formatGwei(networkPrice)}).`,
        );
      }
    }
    return result;
  } catch (e) {
    return result;
  }
};

/**
 * `review` (from reviewEvmWalletConnectTx) with the fee check folded into its
 * risk, so the screen shows one banner and one acknowledgement. The canonical
 * tx and its digest are untouched.
 */
export const withEvmFeeEstimate = (review, estimate) => {
  if (!review?.tx || !review.risk) {
    return review;
  }
  const fee = reviewEvmFeeEstimate(review.tx, estimate);
  if (fee.level === 'none') {
    return {...review, fee};
  }
  return {
    ...review,
    fee,
    risk: {
      ...review.risk,
      level:
        LEVEL_RANK[fee.level] > LEVEL_RANK[review.risk.level]
          ? fee.level
          : review.risk.level,
      reasons: [...review.risk.reasons, ...fee.reasons],
    },
  };
};

/**
 * Everything the approval modal needs. Never throws: a malformed request comes
 * back as {tx:null, error, risk:{level:'danger', kind:'malformed'}} so the UI
 * can show why and keep Approve disabled. `calls` (kind 'ownBatch' only) are
 * the calls a batch on the wallet's own account runs.
 */
export const reviewEvmWalletConnectTx = (
  params0,
  {chainId, knownTokens} = {},
) => {
  try {
    const tx = buildEvmWalletConnectTx(params0, {chainId});
    const ownBatch = reviewOwnBatch(tx, knownTokens);
    const {decoded, risk} = reviewCall(tx, knownTokens);
    return {
      tx,
      digest: getEvmWalletConnectTxDigest(tx),
      decoded,
      ...(ownBatch ? {calls: ownBatch.calls} : {}),
      risk: withFeeReview(ownBatch?.risk ?? risk, tx),
      error: null,
    };
  } catch (e) {
    const error = toReviewError(e);
    return {
      tx: null,
      digest: null,
      decoded: null,
      error,
      risk: {
        level: 'danger',
        kind: 'malformed',
        reasons: [error.message],
        rows: [],
      },
    };
  }
};

const hasRequiredCapability = capabilities =>
  !!capabilities &&
  typeof capabilities === 'object' &&
  Object.values(capabilities).some(c => c?.optional !== true);

/** Canonical EIP-5792 batch; throws with the JSON-RPC error `code` to answer. */
export const buildWalletSendCallsBatch = (params0, {chainId, account} = {}) => {
  const p = params0 && typeof params0 === 'object' ? params0 : {};
  const sessionChainId = parseEip155ChainId(chainId);
  if (
    sessionChainId == null ||
    parseEip155ChainId(p.chainId) !== sessionChainId
  ) {
    fail(
      `Request chainId ${String(p.chainId)} does not match session chain`,
      'chainId',
      UNSUPPORTED_CHAIN,
    );
  }
  const calls = Array.isArray(p.calls) ? p.calls : [];
  if (
    hasRequiredCapability(p.capabilities) ||
    calls.some(call => hasRequiredCapability(call?.capabilities))
  ) {
    fail('Unsupported capability', 'capabilities', UNSUPPORTED_CAPABILITY);
  }
  if (!calls.length) {
    fail('No calls supplied', 'calls');
  }
  if (calls.length > BATCH_MAX_CALLS) {
    fail(`More than ${BATCH_MAX_CALLS} calls`, 'calls', BATCH_TOO_LARGE);
  }
  const from = toAddress(
    p.from == null || p.from === '' ? account : p.from,
    'from',
  );
  const batch = {
    from,
    chainId: sessionChainId,
    calls: calls.map(call => ({
      to: toAddress(call?.to, 'to'),
      value: toQuantity(call?.value, 'value') ?? '0x0',
      data: readCallData(call),
    })),
  };
  // The batch contract reverts a call to the account itself or to address 0.
  if (
    batch.calls.some(call => call.to === from || call.to === ethers.ZeroAddress)
  ) {
    fail('Invalid call target', 'to');
  }
  return batch;
};

/** keccak256 of the canonical batch JSON. */
export const getWalletSendCallsDigest = batch =>
  ethers.keccak256(
    ethers.toUtf8Bytes(JSON.stringify(batch, WALLET_SEND_CALLS_DIGEST_KEYS)),
  );

/** reviewEvmWalletConnectTx per call; `level` is the highest call level. */
export const reviewWalletSendCalls = (
  params0,
  {chainId, account, knownTokens} = {},
) => {
  try {
    const batch = buildWalletSendCallsBatch(params0, {chainId, account});
    const calls = batch.calls.map(call => {
      const tx = {...call, from: batch.from};
      return {tx, ...reviewCall(tx, knownTokens)};
    });
    const level = calls.reduce(
      (max, call) =>
        LEVEL_RANK[call.risk.level] > LEVEL_RANK[max] ? call.risk.level : max,
      'none',
    );
    return {
      batch,
      digest: getWalletSendCallsDigest(batch),
      calls,
      level,
      error: null,
    };
  } catch (e) {
    return {
      batch: null,
      digest: null,
      calls: [],
      level: 'danger',
      error: toReviewError(e),
    };
  }
};
