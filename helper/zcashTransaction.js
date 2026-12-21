/*
 * Zcash v5 transparent transactions (ZIP 225) and their digests (ZIP 244).
 *
 * Since NU7 (ZIP 2003) version 4 transactions are invalid, so the wallet
 * builds version 5: header, version group, consensus branch id, lock time,
 * expiry height, the transparent bundle, then empty Sapling and Orchard
 * bundles. The txid and every signature commit to the consensus branch id of
 * the block that will include the transaction, so the branch is chosen from
 * the next block's height and the expiry never reaches the next upgrade.
 *
 * Pure: no network. `buildZcashSigningTarget` takes the upgrade table and the
 * chain tip; the digests take a transaction in this shape:
 *   {branchId: '42e13092', lockTime, expiryHeight,
 *    inputs: [{txid (display hex), vout, sequence, scriptSig?: Buffer}],
 *    outputs: [{value: bigint, script: Buffer}]}
 */
import blakejs from 'blakejs';
import {Buffer} from 'buffer';

export const ZCASH_V5_HEADER = 0x80000005; // fOverwintered | version 5
export const ZCASH_V5_VERSION_GROUP_ID = 0x26a7270a;
export const ZCASH_SIGHASH_ALL = 0x01;

// ZIP 203 as changed by ZIP 218: from NU7 a wallet sets the expiry 120 blocks
// after the target height (the next block), about 50 minutes at 25 s blocks.
export const ZCASH_EXPIRY_DELTA = 120;
// Nodes refuse a transaction that expires within 3 blocks of the next block
// (zcashd TX_EXPIRING_SOON_THRESHOLD, unchanged by ZIP 218).
export const ZCASH_EXPIRING_SOON_THRESHOLD = 3;
// ZIP 203: an expiry height is at most 499999999.
const MAX_EXPIRY_HEIGHT = 499999999;

export const ZCASH_HEIGHT_UNKNOWN_MESSAGE =
  'The current Zcash block height could not be read, so the transaction was not created. Please try again later.';
export const ZCASH_UPGRADE_SOON_MESSAGE =
  'A Zcash network upgrade starts in a few blocks, so the transaction was not created. Please try again in a few minutes.';

// `userTitle`: sendFunds shows the message instead of a general error.
const refusal = message =>
  Object.assign(new Error(message), {userTitle: 'Transaction not sent'});

// --- encoding -------------------------------------------------------------

const uint32LE = n => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n, 0);
  return b;
};

const int64LE = n => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n), 0);
  return b;
};

const compactSize = n => {
  const v = BigInt(n);
  if (v < 0xfdn) {
    return Buffer.from([Number(v)]);
  }
  if (v <= 0xffffn) {
    const b = Buffer.alloc(3);
    b[0] = 0xfd;
    b.writeUInt16LE(Number(v), 1);
    return b;
  }
  if (v <= 0xffffffffn) {
    const b = Buffer.alloc(5);
    b[0] = 0xfe;
    b.writeUInt32LE(Number(v), 1);
    return b;
  }
  const b = Buffer.alloc(9);
  b[0] = 0xff;
  b.writeBigUInt64LE(v, 1);
  return b;
};

// Bytes prefixed with their CompactSize length.
export const varSlice = buf => Buffer.concat([compactSize(buf.length), buf]);

// Consensus branch ids are written big-endian (ZIP 200); transactions and
// personalizations carry them little-endian.
const branchIdLE = branchId => {
  if (!/^[0-9a-fA-F]{8}$/.test(branchId || '')) {
    throw new Error(`Invalid Zcash consensus branch ID: ${branchId}`);
  }
  return Buffer.from(branchId, 'hex').reverse();
};

const outpoint = input =>
  Buffer.concat([
    Buffer.from(input.txid, 'hex').reverse(),
    uint32LE(input.vout),
  ]);

const concatMap = (items, fn) => Buffer.concat(items.map(fn));

const encodeOutput = output =>
  Buffer.concat([int64LE(output.value), varSlice(output.script)]);

// --- ZIP 244 digests --------------------------------------------------------

// BLAKE2b-256 with a 16-byte personalization. `blakejs` is pure JS: Hermes
// has no WebAssembly, so a WASM BLAKE2b would fail on the phone.
const blake2b256 = (data, prefix, suffix) => {
  const personal = Buffer.alloc(16);
  Buffer.from(prefix, 'ascii').copy(personal, 0);
  if (suffix) {
    suffix.copy(personal, prefix.length);
  }
  return Buffer.from(blakejs.blake2b(data, null, 32, null, personal));
};
const EMPTY = Buffer.alloc(0);

const headerDigest = tx =>
  blake2b256(
    Buffer.concat([
      uint32LE(ZCASH_V5_HEADER),
      uint32LE(ZCASH_V5_VERSION_GROUP_ID),
      branchIdLE(tx.branchId),
      uint32LE(tx.lockTime),
      uint32LE(tx.expiryHeight),
    ]),
    'ZTxIdHeadersHash',
  );

const prevoutsDigest = tx =>
  blake2b256(concatMap(tx.inputs, outpoint), 'ZTxIdPrevoutHash');
const sequenceDigest = tx =>
  blake2b256(
    concatMap(tx.inputs, input => uint32LE(input.sequence)),
    'ZTxIdSequencHash',
  );
const outputsDigest = tx =>
  blake2b256(concatMap(tx.outputs, encodeOutput), 'ZTxIdOutputsHash');

// No Sapling spends/outputs and no Orchard actions: hashes of empty input.
const saplingDigest = () => blake2b256(EMPTY, 'ZTxIdSaplingHash');
const orchardDigest = () => blake2b256(EMPTY, 'ZTxIdOrchardHash');

const rootDigest = (tx, transparent) =>
  blake2b256(
    Buffer.concat([
      headerDigest(tx),
      transparent,
      saplingDigest(),
      orchardDigest(),
    ]),
    'ZcashTxHash_',
    branchIdLE(tx.branchId),
  );

// T.2: transparent_digest for the txid.
const transparentDigest = tx =>
  tx.inputs.length || tx.outputs.length
    ? blake2b256(
        Buffer.concat([
          prevoutsDigest(tx),
          sequenceDigest(tx),
          outputsDigest(tx),
        ]),
        'ZTxIdTranspaHash',
      )
    : blake2b256(EMPTY, 'ZTxIdTranspaHash');

// The transaction id as explorers and nodes show it (digest bytes reversed).
export const getZcashV5Txid = tx =>
  rootDigest(tx, transparentDigest(tx)).reverse().toString('hex');

// S.2 + signature_digest per transparent input, SIGHASH_ALL only.
// `spent[i]` = {value: bigint, script: Buffer} of the coin input i spends:
// v5 signatures commit to every spent amount and script, so a coin listed
// with the wrong value makes the signature invalid instead of moving the
// difference into the fee. The digests every input shares are worked out
// once; the returned function gives the digest of input `index`.
export const createZcashV5SignatureDigests = (tx, spent) => {
  if (!Array.isArray(spent) || spent.length !== tx.inputs.length) {
    throw new Error('Every Zcash input needs the coin it spends');
  }
  const prevouts = prevoutsDigest(tx);
  const amounts = blake2b256(
    concatMap(spent, coin => int64LE(coin.value)),
    'ZTxTrAmountsHash',
  );
  const scripts = blake2b256(
    concatMap(spent, coin => varSlice(coin.script)),
    'ZTxTrScriptsHash',
  );
  const sequences = sequenceDigest(tx);
  const outputs = outputsDigest(tx);
  return index => {
    const input = tx.inputs[index];
    const txin = blake2b256(
      Buffer.concat([
        outpoint(input),
        int64LE(spent[index].value),
        varSlice(spent[index].script),
        uint32LE(input.sequence),
      ]),
      'Zcash___TxInHash',
    );
    const transparentSig = blake2b256(
      Buffer.concat([
        Buffer.from([ZCASH_SIGHASH_ALL]),
        prevouts,
        amounts,
        scripts,
        sequences,
        outputs,
        txin,
      ]),
      'ZTxIdTranspaHash',
    );
    return rootDigest(tx, transparentSig);
  };
};

// The digest of one input. Signing every input of a transaction goes
// through createZcashV5SignatureDigests, which shares the common parts.
export const getZcashV5SignatureDigest = (tx, spent, index) =>
  createZcashV5SignatureDigests(tx, spent)(index);

// ZIP 225 encoding of a transparent-only v5 transaction.
export const serializeZcashV5Transaction = tx =>
  Buffer.concat([
    uint32LE(ZCASH_V5_HEADER),
    uint32LE(ZCASH_V5_VERSION_GROUP_ID),
    branchIdLE(tx.branchId),
    uint32LE(tx.lockTime),
    uint32LE(tx.expiryHeight),
    compactSize(tx.inputs.length),
    concatMap(tx.inputs, input =>
      Buffer.concat([
        outpoint(input),
        varSlice(input.scriptSig || EMPTY),
        uint32LE(input.sequence),
      ]),
    ),
    compactSize(tx.outputs.length),
    concatMap(tx.outputs, encodeOutput),
    compactSize(0), // nSpendsSapling
    compactSize(0), // nOutputsSapling
    compactSize(0), // nActionsOrchard
  ]);

// --- branch and expiry -----------------------------------------------------

const assertUpgradeTable = upgrades => {
  const ok =
    Array.isArray(upgrades) &&
    upgrades.length > 0 &&
    upgrades.every(
      (upgrade, i) =>
        Number.isSafeInteger(upgrade?.height) &&
        upgrade.height > 0 &&
        /^[0-9a-fA-F]{8}$/.test(upgrade?.branchId || '') &&
        (i === 0 || upgrade.height > upgrades[i - 1].height),
    );
  if (!ok) {
    throw new Error('Invalid Zcash network upgrade table');
  }
};

/**
 * Which consensus branch to sign for, and when the transaction expires.
 * `upgrades`: [{name, height, branchId}] oldest first (activation heights).
 * `tipHeight`: the current chain tip; the transaction targets the next block.
 * The expiry is 120 blocks after the next block, but never at or past the
 * next upgrade's activation height: a transaction signed for one branch is
 * invalid in the next. When that leaves too little time for nodes to accept
 * it, signing is refused.
 */
export const buildZcashSigningTarget = ({upgrades, tipHeight}) => {
  assertUpgradeTable(upgrades);
  const tip = typeof tipHeight === 'number' ? tipHeight : NaN;
  if (!Number.isSafeInteger(tip) || tip <= 0) {
    throw refusal(ZCASH_HEIGHT_UNKNOWN_MESSAGE);
  }
  const nextHeight = tip + 1;
  const current = upgrades.filter(u => u.height <= nextHeight).pop();
  // Before the first listed upgrade (NU5) a v5 transaction is not valid.
  if (!current) {
    throw refusal(ZCASH_HEIGHT_UNKNOWN_MESSAGE);
  }
  const next = upgrades.find(u => u.height > nextHeight);
  let expiryHeight = nextHeight + ZCASH_EXPIRY_DELTA;
  if (next) {
    expiryHeight = Math.min(expiryHeight, next.height - 1);
  }
  if (expiryHeight < nextHeight + ZCASH_EXPIRING_SOON_THRESHOLD) {
    throw refusal(ZCASH_UPGRADE_SOON_MESSAGE);
  }
  if (expiryHeight > MAX_EXPIRY_HEIGHT) {
    throw refusal(ZCASH_HEIGHT_UNKNOWN_MESSAGE);
  }
  return {
    nextHeight,
    expiryHeight,
    branchId: current.branchId.toLowerCase(),
    upgrade: current.name,
  };
};
