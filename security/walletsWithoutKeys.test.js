// Sign-in found wallets in the saved list that have no keys: the others must
// still open, and nothing may tell that a hidden wallet exists.
jest.mock('dok-wallet-blockchain-networks/redux/wallets/walletsSlice', () => ({
  setCurrentWalletClientId: payload => ({type: 'setCurrent', payload}),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

import {showToast} from 'utils/toast';
import {
  canOpenOtherWallets,
  findKeysInOldStorage,
  leaveWalletsWithoutKeys,
} from 'dok-wallet-blockchain-networks/security/walletsWithoutKeys';

describe('canOpenOtherWallets', () => {
  const keyed = {phrase: 'm'};
  it.each([
    ['another wallet has its keys', {wallets: {a: keyed}}, true],
    ['another one is sealed with its code', {sealed: {a: {}}}, true],
    ['the vault has no keys at all', {wallets: {a: {coins: {}}}}, false],
    ['the vault is empty', {}, false],
    ['nothing was read', undefined, false],
    // They could not be put back: a save now would lose them.
    ['the vault has the missing keys', {wallets: {a: keyed, x: keyed}}, false],
    [
      'the vault has them sealed',
      {wallets: {a: keyed}, sealed: {x: {}}},
      false,
    ],
  ])('%s', (_name, payload, expected) => {
    expect(canOpenOtherWallets(['x'], payload)).toBe(expected);
  });
});

describe('findKeysInOldStorage', () => {
  const old = {phrase: 'm', coins: {ethereum_ETH: {privateKey: '0x1'}}};
  const listed = {clientId: 'x', walletName: 'Main'};
  const find = (payload, oldEntry, wallet = listed) =>
    findKeysInOldStorage({
      missing: ['x'],
      allWallets: [wallet],
      payload,
      oldPayload: {wallets: {x: oldEntry, other: {phrase: 'n'}}},
    });

  it('gives the keys of the wallets without them, and of no other', () => {
    expect(find({wallets: {}}, old)).toEqual({x: old});
    expect(find(undefined, {privateKey: '0x2'})).toEqual({
      x: {privateKey: '0x2'},
    });
  });

  it('an empty entry in the vault takes nothing away', () => {
    const empty = {coins: {}, deriveKeys: {}, chainExisting: {}};
    expect(find({wallets: {x: empty}}, old)).toEqual({x: old});
  });

  it.each([
    ['the old storage does not have the wallet', {}, undefined],
    ['it has no phrase or key there either', {}, {coins: old.coins}],
    // They are there and could not be put back: never written over.
    ['the vault has its keys', {wallets: {x: {phrase: 'new'}}}, old],
    ['the vault has them sealed', {sealed: {x: {}}}, old],
  ])('gives nothing when %s', (_name, payload, oldEntry) => {
    expect(find(payload, oldEntry)).toEqual({});
  });

  it('nothing was read', () => {
    expect(
      findKeysInOldStorage({missing: ['x'], allWallets: undefined}),
    ).toEqual({});
  });

  describe('the code of a hidden wallet', () => {
    const oldCode = {secretCodeHash: 'old'};
    const hidden = {...listed, hideSettings: {isHidden: true}};
    const coded = {...old, hideSettings: oldCode};

    it('comes back with the keys', () => {
      expect(find({}, coded, hidden)).toEqual({x: coded});
    });

    it('stays the newer one', () => {
      const newer = {hideSettings: {secretCodeHash: 'new'}};
      expect(find({wallets: {x: newer}}, coded, hidden)).toEqual({
        x: {...old, ...newer},
      });
    });

    it('does not come back when the wallet is not hidden any more', () => {
      expect(find({}, coded)).toEqual({x: old});
    });
  });
});

describe('leaveWalletsWithoutKeys', () => {
  const wallet = (clientId, extra) => ({
    clientId,
    walletName: `Name ${clientId}`,
    ...extra,
  });
  const run = (missing, allWallets, currentWalletClientId) => {
    const dispatch = jest.fn();
    leaveWalletsWithoutKeys(missing)(dispatch, () => ({
      wallets: {allWallets, currentWalletClientId},
    }));
    return dispatch.mock.calls.map(([action]) => action.payload);
  };
  const hidden = {hideSettings: {isHidden: true}};

  beforeEach(() => jest.clearAllMocks());

  it('leaves an open wallet that has no keys', () => {
    expect(run(['x'], [wallet('x'), wallet('a')], 'x')).toEqual(['a']);
    expect(showToast.mock.calls[0][0].message).toContain('"Name x"');
  });

  it('stays in the open wallet when that one has its keys', () => {
    const wallets = [wallet('x'), wallet('b'), wallet('a')];
    expect(run(['x'], wallets, 'a')).toEqual([]);
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('neither opens nor names a hidden wallet', () => {
    const wallets = [wallet('x'), wallet('h', hidden), wallet('y', hidden)];
    expect(run(['x', 'y'], wallets, 'x')).toEqual([]);
    const {message} = showToast.mock.calls[0][0];
    expect(message).toContain('"Name x"');
    expect(message).not.toContain('Name h');
    expect(message).not.toContain('Name y');
  });

  it('says nothing when only a hidden wallet has no keys', () => {
    expect(run(['y'], [wallet('a'), wallet('y', hidden)], 'a')).toEqual([]);
    expect(showToast).not.toHaveBeenCalled();
  });
});
