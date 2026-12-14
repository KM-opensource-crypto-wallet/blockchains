/**
 * Hidden wallets: their keys sealed under a wallet key that only the
 * wallet's code opens.
 *
 *   npx jest dok-wallet-blockchain-networks/security/hiddenWalletVault.test.js
 */
jest.mock('dok-wallet-blockchain-networks/security/vaultCore', () => {
  const actual = jest.requireActual(
    'dok-wallet-blockchain-networks/security/vaultCore',
  );
  return {
    ...actual,
    wrapDek: (dek, password, options = {}) =>
      actual.wrapDek(dek, password, {iterations: 1000, ...options}),
  };
});

import {VAULT_ERROR_CODES} from 'dok-wallet-blockchain-networks/security/errors';
import {
  applyHiddenWalletsToPayload,
  closeWallet,
  entryHasKeys,
  forgetWallet,
  isWalletKeyOpen,
  isWalletSealed,
  loadSealedWallets,
  openWallet,
  resetHiddenWalletVault,
  rewrapWallet,
  sealWallet,
  withoutSealedHiddenWallets,
} from 'dok-wallet-blockchain-networks/security/hiddenWalletVault';

const ENTRY = {phrase: 'abandon '.repeat(11) + 'about', coins: {}};
const NEWER = {
  ...ENTRY,
  coins: {ethereum_ETH: {privateKey: '0x' + '1'.repeat(64)}},
};

describe('hiddenWalletVault', () => {
  beforeEach(() => resetHiddenWalletVault());

  it('seals with the code, keeps the key open, and only the code opens it again', async () => {
    await sealWallet('w', ENTRY, '1234');
    expect(isWalletSealed('w')).toBe(true);
    expect(isWalletKeyOpen('w')).toBe(true);

    closeWallet('w');
    expect(isWalletKeyOpen('w')).toBe(false);
    await expect(openWallet('w', '0000')).rejects.toMatchObject({
      code: VAULT_ERROR_CODES.INVALID_PASSWORD,
    });
    expect(isWalletKeyOpen('w')).toBe(false);
    await expect(openWallet('w', '1234')).resolves.toEqual(ENTRY);
    expect(isWalletKeyOpen('w')).toBe(true);
  });

  it('a hidden wallet has no keys in the payload, only its sealed copy', async () => {
    await sealWallet('w', ENTRY, '1234');
    closeWallet('w');
    const out = await applyHiddenWalletsToPayload({
      v: 1,
      wallets: {w: {}, other: {phrase: 'x'}},
    });
    expect(out.wallets.w).toEqual({});
    expect(Object.keys(out.sealed)).toEqual(['w']);
    expect(JSON.stringify(out.sealed)).not.toContain('abandon');
  });

  it('a revealed wallet is re-sealed on every write, so hiding needs no code', async () => {
    await sealWallet('w', ENTRY, '1234');
    // New keys while revealed, then a vault write.
    const out = await applyHiddenWalletsToPayload({v: 1, wallets: {w: NEWER}});
    expect(out.wallets.w).toEqual(NEWER);
    closeWallet('w');
    loadSealedWallets(out);
    await expect(openWallet('w', '1234')).resolves.toEqual(NEWER);
  });

  it('drops a sealed copy that could go stale (plain keys, no open key)', async () => {
    await sealWallet('w', ENTRY, '1234');
    closeWallet('w');
    const out = await applyHiddenWalletsToPayload({v: 1, wallets: {w: NEWER}});
    expect(out.sealed).toBeUndefined();
    expect(out.wallets.w).toEqual(NEWER);
    expect(isWalletSealed('w')).toBe(false);
  });

  it('a new code opens it, the old one no longer does', async () => {
    await sealWallet('w', ENTRY, '1234');
    await expect(rewrapWallet('w', '9999')).resolves.toBe(true);
    closeWallet('w');
    await expect(openWallet('w', '1234')).rejects.toMatchObject({
      code: VAULT_ERROR_CODES.INVALID_PASSWORD,
    });
    await expect(openWallet('w', '9999')).resolves.toEqual(ENTRY);
  });

  it('at unlock, a hidden sealed wallet gets nothing back, a revealed one does', () => {
    const payload = {
      v: 1,
      wallets: {
        hidden: {...ENTRY, hideSettings: {secretCodeHash: 'h'}},
        shown: ENTRY,
        plain: ENTRY,
      },
      sealed: {hidden: {wrap: {}, blob: {}}, shown: {wrap: {}, blob: {}}},
    };
    const out = withoutSealedHiddenWallets(payload, [
      {clientId: 'hidden', hideSettings: {isHidden: true}},
      {clientId: 'shown', hideSettings: {isHidden: false}},
      {clientId: 'plain', hideSettings: {isHidden: true}},
    ]);
    expect(out.wallets.hidden).toEqual({hideSettings: {secretCodeHash: 'h'}});
    expect(out.wallets.shown).toEqual(ENTRY);
    expect(out.wallets.plain).toEqual(ENTRY);
  });

  it('forgets a wallet that is no longer hidden, and nothing is open after a reset', async () => {
    await sealWallet('w', ENTRY, '1234');
    forgetWallet('w');
    expect(isWalletSealed('w')).toBe(false);
    expect(isWalletKeyOpen('w')).toBe(false);
    await sealWallet('v', ENTRY, '1234');
    resetHiddenWalletVault();
    expect(isWalletSealed('v')).toBe(false);
    await expect(openWallet('v', '1234')).resolves.toBeNull();
  });

  it('knows which entries carry keys', () => {
    expect(entryHasKeys(ENTRY)).toBe(true);
    expect(entryHasKeys({coins: {a: {privateKey: 'k'}}})).toBe(true);
    expect(entryHasKeys({hideSettings: {secretCodeHash: 'h'}})).toBe(false);
    expect(entryHasKeys(undefined)).toBe(false);
  });
});
