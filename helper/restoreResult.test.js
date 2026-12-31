import {
  getMissingAddressesText,
  getRestoreToast,
  MISSING_ADDRESSES_NOTE,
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

  // The message can be replaced by the next one, and is cut when it is long.
  it('says that addresses are missing, and where they are named', () => {
    const toast = getRestoreToast({restored: 1, hasMissingAddresses: true});
    expect(toast).toEqual({
      type: 'warningToast',
      title: 'Restored in part',
      message: `Restored 1 wallet. ${MISSING_ADDRESSES_NOTE}`,
    });
  });
});

describe('getMissingAddressesText', () => {
  const at = (n, extra) => ({
    chain_name: 'ethereum',
    derivePath: `m/44'/60'/${n}'/0/0`,
    ...extra,
  });
  it('is empty when nothing is missing', () => {
    expect(getMissingAddressesText([])).toBe('');
    expect(getMissingAddressesText(undefined)).toBe('');
  });

  it('names every address with its network, one in each line', () => {
    expect(getMissingAddressesText([at(1)])).toBe(
      '1 address with its own path is missing. To add it again, open the coin and choose "Custom Derivation" in its menu.' +
        "\nEthereum m/44'/60'/1'/0/0",
    );
    const many = Array.from({length: 30}, (_, i) => at(i));
    const lines = getMissingAddressesText([
      ...many,
      // The same path can be used on several networks.
      at(1, {chain_name: 'bitcoin_taproot'}),
    ]).split('\n');
    expect(lines[0]).toMatch(/^31 addresses with their own path are missing\./);
    expect(lines.slice(1)).toEqual([
      ...many.map(({derivePath}) => `Ethereum ${derivePath}`),
      "Bitcoin Taproot m/44'/60'/1'/0/0",
    ]);
  });

  it('says where the extra addresses are switched on again', () => {
    const extra = [
      {chain_name: 'ethereum', isExtra: true},
      {chain_name: 'tron', isExtra: true},
    ];
    const note =
      'The extra addresses are off. To see and use coins on them, switch them on under Settings, EVM, SOL & TRX Addresses.';
    expect(getMissingAddressesText(extra)).toBe(note);
    expect(getMissingAddressesText([...extra, at(1)])).toBe(
      `${note}\n\n${getMissingAddressesText([at(1)])}`,
    );
  });
});
