/*
 * Wallets the vault holds but the saved wallet list does not (pure).
 *
 * The wallet list and the vault are saved separately. When saving the list
 * fails (a full disk, a storage error) after a wallet was created, the vault
 * has the wallet and the list does not: the wallet seems gone after the next
 * start, and the vault write guard, which never lets a write drop a wallet's
 * keys, would refuse every later write.
 *
 * At sign-in such wallets are carried forward in every vault write (their
 * keys are never lost) and rebuilt into the list from their own phrase or
 * private key, under their original id. A wallet the user deleted leaves its
 * id in `deletedWalletIds` and is never brought back: its keys are dropped
 * from the vault instead. A wallet that had a hide code is only carried
 * forward, never rebuilt, so it does not reappear as a visible wallet.
 */

export const DELETED_WALLET_IDS_LIMIT = 50;

const hasHideCode = entry => Boolean(entry?.hideSettings?.secretCodeHash);

/**
 * {carry, rebuild, deleted}: `carry` every vault-only entry to keep in the
 * vault ({clientId: entry}), `rebuild` the ids of those to rebuild into the
 * list, `deleted` the ids whose keys go: the user deleted the wallet, or the
 * list already has a wallet with the same phrase or key (the user imported
 * it again), so the entry is a duplicate. `allWallets` is the list after
 * the secrets were put back.
 */
export const findVaultOnlyWallets = (payload, allWallets, deletedWalletIds) => {
  const wallets = Array.isArray(allWallets) ? allWallets : [];
  const listed = new Set(
    wallets.map(wallet => wallet?.clientId).filter(Boolean),
  );
  const listedSecrets = new Set(
    wallets
      .flatMap(wallet => [wallet?.phrase, wallet?.privateKey])
      .filter(secret => typeof secret === 'string' && secret),
  );
  const deletedIds = new Set(
    Array.isArray(deletedWalletIds) ? deletedWalletIds : [],
  );
  const carry = {};
  const rebuild = [];
  const deleted = [];
  for (const [id, entry] of Object.entries(payload?.wallets || {})) {
    if (listed.has(id)) {
      continue;
    }
    const isDuplicate =
      listedSecrets.has(entry?.phrase) || listedSecrets.has(entry?.privateKey);
    if (deletedIds.has(id) || isDuplicate) {
      deleted.push(id);
      continue;
    }
    carry[id] = entry;
    if (!hasHideCode(entry)) {
      rebuild.push(id);
    }
  }
  return {carry, rebuild, deleted};
};

/** The payload without the given wallets. */
export const withoutVaultWallets = (payload, ids) => {
  if (!ids?.length) {
    return payload;
  }
  const wallets = {...(payload?.wallets || {})};
  ids.forEach(id => delete wallets[id]);
  return {...payload, wallets};
};

// The chain of a private-key wallet: the chain_existing entry or coin whose
// key is the wallet's own (coin keys are `<chain_name>_<SYMBOL>`).
const chainOfPrivateKey = entry => {
  for (const [chain, value] of Object.entries(entry?.chainExisting || {})) {
    if (value?.privateKey === entry.privateKey) {
      return chain;
    }
  }
  for (const [coinKey, value] of Object.entries(entry?.coins || {})) {
    if (value?.privateKey === entry.privateKey) {
      return coinKey.slice(0, coinKey.lastIndexOf('_'));
    }
  }
  return null;
};

/**
 * What createWallet needs to rebuild a vault entry: {phrase} or
 * {privateKey, chain_name}; null when the entry has nothing to rebuild from.
 */
export const restoreItemOfVaultEntry = entry => {
  if (entry?.phrase) {
    return {phrase: entry.phrase};
  }
  const chain_name = entry?.privateKey ? chainOfPrivateKey(entry) : null;
  return chain_name ? {privateKey: entry.privateKey, chain_name} : null;
};

/** Adds a deleted wallet's id, keeping the newest DELETED_WALLET_IDS_LIMIT. */
export const rememberDeletedWalletId = (list, clientId) => {
  const ids = (Array.isArray(list) ? list : []).filter(id => id !== clientId);
  ids.push(clientId);
  return ids.slice(-DELETED_WALLET_IDS_LIMIT);
};
