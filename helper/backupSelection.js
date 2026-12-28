// Says nothing about hiding: the wallet that is missing can be a hidden one.
export const BACKUP_LIST_CHANGED_MESSAGE =
  'Your list of wallets has changed, so nothing was saved. Check which wallets are selected and start the backup again.';

/** The chosen ids that are still in the list. */
export const keepListedIds = (allWallets, chosenIds) =>
  chosenIds.filter(id =>
    (allWallets || []).some(wallet => wallet.clientId === id),
  );

/**
 * The wallets chosen for a backup, with their keys. A chosen wallet can leave
 * the list while the user signs in to Google (a hidden wallet hides again when
 * the app goes to the background or the page reloads), or have lost its keys on
 * this device: then nothing is saved, instead of a backup that silently lacks
 * it.
 */
export const pickWalletsForBackup = (allWallets, chosenIds) => {
  const chosen = (allWallets || []).filter(wallet =>
    chosenIds.includes(wallet.clientId),
  );
  if (!chosen.length || chosen.length !== new Set(chosenIds).size) {
    throw new Error(BACKUP_LIST_CHANGED_MESSAGE);
  }
  const withoutKeys = chosen.find(
    wallet => !wallet.phrase && !wallet.privateKey,
  );
  if (withoutKeys) {
    throw new Error(
      `Nothing was saved, because the keys of "${withoutKeys.walletName}" are missing on this device. Take it out of the selection and start the backup again.`,
    );
  }
  return chosen;
};
