import {getRestoreToast} from 'dok-wallet-blockchain-networks/helper/restoreResult';

describe('getRestoreToast', () => {
  it('says "complete" only when everything came back', () => {
    expect(getRestoreToast({restored: 2})).toEqual({
      type: 'successToast',
      title: 'Restore Complete',
      message: 'Restored 2 wallets.',
    });
    expect(getRestoreToast({restored: 1}).message).toBe('Restored 1 wallet.');
  });

  it('counts the wallets that did not come back', () => {
    expect(getRestoreToast({restored: 1, failed: 2})).toEqual({
      type: 'warningToast',
      title: 'Restored in part',
      message: 'Restored 1 of 3 wallets.',
    });
  });

  it('is an error when nothing came back', () => {
    expect(getRestoreToast({failed: 1})).toMatchObject({
      type: 'errorToast',
      title: 'Restore Failed',
      message: expect.stringContaining('1 wallet could not be restored'),
    });
    expect(getRestoreToast({failed: 2}).message).toContain('for them');
  });

  it('counts the coins that were left out', () => {
    const toast = getRestoreToast({
      restored: 1,
      skippedCoins: 1,
      fromLegacyBackup: true,
    });
    expect(toast.type).toBe('warningToast');
    expect(toast.message).toContain('1 coin could not be added.');
    expect(toast.message).toContain('Back up again');
  });
});
