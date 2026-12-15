/*
 * The Advanced sheet of a WalletConnect EVM transaction (both apps): the
 * presets it offers, and the user's input (gwei, nonce, gas limit) turned
 * into fee overrides checked by validateWalletConnectFeeOverrides, the same
 * check the walletConnect thunk runs before signing. Pure; display and
 * input only, the thunk decides what is signed.
 *
 *   settings = {feesType: 'site' | 'recommended' | 'custom',
 *               maxFee, priorityFee (gwei text), nonce, gasLimit (text)}
 *   defaults = fetchEvmWalletConnectFeeDefaults() ({gasLimit, gasPrice,
 *              maxFeePerGas, maxPriorityFeePerGas, nonce} or null)
 */
import BigNumber from 'bignumber.js';
import {isEvmFeeSetBySite} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {
  applyWalletConnectFeeOverrides,
  validateWalletConnectFeeOverrides,
} from 'dok-wallet-blockchain-networks/helper/walletConnectFeeOverrides';

const GWEI = new BigNumber(1e9);
// A custom price this many times the network's is marked on the fee card.
const HIGH_FEE_MULTIPLE = 3n;

const toBigInt = value => {
  try {
    return value == null || value === '' ? null : BigInt(value);
  } catch (e) {
    return null;
  }
};

const toGwei = wei =>
  new BigNumber(wei.toString())
    .dividedBy(GWEI)
    .toFixed(9)
    .replace(/\.?0+$/, '');

// The gwei text the user typed as wei, or null when it is not a whole number
// of wei.
const gweiToWei = text => {
  const value = new BigNumber(String(text).trim()).multipliedBy(GWEI);
  return value.isFinite() && value.gte(0) && value.isInteger()
    ? BigInt(value.toFixed(0))
    : null;
};

/**
 * 'legacy' | 'eip1559': the fee family of the transaction; when the site set
 * none, what the network uses (the sheet's Gas Price vs Max Fee + tip).
 */
export const getWalletConnectFeeFamily = (tx, defaults) => {
  if (tx?.type === 0 || tx?.type === 1) {
    return 'legacy';
  }
  if (tx?.type === 2 || tx?.maxFeePerGas != null) {
    return 'eip1559';
  }
  if (tx?.gasPrice != null) {
    return 'legacy';
  }
  if (tx?.maxPriorityFeePerGas != null) {
    return 'eip1559';
  }
  return defaults?.maxFeePerGas != null ? 'eip1559' : 'legacy';
};

// What the network charges now: the higher of gas price and max fee, as on
// the Transfer screen.
const recommendedWeiOf = defaults => {
  const gasPrice = toBigInt(defaults?.gasPrice);
  const maxFee = toBigInt(defaults?.maxFeePerGas);
  if (gasPrice == null) {
    return maxFee;
  }
  return maxFee != null && maxFee > gasPrice ? maxFee : gasPrice;
};

/** [{title: 'Site' | 'Recommended', gasPrice: gwei text}] for the sheet. */
export const buildWalletConnectFeePresets = ({tx, defaults}) => {
  const presets = [];
  const site = toBigInt(tx?.gasPrice ?? tx?.maxFeePerGas);
  if (site != null) {
    presets.push({title: 'Site', gasPrice: toGwei(site)});
  }
  const recommended = recommendedWeiOf(defaults);
  if (recommended != null) {
    presets.push({title: 'Recommended', gasPrice: toGwei(recommended)});
  }
  return presets;
};

const ERRORS = {
  gasPrice: 'Gas price is not valid',
  maxFeePerGas: 'Max fee is not valid',
  maxPriorityFeePerGas: 'Priority fee is not valid',
  gasLimit: 'Gas limit must be between 21,000 and 30,000,000',
  nonce: 'Nonce is not valid',
};
const refuse = error => ({
  overrides: null,
  error,
  maxFeeWei: null,
  high: false,
  changed: false,
});

/**
 * {overrides, error, maxFeeWei, high, changed}:
 *   overrides – checked hex overrides for the approval ({} = none), or null
 *               when the input is not valid (`error` says why);
 *   maxFeeWei – gas limit × price after the change (BigInt), or null;
 *   high      – a custom price at least 3× the network's;
 *   changed   – something differs from the dApp's request.
 */
export const checkWalletConnectFeeSettings = ({tx, defaults, settings}) => {
  const family = getWalletConnectFeeFamily(tx, defaults);
  const priceField = family === 'legacy' ? 'gasPrice' : 'maxFeePerGas';
  const recommended = recommendedWeiOf(defaults);
  const raw = {};

  if (settings?.feesType === 'custom') {
    if (String(settings.maxFee ?? '').trim() === '') {
      return refuse(
        family === 'legacy' ? 'Enter a gas price' : 'Enter a max fee',
      );
    }
    const price = gweiToWei(settings.maxFee);
    if (price == null) {
      return refuse(ERRORS[priceField]);
    }
    raw[priceField] = price.toString();
    if (family === 'eip1559' && String(settings.priorityFee ?? '').trim()) {
      const tip = gweiToWei(settings.priorityFee);
      if (tip == null) {
        return refuse(ERRORS.maxPriorityFeePerGas);
      }
      raw.maxPriorityFeePerGas = tip.toString();
    }
  } else if (
    settings?.feesType === 'recommended' &&
    isEvmFeeSetBySite(tx) &&
    recommended != null
  ) {
    raw[priceField] = recommended.toString();
    const tip = toBigInt(defaults?.maxPriorityFeePerGas);
    if (family === 'eip1559' && tip != null) {
      raw.maxPriorityFeePerGas = (
        tip > recommended ? recommended : tip
      ).toString();
    }
  }
  for (const field of ['nonce', 'gasLimit']) {
    const text = String(settings?.[field] ?? '').trim();
    if (text) {
      if (!/^\d+$/.test(text)) {
        return refuse(ERRORS[field]);
      }
      raw[field] = text;
    }
  }

  let overrides;
  try {
    overrides = validateWalletConnectFeeOverrides(raw, tx);
  } catch (e) {
    return refuse(
      e?.field === 'maxPriorityFeePerGas' && /above/.test(String(e?.message))
        ? 'Priority fee cannot be higher than max fee'
        : ERRORS[e?.field] || 'Fee settings not valid',
    );
  }

  const applied = applyWalletConnectFeeOverrides(tx, overrides);
  const limit = toBigInt(applied.gasLimit) ?? toBigInt(defaults?.gasLimit);
  const price =
    toBigInt(applied.gasPrice ?? applied.maxFeePerGas) ?? recommended;
  const customPrice =
    settings?.feesType === 'custom' ? toBigInt(overrides[priceField]) : null;
  return {
    overrides,
    error: null,
    maxFeeWei: limit != null && price != null ? limit * price : null,
    high:
      customPrice != null &&
      recommended != null &&
      recommended > 0n &&
      customPrice >= recommended * HIGH_FEE_MULTIPLE,
    changed: Object.keys(overrides).length > 0,
  };
};
