/*
 * Review of TON WalletConnect requests (pure, never throws).
 *
 * ton_sendMessage: every message the wallet would send is shown with its
 * amount and destination, read exactly as TonChain.sendRawTransaction reads
 * them. Known payloads (comment, jetton transfer, jetton burn, NFT transfer)
 * are decoded; a payload the wallet cannot read, or a message that deploys a
 * contract, is danger.
 *
 * ton_signData: the signature is bound to a site's domain, so the domain it
 * will carry is shown, and data that is not text is danger.
 */
import {Address, Cell} from '@ton/core';
import {IS_SANDBOX} from 'dok-wallet-blockchain-networks/config/config';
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

// {rows, level, reason} for one message body.
const describePayload = (payload, label) => {
  let slice;
  try {
    slice = Cell.fromBase64(payload).beginParse();
  } catch (e) {
    return {
      rows: [{label: label('Payload'), value: 'Could not be read'}],
      level: 'danger',
      reason:
        'A message in this request carries data the wallet could not read.',
    };
  }
  try {
    if (slice.remainingBits < 32) {
      return {rows: [], level: 'none'};
    }
    const op = slice.loadUint(32);
    if (op === OP_COMMENT) {
      return {
        rows: [{label: label('Comment'), value: clip(slice.loadStringTail())}],
        level: 'none',
      };
    }
    if (op === OP_JETTON_TRANSFER) {
      slice.loadUintBig(64); // query id
      const amount = slice.loadCoins();
      const destination = slice.loadAddress();
      return {
        rows: [
          {
            label: label('Sends tokens'),
            value: `${amount} (smallest unit) to ${destination.toString()}`,
          },
        ],
        level: 'none',
      };
    }
    if (op === OP_JETTON_BURN) {
      slice.loadUintBig(64);
      const amount = slice.loadCoins();
      return {
        rows: [
          {label: label('Burns tokens'), value: `${amount} (smallest unit)`},
        ],
        level: 'warn',
        reason: 'Destroys tokens from one of your token wallets.',
      };
    }
    if (op === OP_NFT_TRANSFER) {
      slice.loadUintBig(64);
      const newOwner = slice.loadAddress();
      return {
        rows: [{label: label('Sends NFT to'), value: newOwner.toString()}],
        level: 'none',
      };
    }
    return {
      rows: [
        {
          label: label('Operation'),
          value: `0x${op.toString(16).padStart(8, '0')}`,
        },
      ],
      level: 'danger',
      reason:
        'This request calls a contract with data the wallet cannot check. Only continue if you trust this site.',
    };
  } catch (e) {
    return {
      rows: [{label: label('Payload'), value: 'Could not be read'}],
      level: 'danger',
      reason:
        'A message in this request carries data the wallet could not read.',
    };
  }
};

export const reviewTonTransaction = signTypeData => {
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
        const payload = describePayload(message.payload, label);
        result.rows.push(...payload.rows);
        if (payload.level !== 'none') {
          raise(payload.level, payload.reason);
        }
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
      result.rows.push({label: 'Text', value: clip(data.text)});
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
