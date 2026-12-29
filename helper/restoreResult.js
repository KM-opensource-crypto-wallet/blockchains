const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;

/**
 * The toast after a restore from Google Drive: what came back, and what did
 * not. `skippedCoins`: coins of a backup without a password whose address
 * could not be worked out.
 */
export const getRestoreToast = ({
  restored = 0,
  failed = 0,
  skippedCoins = 0,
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
  const isComplete = !failed && !skippedCoins;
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
    ]
      .filter(Boolean)
      .join(' '),
  };
};
