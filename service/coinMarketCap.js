import {CoinMarketCapAPI} from 'dok-wallet-blockchain-networks/config/coinMarketCap';
import dayjs from 'dayjs';

// How long one coin's price is used again before it is asked anew.
const PRICE_AGE_LIMIT_MINUTES = 5;

// Known prices, per currency and symbol: {USD: {ETH: {price, readAt}}}. A
// price is never used for another currency than the one it was asked in.
const knownPrices = {};

/**
 * Prices of `symbol` (one symbol, or several joined by commas) in `currency`,
 * by symbol. One coin's price is used again for a few minutes; a list is
 * always asked anew. {} when the prices cannot be read.
 */
export const getPrice = async (symbol, currency) => {
  try {
    const known = knownPrices[currency]?.[symbol];
    if (
      known?.price &&
      dayjs().diff(dayjs(known.readAt), 'minutes') <= PRICE_AGE_LIMIT_MINUTES
    ) {
      return {[symbol]: known.price};
    }
    const cleanedSymbols = symbol
      .split(',')
      .map(s =>
        s
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, ''),
      )
      .filter(Boolean)
      .filter((v, i, arr) => arr.indexOf(v) === i) // remove duplicates
      .join(',');
    const resp = await CoinMarketCapAPI.get('/cryptocurrency/quotes/latest', {
      params: {symbol: cleanedSymbols, convert: currency},
    });
    const prices = formatCurrencyPrice(resp?.data?.data, currency);
    const readAt = new Date();
    knownPrices[currency] = {
      ...knownPrices[currency],
      ...Object.fromEntries(
        Object.entries(prices).map(([key, price]) => [key, {price, readAt}]),
      ),
    };
    return prices;
  } catch (e) {
    console.error('Error in getPrice', JSON.stringify(e));
    return {};
  }
};

const formatCurrencyPrice = (data, currency) => {
  const allKeys = Object.keys(data);
  const finalResp = {};
  allKeys.forEach(key => {
    finalResp[key] =
      Array.isArray(data[key]) && data[key][0]?.quote[currency]?.price;
  });
  return finalResp;
};
