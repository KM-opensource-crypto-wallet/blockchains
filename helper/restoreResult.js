const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;

const EXTRA_ADDRESSES_NOTE =
  'The extra addresses are off. To see and use coins on them, switch them on under Settings, EVM, SOL & TRX Addresses.';

// 'bitcoin_taproot' -> 'Bitcoin Taproot'
const getNetworkName = chain_name =>
  String(chain_name ?? '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase());

// 'Ethereum m/1, m/2 in Savings; Solana m/3 in Savings'
const namePaths = missing => {
  const groups = new Map();
  missing.forEach(({chain_name, derivePath, walletName}) => {
    const key = JSON.stringify([chain_name, walletName]);
    const group = groups.get(key) ?? {chain_name, walletName, paths: []};
    group.paths.push(derivePath);
    groups.set(key, group);
  });
  return [...groups.values()]
    .map(({chain_name, walletName, paths}) =>
      [
        getNetworkName(chain_name),
        paths.join(', '),
        walletName && `in ${walletName}`,
      ]
        .filter(Boolean)
        .join(' '),
    )
    .join('; ');
};

const getMissingPathsNote = paths => {
  if (!paths.length) {
    return '';
  }
  const named = namePaths(paths);
  return paths.length === 1
    ? `1 address with its own path is missing. Add it again (${named}).`
    : `${paths.length} addresses with their own path are missing. Add them again (${named}).`;
};

/**
 * For the user: which addresses (`missing`, from helper/ownPaths, with the
 * `walletName` of each) are not back; '' when all are. Nothing else names the
 * paths, so show it with `autoHide: false`, and last: the phone cuts a message
 * that is very long.
 */
export const getMissingAddressesNote = missing =>
  [
    missing?.some(({isExtra}) => isExtra) && EXTRA_ADDRESSES_NOTE,
    getMissingPathsNote((missing || []).filter(({isExtra}) => !isExtra)),
  ]
    .filter(Boolean)
    .join(' ');

/**
 * The toast after a restore from Google Drive: what came back, and what did
 * not. `skippedCoins`: coins of a backup without a password whose address
 * could not be worked out. `missingAddresses`: see getMissingAddressesNote.
 */
export const getRestoreToast = ({
  restored = 0,
  failed = 0,
  skippedCoins = 0,
  missingAddresses = [],
  fromLegacyBackup = false,
}) => {
  if (!restored) {
    return {
      type: 'errorToast',
      title: 'Restore Failed',
      message: `${count(
        failed,
        'wallet',
      )} could not be restored: the backup has no usable phrase or key for ${
        failed === 1 ? 'it' : 'them'
      }.`,
    };
  }
  const missingNote = getMissingAddressesNote(missingAddresses);
  const isComplete = !failed && !skippedCoins && !missingNote;
  return {
    type: isComplete ? 'successToast' : 'warningToast',
    title: isComplete ? 'Restore Complete' : 'Restored in part',
    message: [
      failed
        ? `Restored ${restored} of ${count(restored + failed, 'wallet')}.`
        : `Restored ${count(restored, 'wallet')}.`,
      skippedCoins
        ? `${count(
            skippedCoins,
            'coin',
          )} could not be added. Your funds are safe: add missing coins under Manage Coins.`
        : '',
      fromLegacyBackup
        ? 'Back up again to protect your backup with a password.'
        : '',
      missingNote,
    ]
      .filter(Boolean)
      .join(' '),
    ...(missingNote && {autoHide: false}),
  };
};
