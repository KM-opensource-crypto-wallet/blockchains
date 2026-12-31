/*
 * Review of TON WalletConnect requests (pure, never throws).
 *
 * ton_sendMessage: every message the wallet would send is shown with its
 * amount and destination, read exactly as TonChain.sendRawTransaction reads
 * them. Known payloads (comment, jetton transfer, jetton burn, NFT transfer)
 * are decoded with everything they carry: who gets the TON that is left over,
 * the TON passed on and the comment for the receiver (an exchange credits by
 * it). Data the wallet cannot read, or a message that deploys a contract, is
 * danger. A token transfer names only the token account it goes through;
 * `decoded.tokens` (TonChain.readTokensOfAccounts) says which token that is.
 *
 * ton_signData: the signature is bound to a site's domain, so the domain it
 * will carry is shown, and data that is not text is danger.
 */
import {Address, Cell} from '@ton/core';
import {IS_SANDBOX} from 'dok-wallet-blockchain-networks/config/config';
import {
  isPrintable,
  isReadableText,
} from 'dok-wallet-blockchain-networks/helper/evmSignReview';
import {UNKNOWN_TOKEN_REASON} from 'dok-wallet-blockchain-networks/helper/tokenReview';
import {getTonDomainFromUrl} from 'dok-wallet-blockchain-networks/helper/tonSignData';
import {
  getWalletConnectRequestOrigin,
  getWalletConnectVerifyStatus,
} from 'dok-wallet-blockchain-networks/helper/walletConnectVerify';

// Also what TonChain says when it refuses such an address.
export const TON_TEST_ADDRESS_MESSAGE =
  'The address is a TON testnet address. Use a mainnet address.';

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const NANO = 1000000000n;
const OP_COMMENT = 0x00000000;
const OP_JETTON_TRANSFER = 0x0f8a7ea5;
const OP_JETTON_BURN = 0x595f07bc;
const OP_NFT_TRANSFER = 0x5fcc3d14;
const TEXT_LIMIT = 300;

const firstOf = data => (Array.isArray(data) ? data[0] : data);

const clip = text =>
  text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text;

const formatTon = nano => {
  const fraction = (nano % NANO).toString().padStart(9, '0').replace(/0+$/, '');
  return `${nano / NANO}${fraction ? `.${fraction}` : ''} TON`;
};

// A whole, non-negative amount in nanotons (the signer uses BigInt(amount)).
const readAmount = amount => {
  try {
    const value = BigInt(amount);
    return value >= 0n ? value : null;
  } catch (e) {
    return null;
  }
};

// The networks of TON Connect, as sites write them.
const NETWORK_NAMES = IS_SANDBOX ? ['-3', 'testnet'] : ['-239', 'mainnet'];

/**
 * Why the wallet does not send or sign for the network a request names, or
 * null. Screen and signer both ask it.
 */
export const getTonNetworkReason = ({network} = {}) => {
  const name = String(network ?? '')
    .replace(/^ton:/, '')
    .toLowerCase();
  return !name || NETWORK_NAMES.includes(name)
    ? null
    : 'This request is for another TON network than the one this wallet uses.';
};

/**
 * TON Connect sendTransaction `valid_until` is a unix timestamp in seconds
 * ("reject if older"). It becomes the wallet contract's 32-bit valid_until,
 * so a value that cannot fit that field is treated as milliseconds, which
 * some dApps send. Returns the seconds, undefined when the request has none
 * and null when it cannot be read.
 */
export const readTonExpiry = validUntil => {
  if (validUntil === undefined || validUntil === null) {
    return undefined;
  }
  const expiry = Number(validUntil);
  if (!Number.isFinite(expiry) || expiry <= 0) {
    return null;
  }
  return Math.floor(expiry > 0xffffffff ? expiry / 1000 : expiry);
};

/**
 * Why a ton_sendMessage request is not sent, whatever it pays, or null.
 * Screen and signer both ask it.
 */
export const getTonRefusalReason = request => {
  const expiry = readTonExpiry(request?.valid_until);
  if (expiry === null) {
    return 'The wallet cannot read until when this request is valid.';
  }
  if (expiry !== undefined && expiry <= Math.floor(Date.now() / 1000)) {
    return 'This request has expired. Ask the site for a new one.';
  }
  return getTonNetworkReason(request);
};

const readAddress = address => {
  try {
    return Address.parse(String(address)).toString();
  } catch (e) {
    return null;
  }
};

const isTestOnlyAddress = address =>
  !IS_SANDBOX &&
  Address.isFriendly(address) &&
  Address.parseFriendly(address).isTestOnly;

const UNREADABLE_DATA =
  'A message in this request carries data the wallet could not read.';

// The text of a comment behind its operation number, or null when it is not
// (only) readable text.
const readComment = slice => {
  const text = slice.loadStringTail();
  return isPrintable(text) && !text.includes('\ufffd') ? text : null;
};

// Who gets the TON that is left over, and data for the token's own contract.
const describeRest = (slice, {label, raise, rows, walletAddress}) => {
  const rest = slice.loadMaybeAddress();
  const isOwn =
    !!rest && !!walletAddress && rest.equals(Address.parse(walletAddress));
  rows.push({
    label: label('Rest of the TON goes to'),
    value: rest
      ? `${rest.toString()}${isOwn ? ' (this wallet)' : ''}`
      : 'Nobody (it stays in the contract)',
  });
  if (rest && walletAddress && !isOwn) {
    raise(
      'warn',
      'The TON that is left over does not come back to this wallet.',
    );
  }
  // Some sites leave the mark for that data out when there is none.
  if (slice.remainingBits && slice.loadBit()) {
    slice.loadRef();
    rows.push({
      label: label('Data for the token contract'),
      value: 'Could not be read',
    });
    raise('danger', UNREADABLE_DATA);
  }
};

// The TON and the data that a token or NFT transfer passes on to the receiver
// (TEP-74 and TEP-62 end alike).
const describePassedOn = (slice, {label, raise, rows}) => {
  const passedOn = slice.loadCoins();
  if (passedOn > 0n) {
    rows.push({
      label: label('TON for the receiver'),
      value: formatTon(passedOn),
    });
  }
  // The data is in this cell or in one of its own; some sites leave the mark
  // for that out when there is none.
  if (slice.remainingBits === 0) {
    return;
  }
  const data = slice.loadBit() ? slice.loadRef().beginParse() : slice;
  if (data.remainingBits === 0 && data.remainingRefs === 0) {
    return;
  }
  const isComment = data.remainingBits >= 32 && data.preloadUint(32) === 0;
  const comment = isComment ? readComment(data.skip(32)) : null;
  if (comment === null) {
    rows.push({
      label: label('Data for the receiver'),
      value: 'Could not be read',
    });
    raise(
      'danger',
      'The receiver gets data the wallet could not read. It can decide what happens with your payment. Only continue if you trust this site.',
    );
  } else if (comment) {
    rows.push({label: label('Comment for the receiver'), value: comment});
  }
};

// The rows and warnings of one message body.
const describePayload = (payload, context) => {
  const {label, raise, rows} = context;
  const unreadable = () => {
    rows.push({label: label('Payload'), value: 'Could not be read'});
    raise('danger', UNREADABLE_DATA);
  };
  try {
    const slice = Cell.fromBase64(payload).beginParse();
    if (slice.remainingBits < 32) {
      if (slice.remainingBits > 0 || slice.remainingRefs > 0) {
        unreadable();
      }
      return;
    }
    const op = slice.loadUint(32);
    if (op === OP_COMMENT) {
      const comment = readComment(slice);
      if (comment === null) {
        unreadable();
      } else {
        rows.push({label: label('Comment'), value: comment});
      }
    } else if (op === OP_JETTON_TRANSFER) {
      slice.loadUintBig(64); // query id
      const amount = slice.loadCoins();
      const destination = slice.loadAddress().toString();
      describeToken(context, {
        name: 'Sends tokens',
        amount,
        suffix: ` to ${destination}`,
      });
      describeRest(slice, context);
      describePassedOn(slice, context);
    } else if (op === OP_JETTON_BURN) {
      slice.loadUintBig(64);
      describeToken(context, {name: 'Burns tokens', amount: slice.loadCoins()});
      describeRest(slice, context);
      raise('warn', 'Destroys tokens from one of your token wallets.');
    } else if (op === OP_NFT_TRANSFER) {
      slice.loadUintBig(64);
      const newOwner = slice.loadAddress();
      rows.push({label: label('Sends NFT to'), value: newOwner.toString()});
      describeRest(slice, context);
      describePassedOn(slice, context);
    } else {
      rows.push({
        label: label('Operation'),
        value: `0x${op.toString(16).padStart(8, '0')}`,
      });
      raise(
        'danger',
        'This request calls a contract with data the wallet cannot check. Only continue if you trust this site.',
      );
    }
  } catch (e) {
    unreadable();
  }
};

// The wallet's own spelling of the token (`knownTokens`: lower case), or
// undefined. One address has several (TEP-2, raw).
const findKnownToken = (token, knownTokens) => {
  const address = Address.parse(token);
  const spellings = [
    address.toString(),
    address.toString({bounceable: false}),
    address.toRawString(),
  ].map(spelling => spelling.toLowerCase());
  return (knownTokens || []).find(known => spellings.includes(known));
};

// The amount of a token, and which one it is.
const describeToken = (
  {label, raise, rows, account, tokens, knownTokens},
  {name, amount, suffix = ''},
) => {
  const token = tokens?.[account];
  const known = token ? findKnownToken(token, knownTokens) : undefined;
  rows.push({
    label: label(name),
    value: `${amount} (smallest unit)${suffix}`,
    ...(known
      ? {asset: {contract: known, amount: String(amount), suffix}}
      : {}),
  });
  rows.push(
    token
      ? {label: label('Token'), value: token}
      : {label: label('From token account'), value: account},
  );
  if (!known) {
    raise('warn', UNKNOWN_TOKEN_REASON);
  }
};

/**
 * The token accounts whose tokens a ton_sendMessage request sends or burns, as
 * the review names them.
 */
export const getTonTokenAccounts = signTypeData => {
  const messages = firstOf(signTypeData)?.messages;
  const accounts = (Array.isArray(messages) ? messages : []).map(message => {
    try {
      const op = Cell.fromBase64(message.payload).beginParse().loadUint(32);
      return [OP_JETTON_TRANSFER, OP_JETTON_BURN].includes(op)
        ? readAddress(message.address)
        : null;
    } catch (e) {
      return null;
    }
  });
  return [...new Set(accounts.filter(Boolean))];
};

/**
 * `walletAddress`: the signing wallet; `tokens`: the token of each token
 * account ({[account]: token}, read over the network); `knownTokens`:
 * getKnownTokenContracts of the signing wallet.
 */
export const reviewTonTransaction = (
  signTypeData,
  {walletAddress, tokens, knownTokens} = {},
) => {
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
    const request = firstOf(signTypeData);
    const messages = request?.messages;
    if (!Array.isArray(messages) || !messages.length) {
      raise('danger', 'This TON request could not be read.');
      return result;
    }
    const refusal = getTonRefusalReason(request);
    if (refusal) {
      raise('danger', refusal);
      result.blocked = true;
    }
    let total = 0n;
    messages.forEach((message, index) => {
      const label = name =>
        messages.length > 1 ? `#${index + 1} ${name}` : name;
      const amount = readAmount(message?.amount);
      const address = readAddress(message?.address);
      if (amount === null || address === null) {
        result.rows.push({
          label: label('Sends'),
          value: 'An amount or address the wallet cannot read',
        });
        raise('danger', 'This TON request could not be read.');
        return;
      }
      total += amount;
      result.rows.push({
        label: label('Sends'),
        value: `${formatTon(amount)} to ${address}`,
      });
      if (isTestOnlyAddress(message.address)) {
        raise('danger', TON_TEST_ADDRESS_MESSAGE);
        result.blocked = true;
      }
      if (message.payload) {
        describePayload(message.payload, {
          label,
          raise,
          rows: result.rows,
          account: address,
          walletAddress,
          tokens,
          knownTokens,
        });
      }
      if (Object.keys(message.extra_currency || {}).length) {
        raise(
          'danger',
          'This request also asks to send another currency of the TON network. The wallet leaves it out.',
        );
      }
      if (message.stateInit) {
        result.rows.push({
          label: label('Deploys'),
          value: 'A new contract at that address',
        });
        raise(
          'danger',
          'This request creates a contract the wallet cannot check. Only continue if you trust this site.',
        );
      }
    });
    if (messages.length > 1) {
      result.rows.push({label: 'Total', value: formatTon(total)});
    }
  } catch (e) {
    raise('danger', 'This TON request could not be read.');
  }
  return result;
};

/**
 * The site a ton_signData signature is made for: the origin WalletConnect
 * Verify reports for this request when there is one (confirmed, or the real
 * origin of a request sent from another domain), else the URL the site states
 * about itself. TonChain.signMessage binds the same value.
 */
export const getTonSignDataOrigin = ({verifyContext, peerUrl} = {}) => {
  const origin = getWalletConnectRequestOrigin(verifyContext);
  return origin
    ? {
        origin,
        verified:
          getWalletConnectVerifyStatus(verifyContext).status === 'verified',
      }
    : {origin: peerUrl, verified: false};
};

export const reviewTonSignData = (
  signTypeData,
  {verifyContext, peerUrl} = {},
) => {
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
    const data = firstOf(signTypeData);
    const refusal = getTonNetworkReason(data);
    if (refusal) {
      raise('danger', refusal);
      result.blocked = true;
    }
    const {origin, verified} = getTonSignDataOrigin({verifyContext, peerUrl});
    // The same reading of the origin as the signer, so this is what is signed.
    const host = getTonDomainFromUrl(origin);
    result.rows.push({
      label: 'Signed for',
      value: host
        ? `${host}${verified ? '' : ' (not verified)'}`
        : 'Unknown site',
    });
    if (!verified) {
      raise(
        'warn',
        host
          ? `The wallet could not confirm this request comes from ${host}. The signature will say it was made for that site.`
          : 'The wallet could not tell which site this signature is for.',
      );
    }
    if (data?.type === 'text' && typeof data.text === 'string') {
      result.rows.push({label: 'Text', value: data.text});
      if (!isReadableText(data.text)) {
        raise(
          'danger',
          'This text is a code or holds hidden characters, so you cannot tell what you sign. Only continue if you trust this site.',
        );
      }
    } else if (data?.type === 'binary' || data?.type === 'cell') {
      result.rows.push({
        label: data.type === 'cell' ? 'Data (cell)' : 'Data (bytes)',
        value: clip(String(data.type === 'cell' ? data.schema : data.bytes)),
      });
      raise(
        'danger',
        'This request asks you to sign data that is not readable text. It could approve something you cannot see here. Only continue if you trust this site.',
      );
    } else {
      raise('danger', 'This TON request could not be read.');
    }
  } catch (e) {
    raise('danger', 'This TON request could not be read.');
  }
  return result;
};
