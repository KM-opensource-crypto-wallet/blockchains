/**
 * The swap form, an open payment, a sale and a coin scan hold copies of the
 * paying wallet or coin. No key may stay in them once the wallet's own keys
 * are gone (lock, log out, hiding, deleting).
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/keyCopies.test.js
 */
import {exchangeSlice} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSlice';
import {currentTransferSlice} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice';
import {
  sellCryptoSlice,
  setRequestDetails,
} from 'dok-wallet-blockchain-networks/redux/sellCrypto/sellCryptoSlice';
import {coinSyncSlice} from 'dok-wallet-blockchain-networks/redux/coinSync/coinSyncSlice';
import {
  selectCoinsWithBalance,
  selectCoinSyncStatus,
  selectSyncingWalletName,
} from 'dok-wallet-blockchain-networks/redux/coinSync/coinSyncSelectors';
import {
  clearWalletKeys,
  clearWalletSecrets,
  createWallet,
  deleteWallet,
  resetWallet,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
  getHashString: jest.fn(),
  createWalletForChain: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({}));
jest.mock('dok-wallet-blockchain-networks/service/wallet.service', () => ({
  getNativeCoin: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(),
}));
jest.mock('myWallet/wallet.service', () => ({}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

const KEY = 'KEY-OF-';
const coinOf = (id, address = `0x${id}`) => ({
  _id: 'eth',
  chain_name: 'ethereum',
  symbol: 'ETH',
  address,
  privateKey: `${KEY}${id}`,
  deriveAddresses: [{address, privateKey: `${KEY}${id}`}],
});
const walletOf = id => ({
  clientId: id,
  walletName: `Wallet ${id}`,
  phrase: `${KEY}${id} phrase`,
  coins: [coinOf(id)],
});
const optionOf = id => ({
  value: `0x${id}`,
  label: 'ETH',
  options: {...coinOf(id), walletDetails: walletOf(id)},
});
const keysIn = state => JSON.stringify(state).split(KEY).length - 1;

const swap = {
  ...exchangeSlice.getInitialState(),
  amountFrom: '1',
  selectedFromWallet: walletOf('w1'),
  selectedFromAsset: coinOf('w1'),
  selectedToAsset: {...coinOf('w2'), privateKey: undefined},
  possibleFromCoin: [optionOf('w1'), optionOf('w3')],
  possibleToCoins: [optionOf('w2'), optionOf('w3')],
  providerMinimums: {pair: {providers: []}},
};
const payment = {
  ...currentTransferSlice.getInitialState(),
  transferData: {
    currentCoin: coinOf('w1'),
    toAddress: '0xto',
    amount: '1',
    isSendFunds: true,
  },
};
const scan = {
  ...coinSyncSlice.getInitialState(),
  status: 'syncing',
  activeRequestId: 'r1',
  syncingWalletClientId: 'w1',
  syncingWalletName: 'Wallet w1',
  coinsWithBalance: [coinOf('w1')],
};
const cleared = (...ids) =>
  clearWalletKeys({clientIds: ids, addresses: ids.map(id => `0x${id}`)});

describe('all keys leave memory', () => {
  it.each([
    ['lock and log out', clearWalletSecrets()],
    ['reset', resetWallet()],
    [
      'an import that replaces every wallet',
      createWallet.fulfilled({replace: true}, 'r', {}),
    ],
  ])('%s: no copy keeps one', (_, action) => {
    for (const [slice, state] of [
      [exchangeSlice, swap],
      [currentTransferSlice, payment],
      [coinSyncSlice, scan],
    ]) {
      expect(keysIn(state)).toBeGreaterThan(0);
      expect(keysIn(slice.reducer(state, action))).toBe(0);
    }
  });

  it('a wallet that is only added changes nothing', () => {
    const action = createWallet.fulfilled({replace: false}, 'r', {});
    expect(exchangeSlice.reducer(swap, action)).toBe(swap);
    expect(currentTransferSlice.reducer(payment, action)).toBe(payment);
    expect(coinSyncSlice.reducer(scan, action)).toBe(scan);
  });
});

describe('the keys of one wallet leave memory', () => {
  it.each([
    ['hidden', cleared('w1')],
    ['deleted', deleteWallet('w1')],
  ])('the paying wallet is %s: the swap form is empty', (_, action) => {
    const state = exchangeSlice.reducer(swap, action);
    expect(keysIn(state)).toBe(0);
    expect(state.selectedFromWallet).toBeNull();
    expect(state.providerMinimums).toEqual(swap.providerMinimums);
  });

  it('the receiving wallet is hidden: the swap form is empty', () => {
    expect(
      exchangeSlice.reducer(swap, cleared('w2')).selectedFromAsset,
    ).toBeNull();
  });

  it('another wallet is hidden: only its rows leave the pickers', () => {
    const state = exchangeSlice.reducer(swap, cleared('w3'));
    expect(state.possibleFromCoin).toEqual([swap.possibleFromCoin[0]]);
    expect(state.possibleToCoins).toEqual([swap.possibleToCoins[0]]);
    expect(state.selectedFromWallet).toEqual(swap.selectedFromWallet);
    expect(state.amountFrom).toBe('1');
  });

  it('a payment keeps its data without the key', () => {
    const {transferData} = currentTransferSlice.reducer(payment, cleared('w1'));
    expect(keysIn(transferData)).toBe(0);
    expect(transferData).toMatchObject({
      toAddress: '0xto',
      amount: '1',
      currentCoin: {address: '0xw1', symbol: 'ETH'},
    });
    expect(currentTransferSlice.reducer(payment, cleared('w2'))).toBe(payment);
  });

  it('its scan ends; the scan of another wallet goes on', () => {
    expect(coinSyncSlice.reducer(scan, cleared('w1'))).toEqual(
      coinSyncSlice.getInitialState(),
    );
    expect(coinSyncSlice.reducer(scan, deleteWallet('w1')).status).toBe('idle');
    expect(coinSyncSlice.reducer(scan, cleared('w2'))).toBe(scan);
  });
});

it('a sale never holds a key', () => {
  const {requestDetails} = sellCryptoSlice.reducer(
    sellCryptoSlice.getInitialState(),
    setRequestDetails({
      selectedFromWallet: walletOf('w1'),
      selectedFromAsset: coinOf('w1'),
      amount: '5',
    }),
  );
  expect(keysIn(requestDetails)).toBe(0);
  expect(requestDetails).toMatchObject({
    selectedFromWallet: {clientId: 'w1'},
    selectedFromAsset: {address: '0xw1', chain_name: 'ethereum'},
    amount: '5',
  });
});

describe('what a scan shows (no. 144)', () => {
  const show = wallet => {
    const state = {
      coinSync: {...scan, status: 'completed'},
      wallets: {allWallets: [walletOf('w2'), wallet].filter(Boolean)},
    };
    return [
      selectCoinSyncStatus(state),
      selectSyncingWalletName(state),
      selectCoinsWithBalance(state).length,
    ];
  };

  it('shows the scan of a wallet the user can see', () => {
    expect(show(walletOf('w1'))).toEqual(['completed', 'Wallet w1', 1]);
    expect(show({...walletOf('w1'), hideSettings: {isHidden: false}})).toEqual([
      'completed',
      'Wallet w1',
      1,
    ]);
  });

  it.each([
    ['hidden', {...walletOf('w1'), hideSettings: {isHidden: true}}],
    ['deleted', undefined],
  ])('shows nothing of a wallet that is %s', (_, wallet) => {
    expect(show(wallet)).toEqual(['idle', null, 0]);
  });
});
