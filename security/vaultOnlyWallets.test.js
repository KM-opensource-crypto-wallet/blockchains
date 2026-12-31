/**
 * Wallets the vault holds but the saved wallet list does not.
 *
 *   npx jest dok-wallet-blockchain-networks/security/vaultOnlyWallets.test.js
 */
import {
  DELETED_WALLET_IDS_LIMIT,
  buildRestorePlan,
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
    listedHidden: {hideSettings: {secretCodeHash: 'l'}},
    sealedLost: {hideSettings: {secretCodeHash: 's'}},
    sealedDeleted: {hideSettings: {secretCodeHash: 'x'}},
  },
  sealed: {listedHidden: {}, sealedLost: {}, sealedDeleted: {}},
  openKeys: {sealedDeleted: 'key'},
};
const list = [{clientId: 'listed'}, {clientId: 'listedHidden'}];

describe('findVaultOnlyWallets', () => {
  it('finds wallets missing from the list, and which to rebuild', () => {
    const {carry, rebuild, deleted, hidden} = findVaultOnlyWallets(
      payload,
      list,
      ['deleted', 'sealedDeleted'],
    );
    expect(Object.keys(carry)).toEqual(['lost', 'hiddenLost', 'sealedLost']);
    expect(rebuild).toEqual(['lost', 'hiddenLost']);
    expect(deleted).toEqual(['deleted', 'sealedDeleted']);
    // Only its code opens it: it comes back hidden, with that code.
    expect(hidden).toEqual([
      {clientId: 'sealedLost', hideSettings: {secretCodeHash: 's'}},
    ]);
  });

  it('a wallet left revealed is not rebuilt from its plain copy', () => {
    const {rebuild, hidden} = findVaultOnlyWallets(
      {
        wallets: {shown: {phrase: 'a', hideSettings: {secretCodeHash: 's'}}},
        sealed: {shown: {}},
      },
      list,
      [],
    );
    expect(rebuild).toEqual([]);
    expect(hidden).toHaveLength(1);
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
    ).toEqual({carry: {}, rebuild: [], deleted: [], hidden: []});
    expect(findVaultOnlyWallets(undefined, undefined, undefined)).toEqual({
      carry: {},
      rebuild: [],
      deleted: [],
      hidden: [],
    });
  });
});

describe('withoutVaultWallets', () => {
  it('removes the given wallets only, sealed copies included', () => {
    const rest = withoutVaultWallets(payload, ['deleted', 'sealedDeleted']);
    expect(Object.keys(rest.wallets)).toEqual([
      'listed',
      'lost',
      'hiddenLost',
      'listedHidden',
      'sealedLost',
    ]);
    expect(Object.keys(rest.sealed)).toEqual(['listedHidden', 'sealedLost']);
    expect(rest.openKeys).toEqual({});
    expect(payload.sealed.sealedDeleted).toBeDefined();
    expect(withoutVaultWallets(payload, [])).toBe(payload);
  });
});

// The list is gone altogether ("Restore wallets from this device").
describe('buildRestorePlan', () => {
  it('rebuilds every wallet that has its secret, hidden ones as hidden', () => {
    expect(
      buildRestorePlan({
        wallets: {
          a: {phrase: 'p'},
          b: {privateKey: 'k', coins: {ethereum_ETH: {privateKey: 'k'}}},
          old: {phrase: 'h', hideSettings: {secretCodeHash: 'c'}},
          empty: {},
          s: {phrase: 'x', hideSettings: {secretCodeHash: 's'}},
        },
        sealed: {s: {}},
      }),
    ).toEqual({
      plan: [
        {phrase: 'p'},
        {privateKey: 'k', chain_name: 'ethereum'},
        {
          phrase: 'h',
          restoreClientId: 'old',
          hideSettings: {secretCodeHash: 'c'},
          staysHidden: true,
          keepCurrentWallet: true,
        },
      ],
      hidden: [{clientId: 's', hideSettings: {secretCodeHash: 's'}}],
      kept: {},
      skipped: 1,
    });
  });

  it('gives back the entries it cannot rebuild but that hold a key', () => {
    const noNetwork = {privateKey: 'k', coins: {}};
    const noPhrase = {coins: {solana_SOL: {privateKey: 's'}}};
    expect(
      buildRestorePlan({
        wallets: {a: {phrase: 'p'}, b: noNetwork, c: noPhrase, d: {coins: {}}},
      }),
    ).toMatchObject({
      plan: [{phrase: 'p'}],
      kept: {b: noNetwork, c: noPhrase},
      skipped: 3,
    });
  });

  it('finds nothing in an empty vault', () => {
    const nothing = {plan: [], hidden: [], kept: {}, skipped: 0};
    expect(buildRestorePlan({wallets: {}})).toEqual(nothing);
    expect(buildRestorePlan(null)).toEqual(nothing);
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
