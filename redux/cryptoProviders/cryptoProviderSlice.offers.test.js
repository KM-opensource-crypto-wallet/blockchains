/**
 * The offers of the buy page belong to what the form says now, and never
 * replace the providers of the country: those decide whether there is a buy
 * page at all.
 */
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  getBuyCryptoQuote: jest.fn(),
}));

import {configureStore} from '@reduxjs/toolkit';
import {getBuyCryptoQuote} from 'dok-wallet-blockchain-networks/service/dokApi';
import {
  clearBuyCryptoOffers,
  cryptoProviderSlice,
  fetchBuyCryptoQuote,
} from 'dok-wallet-blockchain-networks/redux/cryptoProviders/cryptoProviderSlice';
import {
  getBuyCryptoOffers,
  getBuyCryptoOffersNote,
  getCryptoProviders,
} from 'dok-wallet-blockchain-networks/redux/cryptoProviders/cryptoProvidersSelectors';

const COUNTRY = [{title: 'A'}, {title: 'B'}];
let store;
let answers;
const titles = selector => selector(store.getState()).map(row => row.title);
const note = () => getBuyCryptoOffersNote(store.getState());
const ask = amount => store.dispatch(fetchBuyCryptoQuote({amount}));
const offer = title => ({data: {cryptoProviders: title ? [{title}] : []}});

beforeEach(() => {
  answers = [];
  getBuyCryptoQuote
    .mockReset()
    .mockImplementation(
      () => new Promise((resolve, reject) => answers.push({resolve, reject})),
    );
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const {reducer, getInitialState} = cryptoProviderSlice;
  store = configureStore({
    reducer: {cryptoProvider: reducer},
    preloadedState: {
      cryptoProvider: {...getInitialState(), providers: COUNTRY},
    },
  });
});
afterEach(() => jest.restoreAllMocks());

it('lists the providers until offers are asked for', () => {
  expect(titles(getBuyCryptoOffers)).toEqual(['A', 'B']);
  expect(note()).toBe('');
});

it('shows only the offers of the newest request', async () => {
  const first = ask('1');
  const second = ask('2');
  expect(titles(getBuyCryptoOffers)).toEqual([]);
  answers[1].resolve(offer('for 2'));
  await second;
  answers[0].resolve(offer('for 1'));
  await first;
  expect(titles(getBuyCryptoOffers)).toEqual(['for 2']);
  expect(store.getState().cryptoProvider.loading).toBe(false);
});

it('keeps the providers of the country with an empty or failed answer', async () => {
  const empty = ask('1');
  answers[0].resolve(offer(null));
  await empty;
  expect(note()).toMatch(/^There are no offers/);
  const failed = ask('1');
  answers[1].reject(new Error('Network Error'));
  await failed;
  expect(note()).toMatch(/^The offers could not be loaded/);
  expect(titles(getBuyCryptoOffers)).toEqual([]);
  expect(titles(getCryptoProviders)).toEqual(['A', 'B']);
});

it('is empty without an amount, and starts again on a new visit', async () => {
  const asked = ask('1');
  store.dispatch(clearBuyCryptoOffers());
  answers[0].resolve(offer('for 1'));
  await asked;
  expect(titles(getBuyCryptoOffers)).toEqual([]);
  expect(note()).toBe('');
  store.dispatch(clearBuyCryptoOffers({isNew: true}));
  expect(titles(getBuyCryptoOffers)).toEqual(['A', 'B']);
});
