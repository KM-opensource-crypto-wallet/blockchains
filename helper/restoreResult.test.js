import {
  getMissingAddressesNote,
  getRestoreToast,
} from 'dok-wallet-blockchain-networks/helper/restoreResult';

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

  it('names an address with its own path that did not come back', () => {
    const toast = getRestoreToast({
      restored: 1,
      missingAddresses: [
        {chain_name: 'ethereum', derivePath: "m/44'/60'/7'/0/0"},
      ],
      fromLegacyBackup: true,
    });
    expect(toast).toMatchObject({
      type: 'warningToast',
      title: 'Restored in part',
      // Last: the phone cuts a message that is very long.
      message: expect.stringMatching(
        /Back up again.*m\/44'\/60'\/7'\/0\/0\)\.$/,
      ),
      // There is time to write it down.
      autoHide: false,
    });
  });
});

describe('getMissingAddressesNote', () => {
  const at = (n, extra) => ({
    chain_name: 'ethereum',
    derivePath: `m/44'/60'/${n}'/0/0`,
    ...extra,
  });
  it('names the paths, so that they can be added again', () => {
    expect(getMissingAddressesNote([])).toBe('');
    expect(getMissingAddressesNote(undefined)).toBe('');
    expect(getMissingAddressesNote([at(1)])).toBe(
      "1 address with its own path is missing. Add it again (Ethereum m/44'/60'/1'/0/0).",
    );
    expect(getMissingAddressesNote([at(1), at(2), at(3), at(4)])).toBe(
      "4 addresses with their own path are missing. Add them again (Ethereum m/44'/60'/1'/0/0, m/44'/60'/2'/0/0, m/44'/60'/3'/0/0, m/44'/60'/4'/0/0).",
    );
  });

  // The same path can be used on several networks and in several wallets.
  it('names the network and the wallet of each', () => {
    const taproot = "m/86'/0'/5'/0/0";
    expect(
      getMissingAddressesNote([
        at(1, {walletName: 'Main'}),
        at(1, {walletName: 'Savings'}),
        {
          chain_name: 'bitcoin_taproot',
          derivePath: taproot,
          walletName: 'Main',
        },
        at(2, {walletName: 'Main'}),
      ]),
    ).toBe(
      `4 addresses with their own path are missing. Add them again (Ethereum m/44'/60'/1'/0/0, m/44'/60'/2'/0/0 in Main; Ethereum m/44'/60'/1'/0/0 in Savings; Bitcoin Taproot ${taproot} in Main).`,
    );
  });

  it('says where the extra addresses are switched on again', () => {
    const extra = [
      {chain_name: 'ethereum', isExtra: true},
      {chain_name: 'tron', isExtra: true},
    ];
    const note =
      'The extra addresses are off. To see and use coins on them, switch them on under Settings, EVM, SOL & TRX Addresses.';
    expect(getMissingAddressesNote(extra)).toBe(note);
    expect(getMissingAddressesNote([...extra, at(1)])).toBe(
      `${note} 1 address with its own path is missing. Add it again (Ethereum m/44'/60'/1'/0/0).`,
    );
  });
});
