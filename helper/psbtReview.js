/*
 * Review of a bip122 signPsbt request (pure, never throws): the outputs the
 * PSBT pays, the network fee (or what the signed inputs leave open), which
 * inputs this wallet signs, and whether any of those inputs asks for a
 * signature type that does not cover the outputs.
 */
import * as bitcoin from 'bitcoinjs-lib';
import {Buffer} from 'buffer';
import {ensureEccInit} from 'dok-wallet-blockchain-networks/service/bitcoinEcc';
import {isSameBitcoinAddress} from 'dok-wallet-blockchain-networks/helper/bitcoinAccount';
import {isUnusedSegwitAddress} from 'dok-wallet-blockchain-networks/helper/segwitAddress';
import {memoRow} from 'dok-wallet-blockchain-networks/helper/memoRow';

const MAINNET_GENESIS = '000000000019d6689c085ae165831e93';
const SIGHASH_SINGLE = 0x03;
const SIGHASH_BASE_MASK = 0x1f;
// Base types that commit to every output: DEFAULT (taproot) and ALL.
const ALL_OUTPUT_BASE_TYPES = [0x00, 0x01];
// DEFAULT (taproot), ALL, ALL|ANYONECANPAY, SINGLE, SINGLE|ANYONECANPAY. The
// last two cover the output at the input's own index (marketplace listings).
const SAFE_SIGHASH_TYPES = [0x00, 0x01, 0x81, 0x03, 0x83];
// DEFAULT and ALL commit to every input and output, so the fee is fixed.
const ALL_SIGHASH_TYPES = [0x00, 0x01];
// A fee above this share of the inputs' total is flagged as danger, unless it
// is small in absolute terms: a normal fee is a large share of a small payment.
const HIGH_FEE_PERCENT = 10n;
const HIGH_FEE_MIN_SATS = 10000n;

export const networkFor = chainId =>
  !chainId || String(chainId).split(':')[1] === MAINNET_GENESIS
    ? bitcoin.networks.bitcoin
    : bitcoin.networks.testnet;

const firstOf = data => (Array.isArray(data) ? data[0] : data);

// First input index (of `indexes`) whose signature type is unsafe, or null.
export const getUnsafePsbtInput = (psbt, indexes) => {
  const outputCount = psbt.txOutputs.length;
  for (const index of indexes) {
    const type =
      psbt.data.inputs[index]?.sighashType ?? bitcoin.Transaction.SIGHASH_ALL;
    if (!SAFE_SIGHASH_TYPES.includes(type)) {
      return {
        index,
        sighashType: type,
        reason: `Input #${index} asks for a signature that does not cover the outputs.`,
      };
    }
    if ((type & SIGHASH_BASE_MASK) === SIGHASH_SINGLE && index >= outputCount) {
      return {
        index,
        sighashType: type,
        reason: `Input #${index} asks for a signature tied to an output that does not exist.`,
      };
    }
  }
  return null;
};

// Outputs the wallet's signatures commit to: every output once any signed
// input uses ALL (or the taproot DEFAULT); with only SIGHASH_SINGLE inputs,
// just the output at each signed input's own index.
const fixedOutputIndexes = (psbt, indexes) => {
  const all = psbt.txOutputs.map((_, i) => i);
  const onlySingle =
    indexes.length > 0 &&
    indexes.every(
      index =>
        ((psbt.data.inputs[index]?.sighashType ??
          bitcoin.Transaction.SIGHASH_ALL) &
          SIGHASH_BASE_MASK) ===
        SIGHASH_SINGLE,
    );
  return new Set(onlySingle ? indexes : all);
};

export const formatBtc = sats => {
  const value = BigInt(sats);
  const whole = value / 100000000n;
  const fraction = (value % 100000000n)
    .toString()
    .padStart(8, '0')
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : `${whole}`;
};

const addressOf = (script, network) => {
  try {
    return bitcoin.address.fromOutputScript(script, network);
  } catch (e) {
    return `script ${Buffer.from(script).toString('hex')}`;
  }
};

// The text of an OP_RETURN output with one piece of data, or null. A swap
// reads from it whom to pay.
const outputMemo = script => {
  const parts = bitcoin.script.decompile(script);
  return parts?.length === 2 &&
    parts[0] === bitcoin.opcodes.OP_RETURN &&
    typeof parts[1] !== 'number'
    ? memoRow(parts[1])
    : null;
};

const inputScript = (psbt, index) => {
  const input = psbt.data.inputs[index];
  if (input?.witnessUtxo) {
    return input.witnessUtxo.script;
  }
  if (input?.nonWitnessUtxo) {
    const vout = psbt.txInputs[index].index;
    return bitcoin.Transaction.fromBuffer(input.nonWitnessUtxo).outs[vout]
      ?.script;
  }
  return null;
};

/**
 * Which of the wallet's addresses signs which input, read the same way by the
 * review below and by the signer (BitcoinChain.signPsbt):
 *   {inputs: [{index, address, sighashTypes}], error}
 * Without `signInputs` (dApps leave it out to mean "every input you own") it
 * is every input at one of `ownAddresses`. An input whose script is none of
 * our addresses (a shared one, say) is signed with the address the site
 * names, else the connected one (the first). `error` when the site names an
 * address that is not ours, or another of ours than the input's.
 */
export const resolvePsbtInputs = (
  psbt,
  signInputs,
  {ownAddresses, network},
) => {
  const ownerOf = index => {
    const script = inputScript(psbt, index);
    const address = script && addressOf(script, network);
    return address && ownAddresses.includes(address) ? address : undefined;
  };
  if (!signInputs?.length) {
    return {
      inputs: psbt.txInputs
        .map((_, index) => ({index, address: ownerOf(index)}))
        .filter(input => input.address),
      error: null,
    };
  }
  let error = null;
  const inputs = signInputs.map(({index, address, sighashTypes}) => {
    const owner = ownerOf(index);
    const named = address
      ? ownAddresses.find(own => isSameBitcoinAddress(own, address))
      : undefined;
    if (!error && ownAddresses.length && address && !named) {
      error = `The site asks to sign input #${index} with an address that does not belong to this wallet.`;
    } else if (!error && owner && named && owner !== named) {
      error = `Input #${index} belongs to another address of this wallet than the one the site names.`;
    }
    return {index, address: owner || named || ownAddresses[0], sighashTypes};
  });
  return {inputs, error};
};

const sighashOf = (psbt, index) =>
  psbt.data.inputs[index]?.sighashType ?? bitcoin.Transaction.SIGHASH_ALL;

// P2PKH: a legacy signature does not commit to the amount it spends.
const isLegacyScript = script =>
  script?.length === 25 && script[0] === 0x76 && script[1] === 0xa9;
// P2TR: an ALL/DEFAULT signature commits to the amount of every input.
const isTaprootScript = script =>
  script?.length === 34 && script[0] === 0x51 && script[1] === 0x20;

// An attached previous transaction that is not the one its input spends.
const WRONG_PREVIOUS_TX = {wrongPreviousTx: true};

// What an input spends: {value (sats), script, proven}; null when the PSBT
// leaves it out; WRONG_PREVIOUS_TX when the attached transaction does not
// match. `proven`: the full previous transaction is attached and hashes to
// the input's outpoint. A bare witnessUtxo is only the site's word.
const spentOutput = (input, txInput) => {
  try {
    if (input?.nonWitnessUtxo) {
      const prev = bitcoin.Transaction.fromBuffer(input.nonWitnessUtxo);
      const out = prev.outs[txInput.index];
      return out && prev.getHash().equals(txInput.hash)
        ? {value: BigInt(out.value), script: out.script, proven: true}
        : WRONG_PREVIOUS_TX;
    }
    if (input?.witnessUtxo) {
      return {
        value: BigInt(input.witnessUtxo.value),
        script: input.witnessUtxo.script,
        proven: false,
      };
    }
  } catch (e) {
    return null;
  }
  return null;
};

// The fee row, and a reason when what leaves the wallet cannot be worked out,
// cannot be verified, or is high.
// - One ALL/DEFAULT signature commits to every input and output, so the fee
//   is fixed: every input minus every output.
// - With only SINGLE or ANYONECANPAY signatures the transaction can still
//   change. What the wallet gives up is then the inputs it signs minus the
//   outputs those signatures fix (`fixedOutputs`).
// An amount counts as verified when the previous transaction proves it, or
// when a signature from this request commits to it: a segwit signature to its
// own input's amount, a taproot ALL/DEFAULT signature to every input's. How
// the wallet signs follows from its own address, not from the script the site
// states, so only an input stated with the wallet's own script (`ownsScript`)
// counts as signed that way; a legacy wallet never commits to an amount.
const reviewFee = (psbt, indexes, fixedOutputs, ownsScript) => {
  const label = 'Network fee';
  const spent = psbt.txInputs.map((txInput, index) =>
    spentOutput(psbt.data.inputs[index], txInput),
  );
  const commitsAll = index =>
    ALL_SIGHASH_TYPES.includes(sighashOf(psbt, index));
  const feeFixed = indexes.some(commitsAll);
  const signed = new Set(indexes);
  const counted = feeFixed ? spent.map((_, index) => index) : [...signed];
  const missing = counted.find(
    index => !spent[index] || spent[index] === WRONG_PREVIOUS_TX,
  );
  const unknownFee = {state: 'unknown', sats: null, verified: false};
  if (missing !== undefined) {
    return {
      fee: unknownFee,
      row: {label, value: 'Unknown'},
      reason:
        spent[missing] === WRONG_PREVIOUS_TX
          ? `The wallet cannot work out the network fee: the previous transaction attached to input #${missing} is not the one that input spends.`
          : `The wallet cannot work out the network fee: the PSBT leaves out the amount of input #${missing}.`,
    };
  }
  const commitsToAmount = index =>
    signed.has(index) &&
    !!spent[index] &&
    ownsScript(spent[index].script) &&
    !isLegacyScript(spent[index].script);
  const taprootProvesAll = indexes.some(
    index =>
      commitsAll(index) &&
      commitsToAmount(index) &&
      isTaprootScript(spent[index].script),
  );
  const unverified = counted.find(
    index =>
      !spent[index].proven && !taprootProvesAll && !commitsToAmount(index),
  );
  const total = counted.reduce((sum, index) => sum + spent[index].value, 0n);
  const paid = psbt.txOutputs.reduce(
    (sum, output, index) =>
      feeFixed || fixedOutputs.has(index) ? sum + BigInt(output.value) : sum,
    0n,
  );
  const left = total - paid;
  if (feeFixed && left < 0n) {
    return {
      fee: unknownFee,
      row: {label, value: 'Unknown'},
      reason: 'This PSBT pays out more than its inputs hold.',
    };
  }
  const fee = feeFixed
    ? {
        state: 'ready',
        sats: String(left),
        verified: unverified === undefined,
      }
    : {state: 'open', sats: null, verified: false};
  const row = {
    label,
    value: feeFixed
      ? `${formatBtc(left)} BTC${
          unverified === undefined ? '' : ' (not verified)'
        }`
      : 'Set by whoever completes the transaction',
  };
  // With an open fee, an ALL-type signature (ALL|ANYONECANPAY) still fixes
  // every output, so what the signed inputs leave can only become fee. With
  // only SINGLE signatures more outputs can be added, and whoever completes
  // the transaction can pay that amount to themselves.
  const outputsFixed =
    feeFixed ||
    indexes.some(index =>
      ALL_OUTPUT_BASE_TYPES.includes(
        sighashOf(psbt, index) & SIGHASH_BASE_MASK,
      ),
    );
  const extraRow =
    !feeFixed && left > 0n
      ? {
          label: outputsFixed
            ? 'Your inputs add to the fee'
            : 'Not assigned to an output',
          value: `${formatBtc(left)} BTC${
            unverified === undefined ? '' : ' (not verified)'
          }`,
        }
      : null;
  if (unverified !== undefined) {
    return {
      fee,
      row,
      extraRow,
      reason: `The wallet cannot verify the amount of input #${unverified}: the site states it without the previous transaction, so more can leave your wallet than shown.`,
    };
  }
  if (left <= HIGH_FEE_MIN_SATS) {
    return {fee, row, extraRow};
  }
  if (!outputsFixed) {
    return {
      fee,
      row,
      extraRow,
      reason: `Your signature leaves ${formatBtc(
        left,
      )} BTC of the inputs you sign without a fixed output. Whoever completes the transaction can take it.`,
    };
  }
  if (left * 100n <= total * HIGH_FEE_PERCENT) {
    return {fee, row, extraRow};
  }
  return {
    fee,
    row,
    extraRow,
    reason: feeFixed
      ? `The network fee is ${formatBtc(
          left,
        )} BTC, more than ${HIGH_FEE_PERCENT}% of the amount being spent.`
      : `The inputs you sign hold ${formatBtc(
          left,
        )} BTC more than the outputs, more than ${HIGH_FEE_PERCENT}% of them. That amount goes to the network fee.`,
  };
};

// A SINGLE|ANYONECANPAY signature covers only its own input and the output at
// the same index, so that pair can be put into a transaction on its own,
// whatever the other inputs sign. What the input holds beyond its output is
// then open; such pairs can also be used together, so their open amounts add
// up. With one signed input the fee check above already says this.
const SIGHASH_ANYONECANPAY = 0x80;
const separablePairs = (psbt, indexes) =>
  indexes.length < 2
    ? []
    : indexes.flatMap(index => {
        const type = sighashOf(psbt, index);
        const spent = spentOutput(
          psbt.data.inputs[index],
          psbt.txInputs[index],
        );
        const output = psbt.txOutputs[index];
        if (
          (type & SIGHASH_BASE_MASK) !== SIGHASH_SINGLE ||
          !(type & SIGHASH_ANYONECANPAY) ||
          !spent ||
          spent === WRONG_PREVIOUS_TX ||
          !output
        ) {
          return [];
        }
        const left = spent.value - BigInt(output.value);
        return left > 0n ? [{index, left}] : [];
      });

const reviewSeparablePairs = (psbt, indexes) => {
  const pairs = separablePairs(psbt, indexes);
  const total = pairs.reduce((sum, pair) => sum + pair.left, 0n);
  if (total <= HIGH_FEE_MIN_SATS) {
    return [];
  }
  if (pairs.length === 1) {
    const [{index}] = pairs;
    return [
      `Input #${index} can be used with only Output ${
        index + 1
      }, without the other inputs and outputs. Whoever completes the transaction can then take ${formatBtc(
        total,
      )} BTC of it.`,
    ];
  }
  return [
    `Inputs ${pairs
      .map(pair => `#${pair.index}`)
      .join(
        ', ',
      )} can each be used with only the output at the same position, without the other inputs and outputs. Whoever completes the transaction can then take ${formatBtc(
      total,
    )} BTC of them.`,
  ];
};

// What the PSBT takes from and gives to the wallet's own addresses, network
// fee included. Not `complete` when the wallet signs an input whose amount is
// left out or that is not at one of its addresses. An output that can still
// be changed is not counted as received.
const readMoves = (psbt, indexes, fixedOutputs, ownsScript) => {
  let complete = true;
  const out = psbt.txInputs.reduce((sum, txInput, index) => {
    const spent = spentOutput(psbt.data.inputs[index], txInput);
    const known = !!spent && spent !== WRONG_PREVIOUS_TX;
    if (known && ownsScript(spent.script)) {
      return sum + spent.value;
    }
    if (indexes.includes(index)) {
      complete = false;
    }
    return sum;
  }, 0n);
  const received = psbt.txOutputs.reduce(
    (sum, output, index) =>
      fixedOutputs.has(index) && ownsScript(output.script)
        ? sum + BigInt(output.value)
        : sum,
    0n,
  );
  return {outSats: String(out), inSats: String(received), complete};
};

/**
 * `walletAddresses`: every address of the wallet the session can use
 * (helper/bitcoinAccount), the connected one first; `walletAddress` alone when
 * it is left out. Besides the review's usual fields the result has
 *   moves – {outSats, inSats, complete} (readMoves);
 *   fee   – {state: 'ready'|'unknown'|'open', sats, verified}; 'open' when the
 *           signatures leave it to whoever completes the transaction.
 */
export const reviewPsbt = (
  signTypeData,
  {chainId, walletAddress, walletAddresses} = {},
) => {
  const data = firstOf(signTypeData);
  const network = networkFor(chainId);
  let psbt;
  try {
    psbt = bitcoin.Psbt.fromBase64(data?.psbt, {network});
  } catch (e) {
    return {
      level: 'danger',
      blocked: false,
      reasons: ['This PSBT could not be read, so its outputs cannot be shown.'],
      rows: [],
    };
  }
  try {
    // Taproot addresses cannot be encoded before this.
    ensureEccInit();
  } catch (e) {
    // The comparisons below then fail closed for taproot scripts.
  }
  const ownAddresses = walletAddresses?.length
    ? walletAddresses
    : [walletAddress].filter(Boolean);
  const ownsScript = script =>
    !!script && ownAddresses.includes(addressOf(script, network));
  const {inputs, error: inputError} = resolvePsbtInputs(
    psbt,
    data?.signInputs,
    {ownAddresses, network},
  );
  const indexes = inputs.map(input => input.index);
  const unsafe = getUnsafePsbtInput(psbt, indexes);
  const fixed = unsafe
    ? new Set(psbt.txOutputs.map((_, i) => i))
    : fixedOutputIndexes(psbt, indexes);
  const rows = psbt.txOutputs.map((output, i) => {
    const address = addressOf(output.script, network);
    let note = ownAddresses.includes(address) ? ' (this wallet)' : '';
    if (!fixed.has(i)) {
      note = ' (can be changed after you sign)';
    }
    const amount = `${formatBtc(output.value)} BTC${note}`;
    const memo = outputMemo(output.script);
    return memo
      ? {
          label: `Output ${i + 1} ${memo.label}`,
          value: `${memo.value}: ${amount}`,
        }
      : {label: `Output ${i + 1}`, value: `${address}: ${amount}`};
  });
  const fee = reviewFee(psbt, indexes, fixed, ownsScript);
  rows.push(fee.row, ...(fee.extraRow ? [fee.extraRow] : []), {
    label: 'Inputs you sign',
    value: `${indexes.length} (${indexes.map(i => `#${i}`).join(', ')})`,
  });
  const pairReasons = unsafe ? [] : reviewSeparablePairs(psbt, indexes);
  const moves = readMoves(psbt, indexes, fixed, ownsScript);
  const shown = {
    rows,
    moves: pairReasons.length ? {...moves, complete: false} : moves,
    fee: fee.fee,
  };
  const unusedOutput = psbt.txOutputs.findIndex(output =>
    isUnusedSegwitAddress(addressOf(output.script, network)),
  );
  const feeReasons = [
    ...(unusedOutput === -1
      ? []
      : [
          `Output ${
            unusedOutput + 1
          } pays to a type of address that is not in use yet. Coins sent there can be lost.`,
        ]),
    ...(fee.reason ? [fee.reason] : []),
    ...pairReasons,
  ];
  if (inputError || unsafe) {
    return {
      level: 'danger',
      blocked: true,
      reasons: [`${inputError || unsafe.reason} It cannot be signed.`],
      ...shown,
    };
  }
  if (fixed.size < psbt.txOutputs.length) {
    const fixedList = [...fixed]
      .sort((a, b) => a - b)
      .map(i => `Output ${i + 1}`)
      .join(', ');
    return {
      level: 'danger',
      blocked: false,
      reasons: [
        `Your signature fixes only ${fixedList}. The other outputs can be changed after you sign.`,
        ...feeReasons,
      ],
      ...shown,
    };
  }
  if (feeReasons.length) {
    return {level: 'danger', blocked: false, reasons: feeReasons, ...shown};
  }
  return {level: 'none', blocked: false, reasons: [], ...shown};
};
