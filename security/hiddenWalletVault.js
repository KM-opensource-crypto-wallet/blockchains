/*
 * Hidden wallets: their keys locked with the wallet's own code.
 *
 * A hidden wallet's vault entry (phrase, keys) is sealed with a random
 * wallet key, and that wallet key is wrapped with the wallet's code (the
 * same PBKDF2 600k + AES-GCM envelope as the vault's own key). Both live in
 * the vault payload under `sealed[clientId] = {wrap, blob}`:
 *
 *  - hidden: the keys are only in `sealed`; nothing in memory can sign;
 *  - revealed with the code: the wallet key is opened and kept in memory
 *    (`openKeys`) so every vault write re-seals the latest keys, and hiding
 *    again needs no code;
 *  - a wallet hidden before this existed keeps its plain entry until it is
 *    revealed with its code once (only the user knows the code).
 *
 * Every step keeps either the plain entry or a sealed entry as fresh as it:
 * a sealed entry is only trusted while it was re-sealed in the same write as
 * any plain entry next to it; a write that holds plain keys it could not
 * re-seal (no wallet key open) drops the sealed copy instead of letting it
 * go stale. Pure module state; never written anywhere but the vault payload.
 */
import {
  decryptHiddenWalletEntry,
  encryptHiddenWalletEntry,
  generateDek,
  unwrapDek,
  wrapDek,
} from 'dok-wallet-blockchain-networks/security/vaultCore';
import {zeroBytes} from 'dok-wallet-blockchain-networks/security/bytes';

let sealed = {};
const openKeys = new Map();

const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const hasValue = value => value !== undefined && value !== null && value !== '';

/** Whether a vault entry carries key material (the payload's own rule). */
export const entryHasKeys = entry =>
  hasValue(entry?.phrase) ||
  hasValue(entry?.privateKey) ||
  Object.values(entry?.coins || {}).some(
    coin => hasValue(coin?.privateKey) || hasValue(coin?.extendedPrivateKey),
  ) ||
  Object.values(entry?.chainExisting || {}).some(
    value => hasValue(value?.privateKey) || hasValue(value?.extendedPrivateKey),
  ) ||
  Object.values(entry?.deriveKeys || {}).some(
    family => family && Object.keys(family).length > 0,
  );

const closeKey = clientId => {
  const key = openKeys.get(clientId);
  if (key) {
    zeroBytes(key);
    openKeys.delete(clientId);
  }
};

/** Forget everything (lock, log out, wallet reset). */
export const resetHiddenWalletVault = () => {
  for (const clientId of [...openKeys.keys()]) {
    closeKey(clientId);
  }
  sealed = {};
};

/** At unlock: the sealed entries the vault holds. */
export const loadSealedWallets = payload => {
  resetHiddenWalletVault();
  sealed = isPlainObject(payload?.sealed) ? {...payload.sealed} : {};
};

export const isWalletSealed = clientId => Boolean(sealed[clientId]);
export const isWalletKeyOpen = clientId => openKeys.has(clientId);
export const getSealedWalletIds = () => Object.keys(sealed);

/**
 * Seals `entry` (the wallet's vault entry) under a new wallet key wrapped
 * with `code`. The key stays open: the wallet is still on screen.
 */
export const sealWallet = async (clientId, entry, code) => {
  const walletKey = generateDek();
  const wrap = await wrapDek(walletKey, code);
  const blob = await encryptHiddenWalletEntry(walletKey, entry);
  closeKey(clientId);
  sealed[clientId] = {wrap, blob};
  openKeys.set(clientId, walletKey);
};

/**
 * Opens a sealed wallet with its code and returns its vault entry; the key
 * stays open while the wallet is revealed. Null when the wallet is not
 * sealed. A wrong code throws the vault's INVALID_PASSWORD error.
 */
export const openWallet = async (clientId, code) => {
  const entry = sealed[clientId];
  if (!entry) {
    return null;
  }
  const walletKey = await unwrapDek(entry.wrap, code);
  try {
    const plain = await decryptHiddenWalletEntry(walletKey, entry.blob);
    closeKey(clientId);
    openKeys.set(clientId, walletKey);
    return plain;
  } catch (error) {
    zeroBytes(walletKey);
    throw error;
  }
};

/** A new code for a revealed wallet: the open wallet key is wrapped again. */
export const rewrapWallet = async (clientId, code) => {
  const walletKey = openKeys.get(clientId);
  if (!walletKey || !sealed[clientId]) {
    return false;
  }
  sealed[clientId] = {
    ...sealed[clientId],
    wrap: await wrapDek(walletKey, code),
  };
  return true;
};

/** Re-seals the latest entry of a revealed wallet (its key is open). */
export const resealWallet = async (clientId, entry) => {
  const walletKey = openKeys.get(clientId);
  if (!walletKey || !sealed[clientId]) {
    return false;
  }
  sealed[clientId] = {
    ...sealed[clientId],
    blob: await encryptHiddenWalletEntry(walletKey, entry),
  };
  return true;
};

/** Hidden again: the wallet key leaves memory. */
export const closeWallet = clientId => closeKey(clientId);

/** No longer a hidden wallet (hiding removed, or the wallet deleted). */
export const forgetWallet = clientId => {
  closeKey(clientId);
  delete sealed[clientId];
};

/**
 * Before each vault write: re-seal revealed wallets from their latest plain
 * entry, keep only the sealed copy of hidden ones, and add the sealed map.
 * A plain entry with keys that cannot be re-sealed (no open key) means the
 * sealed copy may be older: it is dropped and the plain entry is kept.
 * `payload` is not changed; the result is a new payload.
 */
export const applyHiddenWalletsToPayload = async payload => {
  const wallets = {...(payload?.wallets || {})};
  for (const clientId of Object.keys(sealed)) {
    const plain = wallets[clientId];
    if (!entryHasKeys(plain)) {
      continue;
    }
    if (openKeys.has(clientId)) {
      await resealWallet(clientId, plain);
    } else {
      delete sealed[clientId];
    }
  }
  const out = {...payload, wallets};
  if (Object.keys(sealed).length) {
    out.sealed = {...sealed};
  } else {
    delete out.sealed;
  }
  return out;
};

/**
 * At unlock: the payload to put back into memory. A hidden wallet with a
 * sealed entry gets nothing (its keys stay sealed), also when the vault
 * still has its plain entry from a write made while it was revealed: that
 * write re-sealed the same keys.
 */
export const withoutSealedHiddenWallets = (payload, allWallets) => {
  const hidden = new Set(
    (Array.isArray(allWallets) ? allWallets : [])
      .filter(wallet => wallet?.hideSettings?.isHidden)
      .map(wallet => wallet.clientId),
  );
  const wallets = {...(payload?.wallets || {})};
  for (const clientId of Object.keys(payload?.sealed || {})) {
    if (hidden.has(clientId) && wallets[clientId]) {
      // The code's check values stay: they are what reveals the wallet.
      const {hideSettings} = wallets[clientId];
      wallets[clientId] = hideSettings ? {hideSettings} : {};
    }
  }
  return {...payload, wallets};
};
