/**
 * Prices belong to one currency: after the user changes the currency, a price
 * asked before in the old one is never given for the new one.
 *
 *   npx jest dok-wallet-blockchain-networks/service/coinMarketCap.test.js
 */
import {CoinMarketCapAPI} from 'dok-wallet-blockchain-networks/config/coinMarketCap';

jest.mock('dok-wallet-blockchain-networks/config/coinMarketCap', () => ({
  CoinMarketCapAPI: {get: jest.fn()},
}));

const RATES = {
  USD: {ETH: 4000, BTC: 100000},
  JPY: {ETH: 600000, BTC: 15000000},
};
const quoteOf = (convert, key) => [
  {quote: {[convert]: {price: RATES[convert][key]}}},
];
const answer = ({params: {symbol, convert}}) =>
  Promise.resolve({
    data: {
      data: Object.fromEntries(
        symbol.split(',').map(key => [key, quoteOf(convert, key)]),
      ),
    },
  });

describe('getPrice', () => {
  let getPrice;
  beforeEach(() => {
    jest.useFakeTimers({now: new Date('2026-12-23T10:00:00Z')});
    jest.isolateModules(() => {
      ({
        getPrice,
      } = require('dok-wallet-blockchain-networks/service/coinMarketCap'));
    });
    CoinMarketCapAPI.get.mockReset();
    CoinMarketCapAPI.get.mockImplementation((_, args) => answer(args));
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    console.error.mockRestore();
  });

  it('asks again after a currency change instead of giving the old price', async () => {
    expect((await getPrice('ETH', 'USD')).ETH).toBe(4000);
    expect((await getPrice('ETH', 'JPY')).ETH).toBe(600000);
    expect((await getPrice('ETH', 'USD')).ETH).toBe(4000);
    expect(CoinMarketCapAPI.get).toHaveBeenCalledTimes(2);
  });

  it('gives no price, not the old one, when the new one cannot be read', async () => {
    await getPrice('ETH,BTC', 'USD');
    CoinMarketCapAPI.get.mockRejectedValue(new Error('offline'));
    expect((await getPrice('ETH', 'JPY')).ETH).toBeUndefined();
    expect((await getPrice('ETH,BTC', 'JPY')).BTC).toBeUndefined();
  });

  it('uses a single price again for five minutes, whatever is asked meanwhile', async () => {
    await getPrice('ETH', 'USD');
    await getPrice('ETH', 'USD');
    expect(CoinMarketCapAPI.get).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(4 * 60 * 1000);
    await getPrice('BTC', 'USD');
    jest.advanceTimersByTime(3 * 60 * 1000);
    await getPrice('ETH', 'USD');
    expect(CoinMarketCapAPI.get).toHaveBeenCalledTimes(3);
  });

  it('always asks for a list, so a refresh brings fresh prices', async () => {
    await getPrice('ETH,BTC', 'USD');
    await getPrice('ETH,BTC', 'USD');
    expect(CoinMarketCapAPI.get).toHaveBeenCalledTimes(2);
  });

  it('serves one coin from a list asked just before', async () => {
    await getPrice('ETH,BTC', 'USD');
    expect((await getPrice('BTC', 'USD')).BTC).toBe(100000);
    expect(CoinMarketCapAPI.get).toHaveBeenCalledTimes(1);
  });
});
