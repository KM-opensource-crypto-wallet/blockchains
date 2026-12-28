/**
 * The coin lists that are read page by page: a page that fails, a refresh
 * while more is read and a newer search text must not lose, repeat or mix up
 * coins, and the spinner always ends.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/currency/currencySlice.pages.test.js
 */
import {configureStore} from '@reduxjs/toolkit';
import {
  currencySlice,
  fetchAllCoins,
  fetchAllSearchCoins,
  fetchCurrencies,
  fetchGroupCoins,
} from 'dok-wallet-blockchain-networks/redux/currency/currencySlice';
import {
  fetchCoinGroupAPI,
  fetchCurrenciesAPI,
} from 'dok-wallet-blockchain-networks/service/dokApi';
import {showToast} from 'utils/toast';

jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchCoinGroupAPI: jest.fn(),
  fetchCurrenciesAPI: jest.fn(),
  getNewsAPI: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/wallets/walletsSelector',
  () => ({
    selectAllCoinsWalletByMnemonic: jest.fn(() => []),
    selectAllCoinWithIsInWalletSymbol: jest.fn(() => ({})),
    selectUserCoins: jest.fn(() => []),
  }),
);
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

// Two coins a page, five in all.
const PAGES = {1: ['a', 'b'], 2: ['c', 'd'], 3: ['e']};
const answer = async ({page}) => ({
  data: {data: PAGES[page].map(_id => ({_id})), total: 5},
});
let store;
const read = (page, thunk = fetchAllCoins, extra) =>
  store.dispatch(thunk({page, ...extra}));
const list = (key = 'allCoins') =>
  store.getState().currency[key].map(({_id}) => _id);

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  fetchCurrenciesAPI.mockImplementation(answer);
  fetchCoinGroupAPI.mockImplementation(answer);
  store = configureStore({
    reducer: {currency: currencySlice.reducer},
    middleware: gdm => gdm({serializableCheck: false, immutableCheck: false}),
  });
});
afterEach(() => console.error.mockRestore());

it('reads the list page by page until all is here', async () => {
  await read(1);
  expect(list()).toEqual(['a', 'b']);
  expect(store.getState().currency.isAllCoinAvailable).toBe(true);
  await read(2);
  await read(3);
  expect(list()).toEqual(['a', 'b', 'c', 'd', 'e']);
  expect(store.getState().currency).toMatchObject({
    isAllCoinAvailable: false,
    allCoinsLoading: false,
  });
});

it.each([
  ['allCoins', 'allCoinsLoading', fetchAllCoins, () => fetchCurrenciesAPI],
  [
    'allGroupCoins',
    'groupCoinsLoading',
    fetchGroupCoins,
    () => fetchCoinGroupAPI,
  ],
])(
  '%s ends its spinner and says so when the first page fails',
  async (_, loading, thunk, request) => {
    request().mockRejectedValueOnce(new Error('timeout'));
    await read(1, thunk);
    expect(store.getState().currency[loading]).toBe(false);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({title: 'Coins not loaded'}),
    );
  },
);

it('keeps what it has when a page fails, and reads that page next', async () => {
  await read(1);
  fetchCurrenciesAPI.mockRejectedValueOnce(new Error('timeout'));
  await read(2);
  expect(list()).toEqual(['a', 'b']);
  // The screen counts on.
  await read(3);
  expect(list()).toEqual(['a', 'b', 'c', 'd']);
});

it('shows nothing of an older search text when the new one fails', async () => {
  await read(1, fetchAllSearchCoins, {search: 'eth'});
  fetchCurrenciesAPI.mockRejectedValueOnce(new Error('timeout'));
  await read(1, fetchAllSearchCoins, {search: 'usdt'});
  expect(list('searchAllCoins')).toEqual([]);
  await read(2, fetchAllSearchCoins, {search: 'usdt'});
  expect(list('searchAllCoins')).toEqual(['a', 'b']);
});

it('counts from the start again after a refresh', async () => {
  await read(1);
  await read(2);
  await read(1);
  await read(3);
  expect(list()).toEqual(['a', 'b', 'c', 'd']);
});

it('drops the answer to an older request', async () => {
  let answerOld;
  fetchCurrenciesAPI.mockImplementationOnce(
    () => new Promise(resolve => (answerOld = resolve)),
  );
  const old = read(1, fetchAllSearchCoins, {search: 'et'});
  await read(1, fetchAllSearchCoins, {search: 'eth'});
  answerOld({data: {data: [{_id: 'old'}], total: 1}});
  await old;
  expect(list('searchAllCoins')).toEqual(['a', 'b']);
});

it.each([
  ['no answer', async () => undefined],
  ['no list', async () => ({data: {error: 'busy'}})],
])('keeps the coin list of the app with %s', async (_, request) => {
  fetchCurrenciesAPI.mockResolvedValueOnce({data: {data: [{_id: 'a'}]}});
  await store.dispatch(fetchCurrencies({}));
  fetchCurrenciesAPI.mockImplementationOnce(request);
  await store.dispatch(fetchCurrencies({}));
  expect(list('currencies')).toEqual(['a']);
  expect(store.getState().currency.loading).toBe(false);
});
