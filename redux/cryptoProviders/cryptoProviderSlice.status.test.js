/**
 * May this app be used (disabled, too old)? Every answer of the server counts.
 * No answer never lifts a block, and an answer the app asked for by itself
 * never changes the providers of the country the user picked.
 */
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  getiOSBuyCryptoCountries: jest.fn(),
}));

import {configureStore} from '@reduxjs/toolkit';
import {getiOSBuyCryptoCountries} from 'dok-wallet-blockchain-networks/service/dokApi';
import {
  cryptoProviderSlice,
  fetchSupportedBuyCryptoCurrency,
  setCountry,
  setStoreVersion,
} from 'dok-wallet-blockchain-networks/redux/cryptoProviders/cryptoProviderSlice';
import {
  getCryptoProviders,
  getDisableMessage,
  getFetchProvider,
} from 'dok-wallet-blockchain-networks/redux/cryptoProviders/cryptoProvidersSelectors';

let store;
let answers;
const state = () => store.getState().cryptoProvider;
const titles = () => getCryptoProviders(store.getState()).map(p => p.title);
const byApp = () =>
  store.dispatch(
    fetchSupportedBuyCryptoCurrency({
      fromDevice: 'ios',
      appVersion: '0.0.45',
      isBackground: true,
    }),
  );
const byUser = country =>
  store.dispatch(
    fetchSupportedBuyCryptoCurrency({
      fromDevice: 'ios',
      appVersion: '0.0.45',
      country,
    }),
  );
const answer = (title, rest) => ({
  data: {cryptoProviders: [{title}], disableMessage: '', ...rest},
});

beforeEach(() => {
  answers = [];
  getiOSBuyCryptoCountries
    .mockReset()
    .mockImplementation(
      () => new Promise((resolve, reject) => answers.push({resolve, reject})),
    );
  store = configureStore({
    reducer: {cryptoProvider: cryptoProviderSlice.reducer},
  });
  store.dispatch(setCountry('DE'));
});

it('sends the version and the chosen country', () => {
  byApp();
  expect(getiOSBuyCryptoCountries).toHaveBeenCalledWith({
    country: 'DE',
    fromDevice: 'ios',
    appVersion: '0.0.45',
  });
});

it('a block comes and goes with the answers', async () => {
  const first = byApp();
  answers[0].resolve(answer('A', {disableMessage: 'Closed.'}));
  await first;
  expect(getDisableMessage(store.getState())).toBe('Closed.');
  expect(state().statusAppVersion).toBe('0.0.45');
  expect(state().isUpdateRequired).toBe(false);

  const second = byApp();
  answers[1].resolve(
    answer('A', {disableMessage: 'Update.', update_required: true}),
  );
  await second;
  expect(state().isUpdateRequired).toBe(true);

  const third = byApp();
  answers[2].resolve(answer('A'));
  await third;
  expect(getDisableMessage(store.getState())).toBe('');
  expect(state().isUpdateRequired).toBe(false);
});

it.each([undefined, null, [], '<html>', 'ok'])(
  'an answer without settings (%p) is a failure and lifts nothing',
  async data => {
    const first = byApp();
    answers[0].resolve(answer('A', {disableMessage: 'Closed.'}));
    await first;
    const second = byApp();
    answers[1].resolve({data});
    await expect(second.unwrap()).rejects.toMatchObject({
      message: 'The server sent no settings',
    });
    expect(getDisableMessage(store.getState())).toBe('Closed.');
    expect(titles()).toEqual(['A']);
  },
);

it('no answer rejects, so it is asked again, and lifts nothing', async () => {
  const first = byApp();
  answers[0].resolve(answer('A', {disableMessage: 'Closed.'}));
  await first;
  const second = byApp();
  answers[1].reject(new Error('Network Error'));
  await expect(second.unwrap()).rejects.toMatchObject({
    message: 'Network Error',
  });
  expect(getDisableMessage(store.getState())).toBe('Closed.');
});

it('versions that are no text are dropped, not compared later', async () => {
  const first = byApp();
  answers[0].resolve(answer('A', {android_latest_version: 45}));
  await first;
  expect(state().android_latest_version).toBe('');
  store.dispatch(setStoreVersion(['0.0.45']));
  expect(state().storeVersion).toBe('');
  store.dispatch(setStoreVersion('0.0.46'));
  expect(state().storeVersion).toBe('0.0.46');
});

describe('the country the user picked', () => {
  it('a late answer for the first country does not replace its providers', async () => {
    const launch = byApp();
    const picked = byUser('FR');
    answers[1].resolve(answer('for FR'));
    await picked;
    answers[0].resolve(answer('for DE', {disableMessage: 'Closed.'}));
    await launch;
    expect(titles()).toEqual(['for FR']);
    // The status in it still counts.
    expect(getDisableMessage(store.getState())).toBe('Closed.');
  });

  it('a later refresh does not either', async () => {
    const picked = byUser('FR');
    answers[0].resolve(answer('for FR'));
    await picked;
    const refresh = byApp();
    answers[1].resolve(answer('for DE'));
    await refresh;
    expect(titles()).toEqual(['for FR']);
  });

  it('its button waits for its own answer only', async () => {
    const launch = byApp();
    const picked = byUser('FR');
    answers[0].resolve(answer('for DE'));
    await launch;
    expect(getFetchProvider(store.getState())).toBe(true);
    answers[1].reject(new Error('Network Error'));
    await picked;
    expect(getFetchProvider(store.getState())).toBe(false);
    // The app asks again: the button stays free.
    const refresh = byApp();
    expect(getFetchProvider(store.getState())).toBe(false);
    answers[2].reject(new Error('Network Error'));
    await refresh;
    expect(getFetchProvider(store.getState())).toBe(false);
  });

  it('is free after a start without internet', async () => {
    expect(getFetchProvider(store.getState())).toBe(true);
    const launch = byApp();
    answers[0].reject(new Error('Network Error'));
    await launch;
    expect(getFetchProvider(store.getState())).toBe(false);
  });
});
