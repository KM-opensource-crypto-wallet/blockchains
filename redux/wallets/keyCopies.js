/*
 * The swap form and an open payment hold a copy of the wallet or coin that
 * pays, keys included. When a wallet's keys leave the wallet list, its copies
 * must go too. By action type: walletsSlice imports some of these slices.
 */
const ALL_WALLETS_ACTIONS = Object.freeze([
  'wallets/clearWalletSecrets',
  'wallets/resetWallet',
]);

/** True when the keys of every wallet leave memory (lock, log out, reset). */
export const clearsKeysOfAllWallets = action =>
  ALL_WALLETS_ACTIONS.includes(action?.type) ||
  (action?.type === 'wallets/createWallet/fulfilled' &&
    !!action.payload?.replace);

/** True when the keys of some wallets leave memory (hidden or deleted). */
export const clearsKeysOfSomeWallets = action =>
  action?.type === 'wallets/clearWalletKeys' ||
  action?.type === 'wallets/deleteWallet';

/**
 * The wallet whose scan found coins that nobody added yet, or null. These coins
 * hold keys and go with them, so that scan must not count as today's.
 */
export const getUnaddedScanWalletId = ({coinSync}) =>
  coinSync?.coinsWithBalance?.length && !coinSync.isCancelled
    ? coinSync.syncingWalletClientId || null
    : null;

/** The ids of these wallets. */
export const getClearedWalletIds = action =>
  action?.type === 'wallets/deleteWallet'
    ? [action.payload]
    : action?.payload?.clientIds || [];
