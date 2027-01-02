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
  let NO_PRICES;
  beforeEach(() => {
    jest.useFakeTimers({now: new Date('2026-12-23T10:00:00Z')});
    jest.isolateModules(() => {
      ({
        getPrice,
        NO_PRICES,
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

  it('gives a bridged token the price of the coin it stands for', async () => {
    Object.assign(RATES.USD, {USDC: 0.9998, WETH: 3990});
    const prices = await getPrice('ETH,USDC.e,WETH.e', 'USD');
    expect(prices).toMatchObject({
      ETH: 4000,
      'USDC.e': 0.9998,
      'WETH.e': 3990,
    });
    expect(CoinMarketCapAPI.get.mock.calls[0][1].params.symbol).toBe(
      'ETH,USDC,WETH',
    );
  });

  it('takes the ending of a bridged token off once, in any order', async () => {
    Object.assign(RATES.USD, {USDC: 0.9998, USDCE: undefined});
    for (const asked of ['USDC.E,USDC.E.E', 'USDC.E.E,USDC.E']) {
      const prices = await getPrice(asked, 'USD');
      expect(prices['USDC.E']).toBe(0.9998);
      expect(prices['USDC.E.E']).toBeUndefined();
    }
  });

  it('asks nothing for a name without any letter or digit it could ask for', async () => {
    const prices = await getPrice('柴犬', 'USD');
    expect(prices).toEqual({});
    expect(prices).not.toBe(NO_PRICES);
    expect(CoinMarketCapAPI.get).not.toHaveBeenCalled();
  });

  it('gives no price, not the old one, when the new one cannot be read', async () => {
    await getPrice('ETH,BTC', 'USD');
    CoinMarketCapAPI.get.mockRejectedValue(new Error('offline'));
    expect((await getPrice('ETH', 'JPY')).ETH).toBeUndefined();
    expect((await getPrice('ETH,BTC', 'JPY')).BTC).toBeUndefined();
  });

  it('says when the prices could not be read', async () => {
    const {
      getPrice: read,
      NO_PRICES,
    } = require('dok-wallet-blockchain-networks/service/coinMarketCap');
    CoinMarketCapAPI.get.mockRejectedValue(new Error('offline'));
    expect(await read('ETH', 'USD')).toBe(NO_PRICES);
    CoinMarketCapAPI.get.mockResolvedValue({
      data: {status: {error_code: 1010}},
    });
    expect(await read('ETH', 'USD')).toBe(NO_PRICES);
    // An answer without this coin is one.
    CoinMarketCapAPI.get.mockResolvedValue({data: {data: {}}});
    expect(await read('ETH', 'USD')).not.toBe(NO_PRICES);
  });

  it('gives the price of a token whose symbol has small letters', async () => {
    CoinMarketCapAPI.get.mockResolvedValue({
      data: {
        data: {
          CBBTC: [{quote: {USD: {price: 100000}}}],
          USD0: [{quote: {USD: {price: 0.99}}}],
        },
      },
    });
    const prices = await getPrice('cbBTC,USD₮0', 'USD');
    expect(prices.cbBTC).toBe(100000);
    // USD0 is another coin.
    expect(prices['USD₮0']).toBeUndefined();
    expect((await getPrice('cbBTC', 'USD')).cbBTC).toBe(100000);
    expect(CoinMarketCapAPI.get).toHaveBeenCalledTimes(1);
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
