// Sign-in found wallets in the saved list that have no keys: the others must
// still open, and nothing may tell that a hidden wallet exists.
jest.mock('dok-wallet-blockchain-networks/redux/wallets/walletsSlice', () => ({
  setCurrentWalletClientId: payload => ({type: 'setCurrent', payload}),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

import {showToast} from 'utils/toast';
import {
  canOpenOtherWallets,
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
