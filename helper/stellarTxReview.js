/*
 * Review of a Stellar WalletConnect transaction (pure, never throws).
 * Refused: setOptions that adds or re-weights a signer, or changes the master
 * weight or a threshold (that is how an account is handed to another key).
 * An account merge (sends the whole balance away and closes the account) and
 * Soroban contract calls are danger, a call with its contract, function,
 * values and every other call it is allowed to make; classic payment, DEX and trustline
 * operations are shown with their amounts, without a warning. Every operation
 * has a row of its own, also the account it acts for when that is not the
 * wallet's. The most the transaction can pay in network fees is always shown.
 * A claimable balance locks a reserve per claimant until it is claimed, so it
 * is a warning, and danger when a claimant can never claim it or the reserve
 * is large. New trust lines, offers, data entries and pool shares of the
 * wallet's account lock reserves too (until removed): shown, a warning above
 * 1 XLM and danger above 5 XLM.
 */
import {
  Address,
  MuxedAccount,
  Networks,
  scValToNative,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {Buffer} from 'buffer';
import {isPrintable} from 'dok-wallet-blockchain-networks/helper/evmSignReview';

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
// revokeSponsorship as the SDK names it, with what it is about.
const REVOKED_SPONSORSHIPS = Object.freeze({
  revokeAccountSponsorship: 'an account',
  revokeTrustlineSponsorship: 'a trust line',
  revokeOfferSponsorship: 'an offer',
  revokeDataSponsorship: 'a data entry',
  revokeClaimableBalanceSponsorship: 'a claimable balance',
  revokeLiquidityPoolSponsorship: 'pool shares',
  revokeSignerSponsorship: 'a signer',
});

// Which one, for the kinds an account can have several of.
const sponsoredEntryOf = op => {
  if (op.type === 'revokeTrustlineSponsorship') {
    return assetName(op.asset);
  }
  if (op.type === 'revokeOfferSponsorship') {
    return `#${op.offerId}`;
  }
  if (op.type === 'revokeDataSponsorship') {
    return String(op.name);
  }
  if (op.type === 'revokeSignerSponsorship') {
    return Object.values(op.signer || {}).join(', ');
  }
  return null;
};

// allowTrust: 2 leaves open offers in place and nothing else.
const ALLOW_TRUST_STATES = Object.freeze({
  1: 'may hold',
  2: 'may only keep the open offers for',
});

// setOptions account flags.
const ACCOUNT_FLAGS = [
  [1, 'your approval is needed to hold your assets'],
  [2, 'you can freeze the assets you issued'],
  [4, 'these settings can never change again'],
  [8, 'you can take back the assets you issued'],
];
const describeAccountFlags = flags =>
  // eslint-disable-next-line no-bitwise
  ACCOUNT_FLAGS.filter(([bit]) => Number(flags) & bit)
    .map(([, name]) => name)
    .join(', ') || String(flags);

// Account sequence numbers grow by one per transaction (they start at ledger
// number x 2^32). A jump into the upper half of what the network can count
// leaves an account that can never send again.
const FINAL_SEQUENCE = 2n ** 62n;

const STROOPS_PER_XLM = 10000000n;
// A normal fee is a few hundred stroops; Soroban calls can need a fraction of
// an XLM. Above 1 XLM is unusual, above 100 XLM is not a fee any honest
// request needs.
const HIGH_FEE_STROOPS = 1n * STROOPS_PER_XLM;
const VERY_HIGH_FEE_STROOPS = 100n * STROOPS_PER_XLM;
// Each claimant of a claimable balance locks one base reserve (0.5 XLM) in the
// sending account until the balance is claimed; each new entry of the account
// (trust line, offer, data entry) one, pool shares two, until it is removed.
const BASE_RESERVE_STROOPS = STROOPS_PER_XLM / 2n;
const ENTRY_RESERVE_WARN_STROOPS = 1n * STROOPS_PER_XLM;
const HIGH_RESERVE_STROOPS = 5n * STROOPS_PER_XLM;

const MAX_CONTRACT_CALLS = 20;
const VALUE_LIMIT = 2000;
// Calls of a token contract that move tokens or let somebody move them.
const TOKEN_CALLS = [
  'transfer',
  'transfer_from',
  'approve',
  'burn',
  'burn_from',
];

// A value of a contract call: bytes as hex, big numbers as plain digits.
const describeNative = value => {
  if (value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString('hex')}`;
  }
  if (Array.isArray(value)) {
    return `[${value.map(describeNative).join(', ')}]`;
  }
  return value && typeof value === 'object'
    ? `{${Object.entries(value)
        .map(([key, item]) => `${key}: ${describeNative(item)}`)
        .join(', ')}}`
    : String(value);
};
const describeContractValue = value => {
  const text = describeNative(scValToNative(value));
  return text.length > VALUE_LIMIT ? `${text.slice(0, VALUE_LIMIT)}…` : text;
};

// {contract, name, values} of an InvokeContractArgs.
const readContractCall = call => ({
  contract: Address.fromScAddress(call.contractAddress()).toString(),
  name: call.functionName().toString(),
  values: call.args().map(describeContractValue),
});
const contractCallText = ({contract, name, values}) =>
  `${name}(${values.join(', ')}) of ${contract}`;

// The calls a signed authorization allows: the first one and all it makes.
const readAllowedCalls = invocation => {
  const allowed = invocation.function();
  const call =
    allowed.switch().name === 'sorobanAuthorizedFunctionTypeContractFn'
      ? readContractCall(allowed.contractFn())
      : null;
  return [
    {
      text: call ? contractCallText(call) : 'creates a contract',
      movesTokens: TOKEN_CALLS.includes(call?.name),
    },
    ...invocation.subInvocations().flatMap(readAllowedCalls),
  ];
};

// What an invokeHostFunction operation runs and allows.
const reviewContractCall = (op, result, raise) => {
  raise(
    'danger',
    'This calls a Soroban contract the wallet cannot check. Only continue if you trust this site.',
  );
  try {
    let main = null;
    if (op.func.switch().name === 'hostFunctionTypeInvokeContract') {
      const call = readContractCall(op.func.invokeContract());
      main = contractCallText(call);
      result.rows.push(
        {label: 'Contract', value: call.contract},
        {label: 'Function', value: call.name},
        ...call.values.map((value, index) => ({
          label: `Value ${index + 1}`,
          value,
        })),
      );
    } else {
      result.rows.push({
        label: 'Contract',
        value: 'puts a new contract on the network',
      });
    }
    const allowed = (op.auth ?? [])
      .flatMap(entry => readAllowedCalls(entry.rootInvocation()))
      .filter(call => call.text !== main);
    // Those that move tokens first, whatever the number of the others.
    [
      ...allowed.filter(call => call.movesTokens),
      ...allowed.filter(call => !call.movesTokens),
    ]
      .slice(0, MAX_CONTRACT_CALLS)
      .forEach(({text}) =>
        result.rows.push({label: 'Also allows', value: text}),
      );
    if (allowed.length > MAX_CONTRACT_CALLS) {
      result.rows.push({
        label: 'Also allows',
        value: `${allowed.length - MAX_CONTRACT_CALLS} more calls`,
      });
      raise(
        'danger',
        `This allows ${allowed.length} more contract calls, and only ${MAX_CONTRACT_CALLS} of them are shown here.`,
      );
    }
  } catch (e) {
    result.rows.push({label: 'Contract call', value: 'Could not be read'});
  }
};

const isZero = amount => Number(amount) === 0;
const isNewOffer = (amount, offerId) =>
  !isZero(amount) && String(offerId ?? '0') === '0';

// Base reserves an operation can lock in its own account. Changing an entry
// that already exists locks nothing new, so the total is "up to".
const newEntryReserves = op => {
  switch (op.type) {
    case 'changeTrust':
      if (isZero(op.limit)) {
        return 0;
      }
      return op.line?.getAssetType?.() === 'liquidity_pool_shares' ? 2 : 1;
    case 'manageData':
      return op.value === undefined || op.value === null ? 0 : 1;
    case 'manageSellOffer':
      return isNewOffer(op.amount, op.offerId) ? 1 : 0;
    case 'manageBuyOffer':
      return isNewOffer(op.buyAmount, op.offerId) ? 1 : 0;
    case 'createPassiveSellOffer':
      return isZero(op.amount) ? 0 : 1;
    default:
      return 0;
  }
};

const formatXlm = stroops => {
  const fraction = (stroops % STROOPS_PER_XLM)
    .toString()
    .padStart(7, '0')
    .replace(/0+$/, '');
  return `${stroops / STROOPS_PER_XLM}${fraction ? `.${fraction}` : ''} XLM`;
};

// The fee the transaction offers, in stroops (for a fee bump, the outer fee,
// which is what its signer pays); null when it is not a whole number.
const maxFeeOf = transaction => {
  try {
    const fee = BigInt(String(transaction?.fee));
    return fee >= 0n ? fee : null;
  } catch (e) {
    return null;
  }
};

const operationsOf = transaction =>
  (transaction?.innerTransaction ?? transaction)?.operations || [];

const changesSigners = op =>
  op?.type === 'setOptions' &&
  ((op.signer && Number(op.signer.weight) > 0) ||
    op.masterWeight !== undefined ||
    op.lowThreshold !== undefined ||
    op.medThreshold !== undefined ||
    op.highThreshold !== undefined);

// On a decoded Transaction / FeeBumpTransaction, as StellarChain signs it.
export const getStellarTakeoverReason = transaction =>
  operationsOf(transaction).some(changesSigners)
    ? 'This request changes who can sign for your Stellar account.'
    : null;

// Anyone can issue an asset with any code: the issuer tells them apart.
const assetName = asset => {
  if (!asset || asset.isNative?.()) {
    return 'XLM';
  }
  if (asset.assetA) {
    return `Pool shares of ${assetName(asset.assetA)} and ${assetName(
      asset.assetB,
    )}`;
  }
  return asset.code ? `${asset.code} (issuer ${asset.issuer})` : String(asset);
};

// The coins of a pool. A deposit and a withdrawal hold only its id, which is
// the hash of the two coins; a trust line for its shares holds the coins.
const poolCoinsOf = (op, operations) => {
  const line = operations.find(
    ({type, line: shares}) =>
      type === 'changeTrust' &&
      shares?.assetA &&
      String(shares) === `liquidity_pool:${op.liquidityPoolId}`,
  )?.line;
  return line ? [line.assetA, line.assetB].map(assetName) : null;
};
// Both amounts of a pool with their coins.
const describePoolAmounts = (amountA, amountB, coins) =>
  coins
    ? `${amountA} ${coins[0]} and ${amountB} ${coins[1]}`
    : `${amountA} and ${amountB}`;
const UNNAMED_POOL_REASON =
  'The wallet cannot tell which two coins this pool holds, because the request does not name them.';

// Who a path payment pays: the paying account itself when it is a swap.
const receiverOf = (op, transaction) => {
  const source = (transaction?.innerTransaction ?? transaction)?.source;
  return op.destination === (op.source ?? source) ? 'You get' : 'Receiver gets';
};

// The plain account behind a muxed (M…) address.
const baseAccount = address => {
  if (typeof address !== 'string' || !address.startsWith('M')) {
    return address;
  }
  try {
    return MuxedAccount.fromAddress(address, '0').baseAccount().accountId();
  } catch (e) {
    return address;
  }
};

const textOf = value => {
  const bytes = Buffer.from(value);
  const text = bytes.toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) && isPrintable(text)
    ? text
    : `0x${bytes.toString('hex')}`;
};

const describeTrustLineFlags = flags =>
  [
    ['authorized', 'may hold and send it', 'may not hold or send it'],
    [
      'authorizedToMaintainLiabilities',
      'may keep its open offers',
      'may not keep its open offers',
    ],
    ['clawbackEnabled', 'can be taken back', 'can no longer be taken back'],
  ]
    .filter(([name]) => typeof flags?.[name] === 'boolean')
    .map(([name, on, off]) => (flags[name] ? on : off))
    .join(', ') || 'no change';

const shortId = id => {
  const text = String(id ?? '');
  return text.length > 16 ? `${text.slice(0, 8)}…${text.slice(-8)}` : text;
};

const describeSeconds = seconds => {
  const [size, name] = [
    [86400n, 'day'],
    [3600n, 'hour'],
    [60n, 'minute'],
  ].find(([unit]) => seconds >= unit && seconds % unit === 0n) ?? [
    1n,
    'second',
  ];
  const count = seconds / size;
  return `${count} ${name}${count === 1n ? '' : 's'}`;
};

const describeTime = seconds => {
  const date = new Date(Number(seconds) * 1000);
  return Number.isNaN(date.getTime())
    ? `${seconds} (Unix time)`
    : `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};

// When a claimant may claim, as times counted from the ledger that creates
// the balance (also the earliest it can be claimed): a sorted list of
// [from, to) spans in seconds, or null when the wallet cannot tell.
const ALL_TIMES = [[0, Infinity]];
const timesBefore = end => (end > 0 ? [[0, end]] : []);
const joinSpans = spans =>
  [...spans]
    .sort((a, b) => a[0] - b[0])
    .reduce((joined, [from, to]) => {
      const last = joined[joined.length - 1];
      if (last && from <= last[1]) {
        last[1] = Math.max(last[1], to);
      } else {
        joined.push([from, to]);
      }
      return joined;
    }, []);
const invertTimes = spans => {
  const inverted = [];
  let from = 0;
  spans.forEach(([start, end]) => {
    if (start > from) {
      inverted.push([from, start]);
    }
    from = end;
  });
  if (from < Infinity) {
    inverted.push([from, Infinity]);
  }
  return inverted;
};
const intersectTimes = (a, b) =>
  joinSpans(
    a.flatMap(([from, to]) =>
      b
        .map(([start, end]) => [Math.max(from, start), Math.min(to, end)])
        .filter(([start, end]) => start < end),
    ),
  );
const isAllTimes = times =>
  times?.length === 1 && times[0][0] <= 0 && times[0][1] === Infinity;
// AND: no time when the known parts leave none, whatever the others say.
// OR: every time when the known parts cover it.
const combineTimes = (parts, isAnd) => {
  const known = parts.filter(part => part.times).map(part => part.times);
  const combined = known.reduce(
    (acc, times) =>
      isAnd ? intersectTimes(acc, times) : joinSpans([...acc, ...times]),
    isAnd ? ALL_TIMES : [],
  );
  if (known.length === parts.length) {
    return combined;
  }
  if (isAnd ? !combined.length : isAllTimes(combined)) {
    return combined;
  }
  return null;
};

const withTimes = (reading, times) => ({
  ...reading,
  times,
  never: !!times && !times.length,
  always: isAllTimes(times),
});

const SOME_CONDITIONS = withTimes({text: 'has conditions'}, null);

// When a claimant may claim, in plain words (`negated`: the same condition
// turned around), and whether that can never or always be the case. `now` is
// in milliseconds: a time that has passed can no longer be met.
const readClaimPredicate = (predicate, now) => {
  try {
    const value = predicate.value();
    switch (predicate.switch().name) {
      case 'claimPredicateUnconditional':
        return withTimes({text: 'any time', negated: 'never'}, ALL_TIMES);
      case 'claimPredicateBeforeAbsoluteTime': {
        const seconds = BigInt(value.toString());
        const time = describeTime(seconds);
        return withTimes(
          {text: `before ${time}`, negated: `after ${time}`},
          timesBefore(Number(seconds) - now / 1000),
        );
      }
      case 'claimPredicateBeforeRelativeTime': {
        const seconds = BigInt(value.toString());
        const span = describeSeconds(seconds);
        return withTimes(
          {
            text: `within ${span} of sending`,
            negated: `${span} after sending`,
          },
          timesBefore(Number(seconds)),
        );
      }
      case 'claimPredicateNot': {
        if (!value) {
          return SOME_CONDITIONS;
        }
        const inner = readClaimPredicate(value, now);
        return withTimes(
          {text: inner.negated ?? `not (${inner.text})`},
          inner.times && invertTimes(inner.times),
        );
      }
      case 'claimPredicateAnd':
      case 'claimPredicateOr': {
        const parts = (value || []).map(part => readClaimPredicate(part, now));
        if (!parts.length) {
          return SOME_CONDITIONS;
        }
        const isAnd = predicate.switch().name === 'claimPredicateAnd';
        return withTimes(
          {
            text: parts
              .map(part => (part.joined ? `(${part.text})` : part.text))
              .join(isAnd ? ' and ' : ' or '),
            joined: true,
          },
          combineTimes(parts, isAnd),
        );
      }
      default:
        return SOME_CONDITIONS;
    }
  } catch (e) {
    return SOME_CONDITIONS;
  }
};

const memoOf = transaction => {
  const memo = (transaction?.innerTransaction ?? transaction)?.memo;
  if (!memo || memo.type === 'none' || memo.value == null) {
    return null;
  }
  const value =
    typeof memo.value === 'string'
      ? memo.value
      : Buffer.from(memo.value).toString(memo.type === 'text' ? 'utf8' : 'hex');
  return `${value} (${memo.type})`;
};

const reviewReserve = (result, raise, claimantCount, entryReserves) => {
  const reserve = BigInt(claimantCount + entryReserves) * BASE_RESERVE_STROOPS;
  if (!reserve) {
    return;
  }
  const amount = entryReserves
    ? `up to ${formatXlm(reserve)}`
    : formatXlm(reserve);
  result.rows.push({label: 'Reserve locked', value: amount});
  let level = 'none';
  if (reserve > HIGH_RESERVE_STROOPS) {
    level = 'danger';
  } else if (claimantCount || reserve > ENTRY_RESERVE_WARN_STROOPS) {
    level = 'warn';
  }
  if (level === 'none') {
    return;
  }
  raise(
    level,
    entryReserves
      ? `This locks ${amount} in your account as reserve: 0.5 XLM for each claimant and each new trust line, offer or data entry, 1 XLM for pool shares. Claimable balances keep theirs until claimed, the others until removed.`
      : `This locks ${amount} in your account as reserve (0.5 XLM for each claimant) until the balance is claimed.`,
  );
};

// A transaction without an end time can be sent whenever the site likes.
const describeEnd = transaction => {
  const {maxTime} =
    (transaction?.innerTransaction ?? transaction)?.timeBounds ?? {};
  const seconds = Number(maxTime ?? 0);
  if (!seconds) {
    return 'No end time';
  }
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime())
    ? 'No end time'
    : `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};

export const reviewStellarTransaction = (
  xdr,
  walletAddress,
  now = Date.now(),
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
  let transaction;
  try {
    // The passphrase only changes the hash, not how operations decode.
    transaction = TransactionBuilder.fromXDR(xdr, Networks.PUBLIC);
  } catch (e) {
    raise('danger', 'This Stellar transaction could not be read.');
    return result;
  }
  const operations = operationsOf(transaction);
  result.rows.push({
    label: 'Operations',
    value: operations.map(op => op.type).join(', '),
  });
  const maxFee = maxFeeOf(transaction);
  result.rows.push({
    label: 'Network fee (max)',
    value: maxFee === null ? 'Unknown' : formatXlm(maxFee),
  });
  if (maxFee === null || maxFee > VERY_HIGH_FEE_STROOPS) {
    raise(
      'danger',
      maxFee === null
        ? 'The wallet could not read the network fee of this transaction.'
        : `This transaction offers a network fee of up to ${formatXlm(
            maxFee,
          )}. That is far more than a normal fee.`,
    );
  } else if (maxFee > HIGH_FEE_STROOPS) {
    raise(
      'warn',
      `This transaction offers a network fee of up to ${formatXlm(
        maxFee,
      )}. That is higher than usual.`,
    );
  }
  result.rows.push({
    label: 'Valid until',
    value: describeEnd(transaction),
    isDetail: true,
  });
  const memo = memoOf(transaction);
  if (memo) {
    result.rows.push({label: 'Memo', value: memo});
  }
  const takeover = getStellarTakeoverReason(transaction);
  if (takeover) {
    result.blocked = true;
    raise('danger', `${takeover} It cannot be signed.`);
  }
  const outerSource = (transaction?.innerTransaction ?? transaction)?.source;
  let claimantCount = 0;
  let entryReserves = 0;
  operations.forEach(op => {
    const actsFor = baseAccount(op.source ?? outerSource);
    // Reserves are paid by the account an operation acts for.
    const isOwn = !walletAddress || actsFor === walletAddress;
    if (isOwn) {
      entryReserves += newEntryReserves(op);
    }
    if (walletAddress && actsFor && actsFor !== walletAddress) {
      result.rows.push({label: 'Acts for', value: actsFor});
      // A sign-in challenge (SEP-10) stores data for the site's own account.
      if (op.type !== 'manageData') {
        raise(
          'warn',
          `This transaction also acts for another account (${actsFor}).`,
        );
      }
    }
    switch (op.type) {
      case 'payment':
        result.rows.push({
          label: 'Sends',
          value: `${op.amount} ${assetName(op.asset)} to ${op.destination}`,
        });
        break;
      case 'pathPaymentStrictSend':
        result.rows.push({
          label: 'Sends',
          value: `${op.sendAmount} ${assetName(op.sendAsset)} to ${
            op.destination
          }`,
        });
        result.rows.push({
          label: `${receiverOf(op, transaction)} at least`,
          value: `${op.destMin} ${assetName(op.destAsset)}`,
        });
        break;
      case 'pathPaymentStrictReceive':
        result.rows.push({
          label: 'Sends up to',
          value: `${op.sendMax} ${assetName(op.sendAsset)} to ${
            op.destination
          }`,
        });
        result.rows.push({
          label: receiverOf(op, transaction),
          value: `${op.destAmount} ${assetName(op.destAsset)}`,
        });
        break;
      case 'createAccount':
        result.rows.push({
          label: 'Sends',
          value: `${op.startingBalance} XLM to ${op.destination}`,
        });
        break;
      case 'setOptions':
        // Removing a signer (weight 0) is not refused: the wallet's own key is
        // the master key, which the takeover check above covers.
        if (op.signer && Number(op.signer.weight) === 0) {
          result.rows.push({
            label: 'Removes signer',
            value: String(op.signer.ed25519PublicKey ?? 'a signer'),
          });
          raise('danger', 'This removes a signer from your Stellar account.');
        }
        if (op.homeDomain !== undefined) {
          result.rows.push({
            label: 'Home domain',
            value: String(op.homeDomain) || 'removed',
          });
        }
        if (op.inflationDest !== undefined) {
          result.rows.push({
            label: 'Inflation receiver',
            value: String(op.inflationDest),
          });
        }
        [
          ['Turns on', op.setFlags],
          ['Turns off', op.clearFlags],
        ].forEach(([label, flags]) => {
          if (flags) {
            result.rows.push({label, value: describeAccountFlags(flags)});
            raise('warn', 'This changes the settings of your Stellar account.');
          }
        });
        break;
      case 'allowTrust':
        result.rows.push({
          label: 'Changes trust line',
          value: `${op.trustor} ${
            ALLOW_TRUST_STATES[Number(op.authorize)] ?? 'may not hold or send'
          } your ${op.assetCode}`,
        });
        break;
      case 'setTrustLineFlags':
        result.rows.push({
          label: 'Changes trust line',
          value: `${assetName(op.asset)} of ${
            op.trustor
          }: ${describeTrustLineFlags(op.flags)}`,
        });
        break;
      case 'manageData':
        result.rows.push(
          op.value === undefined || op.value === null
            ? {label: 'Removes data', value: String(op.name)}
            : {label: 'Stores data', value: `${op.name} = ${textOf(op.value)}`},
        );
        break;
      case 'bumpSequence':
        result.rows.push({
          label: 'Sequence number jumps to',
          value: String(op.bumpTo),
        });
        if (BigInt(op.bumpTo) >= FINAL_SEQUENCE) {
          raise(
            'danger',
            'This can make your Stellar account unable to send anything ever again.',
          );
        } else {
          raise(
            'warn',
            'This skips sequence numbers of your Stellar account. Transactions you signed before stop working.',
          );
        }
        break;
      case 'endSponsoringFutureReserves':
        result.rows.push({
          label: 'Sponsoring',
          value: 'Ends here; later entries pay their own reserves',
        });
        break;
      case 'extendFootprintTtl':
        result.rows.push({
          label: 'Keeps contract data for',
          value: `${op.extendTo} more ledgers`,
        });
        break;
      case 'restoreFootprint':
        result.rows.push({
          label: 'Contract data',
          value: 'Restores archived contract data',
        });
        break;
      case 'createClaimableBalance': {
        // The amount leaves the account now and waits for its claimants.
        const claimants = (op.claimants || []).map(claimant => ({
          destination: claimant?.destination,
          ...readClaimPredicate(claimant?.predicate, now),
        }));
        if (isOwn) {
          claimantCount += claimants.length;
        }
        result.rows.push({
          label: 'Sends (to be claimed)',
          value: `${op.amount} ${assetName(op.asset)}, claimable by ${
            claimants
              .map(claimant => `${claimant.destination} (${claimant.text})`)
              .join(', ') || 'nobody'
          }`,
        });
        if (claimants.some(claimant => claimant.never)) {
          raise(
            'danger',
            'A claimant of this balance can never claim it. If nobody else does, the amount and its reserve stay locked for good.',
          );
        }
        break;
      }
      case 'claimClaimableBalance':
        result.rows.push({
          label: 'Claims balance',
          value: shortId(op.balanceId),
        });
        break;
      case 'manageSellOffer':
      case 'createPassiveSellOffer':
        result.rows.push({
          label: 'Offer',
          value:
            Number(op.amount) === 0
              ? `removes offer ${op.offerId}`
              : `sells ${op.amount} ${assetName(op.selling)} for ${assetName(
                  op.buying,
                )} at ${op.price} each`,
        });
        break;
      case 'manageBuyOffer':
        result.rows.push({
          label: 'Offer',
          value:
            Number(op.buyAmount) === 0
              ? `removes offer ${op.offerId}`
              : `buys ${op.buyAmount} ${assetName(op.buying)} with ${assetName(
                  op.selling,
                )} at ${op.price} each`,
        });
        break;
      case 'liquidityPoolDeposit': {
        const coins = poolCoinsOf(op, operations);
        result.rows.push(
          {
            label: 'Deposits into pool',
            value: `up to ${describePoolAmounts(
              op.maxAmountA,
              op.maxAmountB,
              coins,
            )} (pool ${shortId(op.liquidityPoolId)})`,
          },
          {
            label: 'At a price between',
            value: `${op.minPrice} and ${op.maxPrice}${
              coins ? ` ${coins[0]} for 1 ${coins[1]}` : ''
            }`,
          },
        );
        if (!coins) {
          raise('danger', UNNAMED_POOL_REASON);
        }
        break;
      }
      case 'liquidityPoolWithdraw': {
        const coins = poolCoinsOf(op, operations);
        result.rows.push(
          {
            label: 'Withdraws from pool',
            value: `${op.amount} pool shares (pool ${shortId(
              op.liquidityPoolId,
            )})`,
          },
          {
            label: 'Pays out at least',
            value: describePoolAmounts(op.minAmountA, op.minAmountB, coins),
          },
        );
        if (!coins) {
          raise('danger', UNNAMED_POOL_REASON);
        }
        break;
      }
      case 'changeTrust':
        result.rows.push({
          label: 'Trust line',
          value: `${assetName(op.line)}, limit ${op.limit}`,
        });
        break;
      case 'beginSponsoringFutureReserves':
        result.rows.push({
          label: 'Pays reserves for',
          value: String(op.sponsoredId),
        });
        raise(
          'warn',
          'Your account will pay the reserves (locked XLM) for entries another account creates in this transaction.',
        );
        break;
      case 'accountMerge':
        result.rows.push({
          label: 'Sends',
          value: `everything in the account to ${op.destination}`,
        });
        raise(
          'danger',
          `This closes your Stellar account and sends all of its XLM to ${op.destination}.`,
        );
        break;
      case 'invokeHostFunction':
        reviewContractCall(op, result, raise);
        break;
      default:
        if (REVOKED_SPONSORSHIPS[op.type]) {
          const owner =
            op.account ?? op.seller ?? op.balanceId ?? op.liquidityPoolId;
          const entry = sponsoredEntryOf(op);
          result.rows.push({
            label: 'Stops paying reserves for',
            value: `${REVOKED_SPONSORSHIPS[op.type]}${
              entry ? ` ${entry}` : ''
            } (${owner})`,
          });
          break;
        }
        raise(
          'danger',
          `This Stellar operation (${op.type}) is not checked by the wallet.`,
        );
    }
  });
  reviewReserve(result, raise, claimantCount, entryReserves);
  return result;
};
