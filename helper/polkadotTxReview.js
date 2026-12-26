/*
 * Review of a Polkadot WalletConnect polkadot_signTransaction request (pure,
 * never throws). The call inside the payload is SCALE-encoded and can only be
 * read with the chain's metadata, so the screen first shows it as unreadable
 * (danger) and then, when PolkadotChain.describeWalletConnectCall could decode
 * it over the wallet's own connection, shows the call. Plain balance
 * transfers are summarised; every other call stays danger. A tip is graded in
 * the chain's own unit: above 0.1 (or above the amount sent) warns, above 1
 * is danger.
 *   decoded: undefined / null – not decoded;
 *            {otherNetwork: true} – the payload is for another network;
 *            {unreadable: true} – its call is not exactly one call of this
 *            network (the signer refuses it);
 *            {section, method, args: string[], argNames: string[],
 *             decimals, symbol}
 */

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const TEXT_LIMIT = 300;
const TRANSFER_METHODS = [
  'transfer',
  'transferKeepAlive',
  'transferAllowDeath',
];

const clip = text =>
  text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text;

/** The payload the signer signs. */
export const getPolkadotTxPayload = signTypeData =>
  signTypeData?.transactionPayload ?? signTypeData;

/**
 * The tip of a payload in the smallest unit, read the same way by the screen
 * and the signer: 0n when there is none, null when it is not a plain whole
 * number (the chain's codec would still find a number in an object or a list,
 * so such a tip is never signed).
 */
export const readPolkadotTip = payload => {
  const tip = payload?.tip;
  if (tip === undefined || tip === null || tip === '') {
    return 0n;
  }
  if (typeof tip === 'number') {
    return Number.isSafeInteger(tip) && tip >= 0 ? BigInt(tip) : null;
  }
  if (typeof tip !== 'string') {
    return null;
  }
  if (tip === '0x') {
    return 0n;
  }
  return /^(\d+|0x[0-9a-f]+)$/i.test(tip) && !tip.startsWith('0X')
    ? BigInt(tip)
    : null;
};

const toBigIntOrNull = value => {
  try {
    return value === undefined || value === null || value === ''
      ? null
      : BigInt(String(value));
  } catch (e) {
    return null;
  }
};

// One whole coin in the smallest unit, or null without readable decimals.
const unitOf = decimals =>
  Number.isInteger(decimals) && decimals >= 0 ? 10n ** BigInt(decimals) : null;

const formatUnits = (amount, decimals, symbol) => {
  const places = Number.isInteger(decimals) && decimals >= 0 ? decimals : null;
  if (places === null || !symbol) {
    return `${amount} (smallest unit)`;
  }
  const base = 10n ** BigInt(places);
  const fraction = (amount % base)
    .toString()
    .padStart(places, '0')
    .replace(/0+$/, '');
  return `${amount / base}${fraction ? `.${fraction}` : ''} ${symbol}`;
};

export const reviewPolkadotTransaction = (signTypeData, decoded) => {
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
    const payload = getPolkadotTxPayload(signTypeData);
    if (!payload || typeof payload.method !== 'string') {
      raise('danger', 'This Polkadot transaction could not be read.');
      return result;
    }
    const tip = readPolkadotTip(payload);
    if (tip === null) {
      raise(
        'danger',
        'The wallet could not read the tip of this transaction, so it cannot be signed.',
      );
      result.blocked = true;
      return result;
    }
    const shownTip = formatUnits(tip, decoded?.decimals, decoded?.symbol);
    if (tip > 0n) {
      result.rows.push({label: 'Tip', value: shownTip});
      // Paid on top of the network fee and never refunded.
      const unit = unitOf(decoded?.decimals);
      if (unit !== null && tip > unit) {
        raise(
          'danger',
          `This transaction adds a tip of ${shownTip}. That is far more than a normal tip, and it is not refunded.`,
        );
      } else if (unit !== null && tip * 10n > unit) {
        raise(
          'warn',
          `This transaction adds a tip of ${shownTip}. That is higher than usual.`,
        );
      }
    }
    if (decoded?.nonce !== undefined) {
      result.rows.push(
        {label: 'Nonce', value: String(decoded.nonce), isDetail: true},
        {
          label: 'Valid until',
          value: decoded.validBlocks
            ? `${decoded.validBlocks} blocks after it was made`
            : 'No end: the site can send it at any time',
          isDetail: true,
        },
      );
    }
    if (decoded?.otherNetwork) {
      result.rows.push({label: 'Call data', value: clip(payload.method)});
      raise(
        'danger',
        'This transaction is for another network than the one the wallet is connected to, so the wallet cannot show what it does. Only continue if you trust this site.',
      );
      return result;
    }
    if (decoded?.unreadable) {
      result.rows.push({label: 'Call data', value: clip(payload.method)});
      raise(
        'danger',
        'The wallet could not read this Polkadot transaction exactly, so it cannot be signed.',
      );
      result.blocked = true;
      return result;
    }
    if (!decoded || !decoded.section || !decoded.method) {
      result.rows.push({label: 'Call data', value: clip(payload.method)});
      raise(
        'danger',
        'The wallet could not read what this Polkadot transaction does. Only continue if you trust this site.',
      );
      return result;
    }
    const args = Array.isArray(decoded.args) ? decoded.args.map(String) : [];
    const call = `${decoded.section}.${decoded.method}`;
    result.rows.push({label: 'Call', value: call});
    const amount = toBigIntOrNull(args[1]);
    if (
      decoded.section === 'balances' &&
      TRANSFER_METHODS.includes(decoded.method) &&
      args.length === 2 &&
      amount !== null
    ) {
      result.rows.push({
        label: 'Sends',
        value: `${formatUnits(amount, decoded.decimals, decoded.symbol)} to ${
          args[0]
        }`,
      });
      if (tip > amount) {
        raise(
          'warn',
          `The tip of this transaction (${shownTip}) is more than the amount it sends.`,
        );
      }
      return result;
    }
    if (decoded.section === 'balances' && decoded.method === 'transferAll') {
      result.rows.push({
        label: 'Sends',
        value: `your whole balance to ${args[0]}`,
      });
      raise('danger', `This sends everything in your account to ${args[0]}.`);
      return result;
    }
    const names = Array.isArray(decoded.argNames) ? decoded.argNames : [];
    args.forEach((value, index) =>
      result.rows.push({
        label: names[index] ? String(names[index]) : `Argument ${index + 1}`,
        value: clip(value),
      }),
    );
    raise(
      'danger',
      'This transaction calls a function the wallet cannot check. Only continue if you trust this site.',
    );
  } catch (e) {
    raise('danger', 'This Polkadot transaction could not be read.');
  }
  return result;
};
