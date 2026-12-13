/**
 * deleteWallet refuses a hidden wallet: it has to be revealed with its secret
 * code before it can be deleted.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.deleteWallet.test.js
 */
import {walletsSlice} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';

// Same module mocks as walletsSlice.deriveAddresses.test.js: the slice pulls
// every chain implementation in through cryptoChain and myWallet.
jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
  getHashString: jest.fn(),
}));
jest.mock('myWallet/wallet.service', () => ({
  addCustomDeriveAddressToWallet: jest.fn(),
  addDeriveAddresses: jest.fn(),
  generateMnemonics: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchCoinByChainAPI: jest.fn(),
  fetchCurrenciesAPI: jest.fn(),
  registerUserAPI: jest.fn(() => Promise.resolve()),
  reportExchangeTransactionHash: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(() => Promise.resolve({})),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn(() => 'toast-1')}));

const {reducer} = walletsSlice;
const {deleteWallet} = walletsSlice.actions;

const stateWith = hideSettings => ({
  ...reducer(undefined, {type: '@@init'}),
  currentWalletClientId: 'a',
  allWallets: [
    {clientId: 'a', walletName: 'Main', coins: []},
    {clientId: 'b', walletName: 'Savings', coins: [], hideSettings},
  ],
});

describe('deleteWallet', () => {
  it('refuses a hidden wallet', () => {
    const state = stateWith({isHidden: true});
    expect(() => reducer(state, deleteWallet('b'))).toThrow(
      'cannot delete a hidden wallet',
    );
  });

  it('deletes a hidden wallet once it has been revealed', () => {
    const next = reducer(stateWith({isHidden: false}), deleteWallet('b'));
    expect(next.allWallets.map(wallet => wallet.clientId)).toEqual(['a']);
  });

  it('deletes a wallet that was never hidden', () => {
    const next = reducer(stateWith(undefined), deleteWallet('b'));
    expect(next.allWallets.map(wallet => wallet.clientId)).toEqual(['a']);
  });
});
