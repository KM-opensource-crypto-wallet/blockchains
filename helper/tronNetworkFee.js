/*
 * The TRX a Tron transaction burns, worked out the way the chain charges it
 * (java-tron: BandwidthProcessor, ReceiptCapsule.payEnergyBill,
 * VMActuator energy limit), and whether the account can pay it. Pure: the
 * numbers come from the node (TronChain.estimateWalletConnectFee).
 *
 * Energy (contract calls): the node's energy for the call (energy_used,
 * dynamic-energy penalty included). The contract's creator pays up to
 * (100 - userPercent)% of it from its own staked energy (capped by its
 * origin_energy_limit); the caller pays the rest, from its staked energy
 * first, then by burning TRX. The caller's whole share, staked energy
 * included, is capped by the fee limit: above it the call fails and still
 * burns what it used.
 *
 * Bandwidth: the signed transaction's bytes, from the staked or the free
 * bandwidth when either covers all of it, otherwise TRX for every byte. A
 * transfer that creates the receiver's account pays the system fee (1 TRX)
 * plus, unless staked bandwidth covers it, the account-creation fee (0.1 TRX)
 * instead; free bandwidth cannot create an account.
 *
 * Memo: a transaction with a text in it (raw_data.data) pays the chain's memo
 * fee (1 TRX) on top, outside the fee limit.
 *
 * A transaction the account cannot pay is not refused by the network: it
 * runs until the TRX is gone and burns it. So any problem here blocks it.
 */

export const TRON_FEE_PROBLEMS = {
  // The fee limit the site set is below the energy the call needs.
  FEE_LIMIT: 'fee_limit',
  // Fee plus the TRX it sends is more than the account holds.
  BALANCE: 'balance',
};

// What the chain adds to the raw data: protobuf field header, the result it
// reserves, and each signature with its header.
const PROTOBUF_EXTRA_BYTES = 3;
const MAX_RESULT_SIZE_IN_TX = 64;
const SIGNATURE_BYTES = 67;

/** Bandwidth bytes of the transaction once signed, or null. */
export const tronTxBandwidthBytes = transaction => {
  const hex = transaction?.raw_data_hex;
  if (typeof hex !== 'string' || !hex || hex.length % 2 !== 0) {
    return null;
  }
  const signatures = Array.isArray(transaction.signature)
    ? Math.max(1, transaction.signature.length)
    : 1;
  return (
    hex.length / 2 +
    PROTOBUF_EXTRA_BYTES +
    MAX_RESULT_SIZE_IN_TX +
    SIGNATURE_BYTES * signatures
  );
};

const CREATES_ACCOUNT = ['TransferContract', 'TransferAssetContract'];
export const TRON_FEE_TYPES = ['TriggerSmartContract', ...CREATES_ACCOUNT];

const count = value => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
};
const required = value =>
  value !== undefined &&
  value !== null &&
  value !== '' &&
  Number.isFinite(Number(value)) &&
  Number(value) >= 0;

/**
 * The fee of one transaction of a TRON_FEE_TYPES type, or null when a number
 * it needs is missing.
 *
 *   Fee = {feeSun, totalSun, balanceSun, feeLimitSun, activationSun, memoSun,
 *          energy: {needed, byContract, byStake, burned, priceSun},
 *          bandwidth: {bytes, burnedSun}, problem}
 *   problem: null | TRON_FEE_PROBLEMS.*
 */
export const computeTronNetworkFee = input => {
  const {type} = input || {};
  const isCall = type === 'TriggerSmartContract';
  if (
    !TRON_FEE_TYPES.includes(type) ||
    !required(input.bytes) ||
    !required(input.bandwidthPriceSun) ||
    !required(input.balanceSun) ||
    (isCall &&
      (!required(input.energyUsed) ||
        !required(input.energyPriceSun) ||
        !required(input.feeLimitSun)))
  ) {
    return null;
  }
  const bytes = count(input.bytes);
  const freeBandwidth = count(input.freeBandwidth);
  const stakedBandwidth = count(input.stakedBandwidth);
  const createsAccount = CREATES_ACCOUNT.includes(type) && !!input.newAccount;

  let activationSun = 0;
  let bandwidthBurnedSun = 0;
  if (createsAccount) {
    activationSun =
      count(input.newAccountFeeSun) +
      (stakedBandwidth >= bytes
        ? 0
        : count(input.createAccountBandwidthFeeSun));
  } else if (stakedBandwidth < bytes && freeBandwidth < bytes) {
    bandwidthBurnedSun = bytes * count(input.bandwidthPriceSun);
  }

  const energy = {
    needed: 0,
    byContract: 0,
    byStake: 0,
    burned: 0,
    priceSun: 0,
  };
  let energyBurnedSun = 0;
  let overFeeLimit = false;
  if (isCall) {
    const needed = count(input.energyUsed);
    const userPercent = Math.min(100, count(input.userPercent));
    const byContract = Math.min(
      Math.floor((needed * (100 - userPercent)) / 100),
      count(input.creatorEnergy),
    );
    const callerShare = needed - byContract;
    const byStake = Math.min(callerShare, count(input.stakedEnergy));
    const burned = callerShare - byStake;
    const price = count(input.energyPriceSun);
    energy.needed = needed;
    energy.byContract = byContract;
    energy.byStake = byStake;
    energy.burned = burned;
    energy.priceSun = price;
    energyBurnedSun = burned * price;
    overFeeLimit =
      price > 0 && callerShare > Math.floor(count(input.feeLimitSun) / price);
  }

  const memoSun = count(input.memoFeeSun);
  const feeSun = energyBurnedSun + bandwidthBurnedSun + activationSun + memoSun;
  const totalSun = feeSun + count(input.sendsSun);
  const balanceSun = count(input.balanceSun);
  return {
    feeSun,
    totalSun,
    balanceSun,
    feeLimitSun: isCall ? count(input.feeLimitSun) : null,
    activationSun,
    memoSun,
    energy,
    bandwidth: {bytes, burnedSun: bandwidthBurnedSun},
    problem: overFeeLimit
      ? TRON_FEE_PROBLEMS.FEE_LIMIT
      : totalSun > balanceSun
      ? TRON_FEE_PROBLEMS.BALANCE
      : null,
  };
};
