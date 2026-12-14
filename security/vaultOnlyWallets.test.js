/**
 * Wallets the vault holds but the saved wallet list does not.
 *
 *   npx jest dok-wallet-blockchain-networks/security/vaultOnlyWallets.test.js
 */
import {
  DELETED_WALLET_IDS_LIMIT,
  findVaultOnlyWallets,
  rememberDeletedWalletId,
  restoreItemOfVaultEntry,
  withoutVaultWallets,
} from 'dok-wallet-blockchain-networks/security/vaultOnlyWallets';

const payload = {
  v: 1,
  wallets: {
    listed: {phrase: 'a'},
    lost: {phrase: 'b'},
    hiddenLost: {phrase: 'c', hideSettings: {secretCodeHash: 'h'}},
    deleted: {phrase: 'd'},
  },
};
const list = [{clientId: 'listed'}];

describe('findVaultOnlyWallets', () => {
  it('finds wallets missing from the list, and which to rebuild', () => {
    const {carry, rebuild, deleted} = findVaultOnlyWallets(payload, list, [
      'deleted',
    ]);
    expect(Object.keys(carry)).toEqual(['lost', 'hiddenLost']);
    expect(rebuild).toEqual(['lost']);
    expect(deleted).toEqual(['deleted']);
  });

  it('drops an entry whose phrase or key the list already has', () => {
    const {carry, deleted} = findVaultOnlyWallets(
      {wallets: {old: {phrase: 'same'}, oldKey: {privateKey: 'k'}}},
      [
        {clientId: 'reimported', phrase: 'same'},
        {clientId: 'keyWallet', privateKey: 'k'},
      ],
      [],
    );
    expect(carry).toEqual({});
    expect(deleted).toEqual(['old', 'oldKey']);
  });

  it('finds nothing when the list has every wallet', () => {
    expect(
      findVaultOnlyWallets({wallets: {listed: {phrase: 'a'}}}, list, []),
    ).toEqual({carry: {}, rebuild: [], deleted: []});
    expect(findVaultOnlyWallets(undefined, undefined, undefined)).toEqual({
      carry: {},
      rebuild: [],
      deleted: [],
    });
  });
});

describe('withoutVaultWallets', () => {
  it('removes the given wallets only', () => {
    expect(
      Object.keys(withoutVaultWallets(payload, ['deleted']).wallets),
    ).toEqual(['listed', 'lost', 'hiddenLost']);
    expect(withoutVaultWallets(payload, [])).toBe(payload);
  });
});

describe('restoreItemOfVaultEntry', () => {
  it('rebuilds from the phrase, or from the key and its chain', () => {
    expect(restoreItemOfVaultEntry({phrase: 'p'})).toEqual({phrase: 'p'});
    expect(
      restoreItemOfVaultEntry({
        privateKey: 'k',
        coins: {ethereum_ETH: {privateKey: 'k'}},
      }),
    ).toEqual({privateKey: 'k', chain_name: 'ethereum'});
    expect(
      restoreItemOfVaultEntry({
        privateKey: 'k',
        chainExisting: {tron: {privateKey: 'k'}},
      }),
    ).toEqual({privateKey: 'k', chain_name: 'tron'});
  });

  it('gives nothing without a secret to rebuild from', () => {
    expect(restoreItemOfVaultEntry({privateKey: 'k'})).toBeNull();
    expect(restoreItemOfVaultEntry({})).toBeNull();
    expect(restoreItemOfVaultEntry(undefined)).toBeNull();
  });
});

describe('rememberDeletedWalletId', () => {
  it('keeps each id once and only the newest ones', () => {
    expect(rememberDeletedWalletId(['a', 'b'], 'a')).toEqual(['b', 'a']);
    const many = Array.from({length: DELETED_WALLET_IDS_LIMIT}, (_, i) =>
      String(i),
    );
    const next = rememberDeletedWalletId(many, 'new');
    expect(next).toHaveLength(DELETED_WALLET_IDS_LIMIT);
    expect(next[0]).toBe('1');
    expect(next.at(-1)).toBe('new');
    expect(rememberDeletedWalletId(undefined, 'x')).toEqual(['x']);
  });
});
