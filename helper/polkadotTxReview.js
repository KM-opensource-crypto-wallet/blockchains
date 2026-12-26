/*
 * Review of a Polkadot WalletConnect polkadot_signTransaction request (pure,
 * never throws). The call inside the payload is SCALE-encoded and can only be
 * read with the chain's metadata, so the screen first shows it as unreadable
 * (danger) and then, when PolkadotChain.describeWalletConnectCall could decode
 * it over the wallet's own connection, shows the call. Plain balance
 * transfers are summarised, also each one inside a batch; every other call
 * stays danger and is shown with the calls inside it. A call that gives
 * another account rights over this one is refused, wherever it is
 * (getPolkadotRefusalReason, the signer asks it too). A tip is graded in the
 * chain's own unit: above 0.1 (or above the amount sent) warns, above 1 is
 * danger.
 *   decoded: undefined / null – not decoded;
 *            {otherNetwork: true} – the payload is for another network;
 *            {unreadable: true} – its call is not exactly one call of this
 *            network (the signer refuses it);
 *            {section, method, args: string[], argNames: string[],
 *             calls: the calls inside it, decimals, symbol, feeAsset}
 */

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const TEXT_LIMIT = 300;
const TRANSFER_METHODS = [
  'transfer',
  'transferKeepAlive',
  'transferAllowDeath',
];

// A batch only runs the calls inside it.
const BATCH_CALLS = ['utility.batch', 'utility.batchAll', 'utility.forceBatch'];
const MAX_CALLS = 20;
// The other account can then act for this one, as a second key would.
const RIGHTS_CALLS = [
  'proxy.addProxy',
  'polkadotXcm.addAuthorizedAlias',
  'xcmPallet.addAuthorizedAlias',
  'recovery.createRecovery',
  'recovery.setRecovered',
];

// Calls that act for another account: what is inside is about that one.
const OTHER_ACCOUNT_CALLS = [
  'multisig.asMulti',
  'multisig.asMultiThreshold1',
  'proxy.proxy',
  'proxy.proxyAnnounced',
];

const nameOf = call => `${call?.section}.${call?.method}`;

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

/** Whether the site names a token for the fee ("0x" and "0x00" mean none). */
export const namesFeeAsset = payload =>
  ![undefined, null, '', '0x', '0x00'].includes(payload?.assetId);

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

// The calls in a decoded argument: one, a list of them, or an optional one.
const findCalls = value => {
  if (value?.section && value.method && Array.isArray(value.args)) {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(findCalls);
  }
  return value?.isSome ? findCalls(value.unwrap()) : [];
};

// polkadotXcm.execute runs a program (XCM) on this network for the signer. It
// can hold calls as bytes (Transact), also in the programs it runs afterwards;
// what it sends to other networks is not looked at. Gives the calls as hex.
const XCM_EXECUTE = ['polkadotXcm.execute', 'xcmPallet.execute'];
const PROGRAMS_RUN_HERE = [
  'setErrorHandler',
  'setAppendix',
  'executeWithOrigin',
];
const findTransacts = instructions =>
  (Array.isArray(instructions) ? instructions : []).flatMap(instruction =>
    Object.entries(
      instruction && typeof instruction === 'object' ? instruction : {},
    ).flatMap(([name, body]) => {
      if (name === 'transact') {
        return [body?.call?.encoded];
      }
      return PROGRAMS_RUN_HERE.includes(name)
        ? findTransacts(body?.xcm ?? body)
        : [];
    }),
  );
const readTransacts = (call, value) =>
  XCM_EXECUTE.includes(nameOf(call))
    ? Object.values(value.toJSON?.() ?? {})
        .flatMap(findTransacts)
        .flatMap(encoded => {
          try {
            return [value.registry.createType('Call', encoded)];
          } catch (e) {
            return [];
          }
        })
    : [];

/** A call decoded with the chain's metadata, as the review reads it. */
export const describePolkadotCall = call => {
  const calls = [];
  const args = call.args.map(value => {
    const inside = findCalls(value).map(describePolkadotCall);
    calls.push(
      ...inside,
      ...readTransacts(call, value).map(describePolkadotCall),
    );
    return inside.length ? `${inside.length} (see below)` : value.toString();
  });
  return {
    section: call.section,
    method: call.method,
    args,
    argNames: call.meta.args.map(meta => meta.name.toString()),
    ...(calls.length ? {calls} : {}),
  };
};

/**
 * Why a call (describePolkadotCall) must not be signed, or null: it, or a call
 * inside it, lets another account act for this one.
 */
export const getPolkadotRefusalReason = (
  call,
  account = 'your Polkadot account',
) => {
  if (RIGHTS_CALLS.includes(nameOf(call))) {
    return `This request (${nameOf(
      call,
    )}) gives another account rights over ${account}, so it cannot be signed.`;
  }
  const inner = OTHER_ACCOUNT_CALLS.includes(nameOf(call))
    ? 'the Polkadot account it acts for'
    : account;
  for (const inside of call?.calls ?? []) {
    const reason = getPolkadotRefusalReason(inside, inner);
    if (reason) {
      return reason;
    }
  }
  return null;
};

// The rows and warnings of one call and of those inside it; the warnings also
// of the calls that are no longer shown. Returns the amount it sends when it
// is a plain transfer.
const describeCall = (call, context) => {
  const {raise, decimals, symbol, label, counter} = context;
  counter.shown += 1;
  const rows = counter.shown > MAX_CALLS ? [] : context.rows;
  const args = Array.isArray(call.args) ? call.args.map(String) : [];
  rows.push({label: label('Call'), value: nameOf(call)});
  const amount = toBigIntOrNull(args[1]);
  if (
    call.section === 'balances' &&
    TRANSFER_METHODS.includes(call.method) &&
    args.length === 2 &&
    amount !== null
  ) {
    rows.push({
      label: label('Sends'),
      value: `${formatUnits(amount, decimals, symbol)} to ${args[0]}`,
    });
    return amount;
  }
  if (call.section === 'balances' && call.method === 'transferAll') {
    rows.push({
      label: label('Sends'),
      value: `your whole balance to ${args[0]}`,
    });
    raise('danger', `This sends everything in your account to ${args[0]}.`);
    return null;
  }
  const names = Array.isArray(call.argNames) ? call.argNames : [];
  args.forEach((value, index) =>
    rows.push({
      label: label(
        names[index] ? String(names[index]) : `Argument ${index + 1}`,
      ),
      value: clip(value),
    }),
  );
  (call.calls ?? []).forEach((inside, index) =>
    describeCall(inside, {
      ...context,
      label: name => label(`Call ${index + 1}: ${name}`),
    }),
  );
  if (!BATCH_CALLS.includes(nameOf(call))) {
    raise(
      'danger',
      'This transaction calls a function the wallet cannot check. Only continue if you trust this site.',
    );
  }
  return null;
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
    // Known from the signed bytes once these were read (`nonce`).
    const feeAsset =
      decoded?.feeAsset ??
      (decoded?.nonce === undefined && namesFeeAsset(payload)
        ? payload.assetId
        : null);
    if (feeAsset !== null) {
      result.rows.push({
        label: 'Fee paid in',
        value: clip(
          typeof feeAsset === 'string' ? feeAsset : JSON.stringify(feeAsset),
        ),
      });
      raise(
        'warn',
        'The network fee is paid with another token than the coin of this network, and the wallet cannot tell how much of it.',
      );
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
    const counter = {shown: 0};
    const amount = describeCall(decoded, {
      rows: result.rows,
      raise,
      decimals: decoded.decimals,
      symbol: decoded.symbol,
      label: name => name,
      counter,
    });
    if (counter.shown > MAX_CALLS) {
      raise(
        'danger',
        `This transaction holds more than ${MAX_CALLS} calls, and not all of them are shown here.`,
      );
    }
    if (amount !== null && tip > amount) {
      raise(
        'warn',
        `The tip of this transaction (${shownTip}) is more than the amount it sends.`,
      );
    }
    const refusal = getPolkadotRefusalReason(decoded);
    if (refusal) {
      result.blocked = true;
      raise('danger', refusal);
    }
  } catch (e) {
    raise('danger', 'This Polkadot transaction could not be read.');
  }
  return result;
};
