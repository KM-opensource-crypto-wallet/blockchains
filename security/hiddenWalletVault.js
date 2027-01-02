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
 * While a wallet is revealed its plain keys are in the vault anyway, so its
 * open wallet key is written next to them (`openKeys[clientId]`, inside the
 * vault payload, which the main password protects): after a restart the key
 * is checked against the sealed copy and reopened, and sealing keeps going.
 * The key is written only with the plain keys, so once hidden neither is.
 *
 * Fail closed: a sealed copy is never dropped because memory holds plain
 * keys it cannot re-seal, and at unlock a sealed wallet whose key cannot be
 * reopened is hidden again (its code reveals it). Pure module state; never
 * written anywhere but the vault payload.
 */
import {
  decryptHiddenWalletEntry,
  encryptHiddenWalletEntry,
  generateDek,
  unwrapDek,
  wrapDek,
} from 'dok-wallet-blockchain-networks/security/vaultCore';
import {
  base64Decode,
  base64Encode,
  zeroBytes,
} from 'dok-wallet-blockchain-networks/security/bytes';

const MAX_WRONG_CODES = 10;
const WRONG_CODES_AGE_MS = 5 * 60 * 1000;

let sealed = {};
const openKeys = new Map();
// Typed into the wallet search.
let wrongCodes = [];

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
  wrongCodes = [];
};

const isTypedOn = code => {
  const last = wrongCodes[wrongCodes.length - 1];
  return !!last && code.startsWith(last.code);
};

/** A code that is still being typed counts once. */
export const noteWrongCode = code => {
  wrongCodes = [
    ...(isTypedOn(code) ? wrongCodes.slice(0, -1) : wrongCodes),
    {code, at: Date.now()},
  ];
};

/** Whether `code` is one too many: the last one may be typed to its end. */
export const hasTooManyWrongCodes = code => {
  wrongCodes = wrongCodes.filter(
    ({at}) => Date.now() - at < WRONG_CODES_AGE_MS,
  );
  return wrongCodes.length >= MAX_WRONG_CODES && !isTypedOn(code);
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
 * `canCommit`, when given, is asked once the (slow) wrapping is done: false
 * leaves the wallet's current sealed copy and key as they are, and the call
 * resolves false. Resolves true when the new copy replaced the old one.
 */
export const sealWallet = async (clientId, entry, code, {canCommit} = {}) => {
  const walletKey = generateDek();
  const wrap = await wrapDek(walletKey, code);
  const blob = await encryptHiddenWalletEntry(walletKey, entry);
  if (canCommit && !canCommit()) {
    zeroBytes(walletKey);
    return false;
  }
  closeKey(clientId);
  sealed[clientId] = {wrap, blob};
  openKeys.set(clientId, walletKey);
  return true;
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

/**
 * Re-seals the latest entry of a revealed wallet (its key is open). An entry
 * without keys (they already left memory) never replaces a sealed copy, and
 * a copy made while the wallet was closed or got a new code is dropped.
 */
export const resealWallet = async (clientId, entry) => {
  const walletKey = openKeys.get(clientId);
  if (!walletKey || !sealed[clientId] || !entryHasKeys(entry)) {
    return false;
  }
  const blob = await encryptHiddenWalletEntry(walletKey, entry);
  if (openKeys.get(clientId) !== walletKey) {
    return false;
  }
  sealed[clientId] = {...sealed[clientId], blob};
  return true;
};

/** Hidden again: the wallet key leaves memory. */
export const closeWallet = clientId => closeKey(clientId);

/** No longer a hidden wallet (hiding removed, or the wallet deleted). */
export const forgetWallet = clientId => {
  closeKey(clientId);
  delete sealed[clientId];
};

const sameCopy = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Web, several tabs: sealed copies another tab wrote since this tab last saw
 * the vault (`previous`: what it held then) are kept in this tab's writes
 * too. Without `previous`, the ones this tab does not have. A wallet open in
 * this tab keeps this tab's copy.
 */
export const adoptSealedWallets = (stored, previous) => {
  if (!isPlainObject(stored?.sealed)) {
    return;
  }
  for (const [clientId, entry] of Object.entries(stored.sealed)) {
    const isNew = previous
      ? !sameCopy(entry, previous.sealed?.[clientId])
      : !sealed[clientId];
    if (isNew && !openKeys.has(clientId) && entry?.wrap && entry?.blob) {
      sealed[clientId] = entry;
    }
  }
};

/** This tab would write back exactly the sealed copy the vault holds. */
export const holdsStoredCopy = (clientId, stored) =>
  Boolean(sealed[clientId]) &&
  !openKeys.has(clientId) &&
  sameCopy(sealed[clientId], stored?.sealed?.[clientId]);

/**
 * Before each vault write: re-seal revealed wallets from their latest plain
 * entry and add the sealed map, plus the open key of each wallet whose plain
 * keys are written (see the top of this file). A plain entry with keys and
 * no open key keeps its sealed copy: memory drops such keys when the wallet
 * hides, and unlock hides such a wallet again. `payload` is not changed; the
 * result is a new payload.
 */
export const applyHiddenWalletsToPayload = async payload => {
  const wallets = {...(payload?.wallets || {})};
  const written = {};
  for (const clientId of Object.keys(sealed)) {
    const plain = wallets[clientId];
    if (!entryHasKeys(plain) || !openKeys.has(clientId)) {
      continue;
    }
    const resealed = await resealWallet(clientId, plain);
    const walletKey = openKeys.get(clientId);
    if (resealed && walletKey) {
      written[clientId] = base64Encode(walletKey);
    }
  }
  const out = {...payload, wallets};
  delete out.sealed;
  delete out.openKeys;
  if (Object.keys(sealed).length) {
    out.sealed = {...sealed};
  }
  if (Object.keys(written).length) {
    out.openKeys = written;
  }
  return out;
};

// The stored open key of a revealed wallet, if it really opens its sealed
// copy (AES-GCM fails on any other key).
const reopenKey = async (clientId, stored) => {
  if (typeof stored !== 'string' || !sealed[clientId]) {
    return false;
  }
  let walletKey;
  try {
    walletKey = base64Decode(stored);
    await decryptHiddenWalletEntry(walletKey, sealed[clientId].blob);
  } catch (error) {
    if (walletKey) {
      zeroBytes(walletKey);
    }
    return false;
  }
  closeKey(clientId);
  openKeys.set(clientId, walletKey);
  return true;
};

/**
 * At unlock, after loadSealedWallets: what goes back into memory.
 *  - a revealed wallet whose stored open key opens its sealed copy: its
 *    keys, and its key is open again;
 *  - a wallet whose hiding was removed (neither the saved list nor its plain
 *    entry has a code any more): its plain keys; the sealed copy goes;
 *  - any other sealed wallet: only its code's check values. `relock` lists
 *    the ones shown as revealed: the caller hides them again.
 *  - `rehide` lists the ones the saved list shows as not hidden at all while
 *    the vault has their code (another tab, or a lost save of the list, kept
 *    the list from before the hiding), with the code's check values: the
 *    caller hides them with those (setWalletHideSettings).
 * `payload` is not changed.
 */
export const prepareHiddenWalletsForUnlock = async (payload, allWallets) => {
  const byId = new Map(
    (Array.isArray(allWallets) ? allWallets : [])
      .filter(wallet => wallet?.clientId)
      .map(wallet => [wallet.clientId, wallet]),
  );
  const wallets = {...(payload?.wallets || {})};
  const relock = [];
  const rehide = [];
  for (const clientId of Object.keys(sealed)) {
    const wallet = byId.get(clientId);
    const plain = wallets[clientId];
    const hasCode = Boolean(
      plain?.hideSettings?.secretCodeHash && plain.hideSettings.secretCodeSalt,
    );
    if (wallet && !wallet.hideSettings && entryHasKeys(plain) && !hasCode) {
      forgetWallet(clientId);
      continue;
    }
    const revealed = Boolean(
      wallet?.hideSettings && !wallet.hideSettings.isHidden,
    );
    if (
      revealed &&
      entryHasKeys(plain) &&
      (await reopenKey(clientId, payload?.openKeys?.[clientId]))
    ) {
      continue;
    }
    if (plain) {
      // The code's check values stay: they are what reveals the wallet.
      const {hideSettings} = plain;
      wallets[clientId] = hideSettings ? {hideSettings} : {};
    }
    if (revealed) {
      relock.push(clientId);
    }
    if (wallet && !wallet.hideSettings && hasCode) {
      rehide.push({clientId, ...plain.hideSettings});
    }
  }
  const out = {...payload, wallets};
  delete out.openKeys;
  return {payload: out, relock, rehide};
};
