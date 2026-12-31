const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;

const EXTRA_ADDRESSES_NOTE =
  'The extra addresses are off. To see and use coins on them, switch them on under Settings, EVM, SOL & TRX Addresses.';

// 'bitcoin_taproot' -> 'Bitcoin Taproot'
const getNetworkName = chain_name =>
  String(chain_name ?? '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase());

/** After a restore, where a wallet that came back has `missingAddresses`. */
export const MISSING_ADDRESSES_NOTE =
  'Some addresses are missing. Each wallet names its own on the Home page.';

/**
 * For the window on the Home page: which addresses of a wallet
 * (`missingAddresses`, from helper/ownPaths) are not back, one in each line;
 * '' when all are.
 */
export const getMissingAddressesText = missing => {
  const paths = (missing || []).filter(({isExtra}) => !isExtra);
  return [
    missing?.some(({isExtra}) => isExtra) && EXTRA_ADDRESSES_NOTE,
    paths.length &&
      [
        paths.length === 1
          ? '1 address with its own path is missing. To add it again, open the coin and choose "Custom Derivation" in its menu.'
          : `${paths.length} addresses with their own path are missing. To add them again, open the coin and choose "Custom Derivation" in its menu.`,
        ...paths.map(
          ({chain_name, derivePath}) =>
            `${getNetworkName(chain_name)} ${derivePath}`,
        ),
      ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
};

/**
 * The toast after a restore from Google Drive: what came back, and what did
 * not. `skippedCoins`: coins of a backup without a password whose address
 * could not be worked out.
 */
export const getRestoreToast = ({
  restored = 0,
  failed = 0,
  skippedCoins = 0,
  hasMissingAddresses = false,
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
  const isComplete = !failed && !skippedCoins && !hasMissingAddresses;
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
      hasMissingAddresses ? MISSING_ADDRESSES_NOTE : '',
    ]
      .filter(Boolean)
      .join(' '),
  };
};
