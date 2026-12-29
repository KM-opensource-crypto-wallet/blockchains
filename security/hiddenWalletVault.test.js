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
  resealWallet,
  resetHiddenWalletVault,
  rewrapWallet,
  adoptSealedWallets,
  prepareHiddenWalletsForUnlock,
  sealWallet,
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

  it('never drops a sealed copy for plain keys it cannot re-seal', async () => {
    await sealWallet('w', ENTRY, '1234');
    closeWallet('w');
    const out = await applyHiddenWalletsToPayload({v: 1, wallets: {w: NEWER}});
    expect(Object.keys(out.sealed)).toEqual(['w']);
    expect(out.openKeys).toBeUndefined();
    expect(isWalletSealed('w')).toBe(true);
  });

  it('writes the open key only next to the plain keys of a revealed wallet', async () => {
    await sealWallet('w', ENTRY, '1234');
    const revealed = await applyHiddenWalletsToPayload({
      v: 1,
      wallets: {w: NEWER},
    });
    expect(typeof revealed.openKeys.w).toBe('string');
    // Hidden again: memory has no keys for it, so the key is not written.
    const hidden = await applyHiddenWalletsToPayload({v: 1, wallets: {w: {}}});
    expect(hidden.openKeys).toBeUndefined();
    expect(Object.keys(hidden.sealed)).toEqual(['w']);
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

  it('after a restart, a revealed wallet gets its keys and its key back', async () => {
    await sealWallet('w', ENTRY, '1234');
    const stored = await applyHiddenWalletsToPayload({
      v: 1,
      wallets: {w: {...ENTRY, hideSettings: {secretCodeHash: 'h'}}},
    });
    resetHiddenWalletVault();
    loadSealedWallets(stored);
    const {payload, relock} = await prepareHiddenWalletsForUnlock(stored, [
      {clientId: 'w', hideSettings: {isHidden: false}},
    ]);
    expect(relock).toEqual([]);
    expect(payload.wallets.w.phrase).toBe(ENTRY.phrase);
    expect(payload.openKeys).toBeUndefined();
    expect(isWalletKeyOpen('w')).toBe(true);
    // Re-sealing with the reopened key: the code still opens the result.
    const next = await applyHiddenWalletsToPayload({v: 1, wallets: {w: NEWER}});
    resetHiddenWalletVault();
    loadSealedWallets(next);
    await expect(openWallet('w', '1234')).resolves.toEqual(NEWER);
  });

  it('at unlock, hidden wallets and revealed ones without a working key stay sealed', async () => {
    await sealWallet('hidden', ENTRY, '1234');
    await sealWallet('noKey', ENTRY, '1234');
    await sealWallet('badKey', ENTRY, '1234');
    await sealWallet('unhidden', ENTRY, '1234');
    const stored = await applyHiddenWalletsToPayload({
      v: 1,
      wallets: {
        hidden: {...ENTRY, hideSettings: {secretCodeHash: 'h'}},
        noKey: {...ENTRY, hideSettings: {secretCodeHash: 'h'}},
        badKey: {...ENTRY, hideSettings: {secretCodeHash: 'h'}},
        unhidden: ENTRY,
        plain: ENTRY,
      },
    });
    delete stored.openKeys.noKey;
    stored.openKeys.badKey = stored.openKeys.hidden.replace(/^./, c =>
      c === 'A' ? 'B' : 'A',
    );
    resetHiddenWalletVault();
    loadSealedWallets(stored);
    const {payload, relock} = await prepareHiddenWalletsForUnlock(stored, [
      {clientId: 'hidden', hideSettings: {isHidden: true}},
      {clientId: 'noKey', hideSettings: {isHidden: false}},
      {clientId: 'badKey', hideSettings: {isHidden: false}},
      {clientId: 'unhidden'},
      {clientId: 'plain', hideSettings: {isHidden: true}},
    ]);
    expect(payload.wallets.hidden).toEqual({
      hideSettings: {secretCodeHash: 'h'},
    });
    expect(payload.wallets.noKey).toEqual({
      hideSettings: {secretCodeHash: 'h'},
    });
    expect(payload.wallets.badKey).toEqual({
      hideSettings: {secretCodeHash: 'h'},
    });
    expect(relock.sort()).toEqual(['badKey', 'noKey']);
    expect(isWalletKeyOpen('hidden')).toBe(false);
    expect(isWalletKeyOpen('badKey')).toBe(false);
    // Hiding removed: plain keys kept, sealed copy gone.
    expect(payload.wallets.unhidden).toEqual(ENTRY);
    expect(isWalletSealed('unhidden')).toBe(false);
    // Never sealed: untouched.
    expect(payload.wallets.plain).toEqual(ENTRY);
    // Still openable with the code.
    await expect(openWallet('noKey', '1234')).resolves.toEqual({
      ...ENTRY,
      hideSettings: {secretCodeHash: 'h'},
    });
  });

  it('never seals an entry without keys over one that has them', async () => {
    await sealWallet('w', ENTRY, '1234');
    await expect(
      resealWallet('w', {hideSettings: {secretCodeHash: 'h'}}),
    ).resolves.toBe(false);
    closeWallet('w');
    await expect(openWallet('w', '1234')).resolves.toEqual(ENTRY);
  });

  it('a re-seal that was running when a new code was set does not undo it', async () => {
    await sealWallet('w', ENTRY, '1234');
    let resealing;
    await sealWallet('w', ENTRY, '9999', {
      canCommit: () => {
        // A vault write starts to re-seal with the old wallet key just
        // before the new code is in place.
        resealing = resealWallet('w', NEWER);
        return true;
      },
    });
    await expect(resealing).resolves.toBe(false);
    closeWallet('w');
    await expect(openWallet('w', '9999')).resolves.toEqual(ENTRY);
  });

  it('at unlock, a wallet the saved list shows as not hidden but with only a sealed copy is hidden again', async () => {
    const checkValues = {
      secretCodeHash: 'h',
      secretCodeSalt: 's',
      secretCodeIterations: 1000,
    };
    await sealWallet('w', ENTRY, '1234');
    closeWallet('w');
    const stored = await applyHiddenWalletsToPayload({
      v: 1,
      wallets: {w: {hideSettings: checkValues}, other: ENTRY},
    });
    resetHiddenWalletVault();
    loadSealedWallets(stored);
    const {payload, relock, rehide} = await prepareHiddenWalletsForUnlock(
      stored,
      [{clientId: 'w', walletName: 'Savings'}, {clientId: 'other'}],
    );
    expect(rehide).toEqual([{clientId: 'w', ...checkValues}]);
    expect(relock).toEqual([]);
    expect(payload.wallets.other).toEqual(ENTRY);
    expect(isWalletSealed('w')).toBe(true);
  });

  it('at unlock, an older saved list does not take the code of a revealed wallet away', async () => {
    const checkValues = {
      secretCodeHash: 'h',
      secretCodeSalt: 's',
      secretCodeIterations: 1000,
    };
    // Revealed in one tab: plain keys, open key and code are in the vault.
    await sealWallet('w', ENTRY, '1234');
    const stored = await applyHiddenWalletsToPayload({
      v: 1,
      wallets: {w: {...ENTRY, hideSettings: checkValues}},
    });
    expect(stored.openKeys.w).toBeTruthy();
    resetHiddenWalletVault();
    loadSealedWallets(stored);
    // The list was saved last by a tab from before the wallet was hidden.
    const {payload, rehide} = await prepareHiddenWalletsForUnlock(stored, [
      {clientId: 'w', walletName: 'Savings'},
    ]);
    expect(rehide).toEqual([{clientId: 'w', ...checkValues}]);
    expect(entryHasKeys(payload.wallets.w)).toBe(false);
    expect(isWalletSealed('w')).toBe(true);
    await expect(openWallet('w', '1234')).resolves.toMatchObject(ENTRY);
  });

  it('a sealed wallet that is not in the saved list is not hidden again', async () => {
    await sealWallet('w', ENTRY, '1234');
    const stored = await applyHiddenWalletsToPayload({
      v: 1,
      wallets: {w: {hideSettings: {secretCodeHash: 'h', secretCodeSalt: 's'}}},
    });
    loadSealedWallets(stored);
    const {rehide} = await prepareHiddenWalletsForUnlock(stored, []);
    expect(rehide).toEqual([]);
  });

  it('keeps sealed copies another tab wrote', async () => {
    await sealWallet('mine', ENTRY, '1234');
    adoptSealedWallets({
      sealed: {other: {wrap: {x: 1}, blob: {y: 1}}, bad: {}},
    });
    expect(isWalletSealed('other')).toBe(true);
    expect(isWalletSealed('bad')).toBe(false);
    const out = await applyHiddenWalletsToPayload({v: 1, wallets: {}});
    expect(Object.keys(out.sealed).sort()).toEqual(['mine', 'other']);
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
