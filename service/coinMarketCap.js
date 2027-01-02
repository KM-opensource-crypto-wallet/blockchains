import {CoinMarketCapAPI} from 'dok-wallet-blockchain-networks/config/coinMarketCap';
import {toPricedTicker} from 'dok-wallet-blockchain-networks/helper/tokenTicker';
import dayjs from 'dayjs';

// How long one coin's price is used again before it is asked anew.
const PRICE_AGE_LIMIT_MINUTES = 5;

// Known prices, per currency and symbol: {USD: {ETH: {price, readAt}}}. A
// price is never used for another currency than the one it was asked in.
const knownPrices = {};

/** What getPrice gives when the prices could not be read: compare with ===. */
export const NO_PRICES = Object.freeze({});

/**
 * Prices of `symbol` (one symbol, or several joined by commas) in `currency`,
 * by symbol as it was asked. One coin's price is used again for a few minutes;
 * a list is always asked anew. NO_PRICES when the prices cannot be read.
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
    const askedSymbols = symbol.split(',').map(s => s.trim());
    const cleanedSymbols = askedSymbols
      .map(s =>
        toPricedTicker(s)
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, ''),
      )
      .filter(Boolean)
      .filter((v, i, arr) => arr.indexOf(v) === i) // remove duplicates
      .join(',');
    if (!cleanedSymbols) {
      return {};
    }
    const resp = await CoinMarketCapAPI.get('/cryptocurrency/quotes/latest', {
      params: {symbol: cleanedSymbols, convert: currency},
    });
    const quotes = formatCurrencyPrice(resp?.data?.data, currency);
    const prices = {...quotes};
    // The answer names cbBTC as CBBTC. Only the case may differ: with its signs
    // taken out, USD₮0 would get the price of another coin, USD0.
    askedSymbols.forEach(asked => {
      const price = quotes[toPricedTicker(asked).toUpperCase()];
      if (price) {
        prices[asked] = price;
      }
    });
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
    return NO_PRICES;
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
