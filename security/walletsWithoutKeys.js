/*
 * Sign-in found wallets in the saved list that have no keys: their save was
 * lost, or another tab of the web wallet wrote an old list. The other wallets
 * must still open.
 */
import {
  selectCurrentWalletClientId,
  selectVisibleWallets,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {setCurrentWalletClientId} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {entryHasKeys} from 'dok-wallet-blockchain-networks/security/hiddenWalletVault';
import {showToast} from 'utils/toast';

/**
 * Whether sign-in may go on without `missing` (client ids): the vault has the
 * keys of other wallets, and none of these. If it has theirs, they could not
 * be put back into the list, and the next save would lose them.
 */
export const canOpenOtherWallets = (missing, payload) => {
  const keyed = Object.entries(payload?.wallets || {})
    .filter(([, entry]) => entryHasKeys(entry))
    .map(([id]) => id)
    .concat(Object.keys(payload?.sealed || {}));
  return keyed.length > 0 && !missing.some(id => keyed.includes(id));
};

/**
 * The vault entries ({clientId: entry}) that the old storage (from before the
 * vault) still has for wallets listed without keys. `oldPayload`: what
 * splitLegacyRoot reads from it. Only an entry with the phrase or the key of
 * the wallet itself, which can always be put back into the list, and never one
 * the vault has keys for. The code of a hidden wallet is the one in the vault;
 * the old one only when the wallet is still hidden and the vault has none.
 */
export const findKeysInOldStorage = ({
  missing,
  allWallets,
  payload,
  oldPayload,
}) => {
  const found = {};
  for (const id of missing) {
    const {hideSettings, ...keys} = oldPayload?.wallets?.[id] ?? {};
    const saved = payload?.wallets?.[id];
    if (
      !(keys.phrase || keys.privateKey) ||
      entryHasKeys(saved) ||
      payload?.sealed?.[id]
    ) {
      continue;
    }
    const listed = allWallets?.find(wallet => wallet?.clientId === id);
    const code = saved?.hideSettings ?? (listed?.hideSettings && hideSettings);
    found[id] = {...keys, ...(code && {hideSettings: code})};
  }
  return found;
};

/** Opens a wallet that has its keys, and names the ones without. */
export const leaveWalletsWithoutKeys = missing => (dispatch, getState) => {
  const visible = selectVisibleWallets(getState());
  const isMissing = id => missing.includes(id);
  if (isMissing(selectCurrentWalletClientId(getState()))) {
    const other = visible.find(wallet => !isMissing(wallet.clientId));
    if (other) {
      dispatch(setCurrentWalletClientId(other.clientId));
    }
  }
  // A hidden one is not named: nobody may learn of it here.
  const names = visible
    .filter(wallet => isMissing(wallet.clientId))
    .map(wallet => `"${wallet.walletName}"`);
  if (names.length) {
    showToast({
      type: 'errorToast',
      title: 'Wallet keys are missing',
      message: `The keys of ${names.join(
        ', ',
      )} are not on this device. Import the wallet again with its recovery phrase or private key.`,
      autoHide: false,
      isMessagePrivate: true,
    });
  }
};
