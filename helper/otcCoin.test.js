/**
 * The server refuses an OTC request with an empty field.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/otcCoin.test.js
 */
import {getOtcCoin} from 'dok-wallet-blockchain-networks/helper/otcCoin';

describe('getOtcCoin', () => {
  it('names the chosen coin', () => {
    expect(
      getOtcCoin({
        options: {chain_name: 'bitcoin', symbol: 'BTC', walletAddress: 'bc1q'},
      }),
    ).toEqual({chain: 'bitcoin', asset: 'BTC', walletAddress: 'bc1q'});
  });

  it('leaves no field empty for "Other"', () => {
    const coin = getOtcCoin({label: 'Other', options: {title: 'Other'}});
    expect(Object.values(coin).every(Boolean)).toBe(true);
    expect(coin.asset).toBe('Other');
  });
});
