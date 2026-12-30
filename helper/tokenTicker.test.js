/**
 * A token that reuses the ticker of a listed coin of its network is not
 * priced by that ticker.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tokenTicker.test.js
 */
import {isTickerTakenByListedCoin} from 'dok-wallet-blockchain-networks/helper/tokenTicker';

jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  isEVMChain: chain => ['ethereum', 'binance_smart_chain'].includes(chain),
}));

const USDT_ETH = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const USDT_TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const listed = [
  {_id: 'a1', symbol: 'ETH', chain_name: 'ethereum', type: 'coin'},
  {
    _id: 'a2',
    symbol: 'USDT',
    chain_name: 'ethereum',
    contractAddress: USDT_ETH,
  },
  {_id: 'a3', symbol: 'USDT', chain_name: 'tron', contractAddress: USDT_TRON},
  {_id: 'a4', symbol: 'TRX', chain_name: 'tron', type: 'coin'},
  null,
];
const token = change => ({
  _id: 'user-token',
  symbol: 'USDT',
  chain_name: 'ethereum',
  contractAddress: '0x1111111111111111111111111111111111111111',
  ...change,
});

describe('isTickerTakenByListedCoin', () => {
  it('flags a token with a listed ticker and another contract on that network', () => {
    expect(isTickerTakenByListedCoin(token(), listed)).toBe(true);
    expect(isTickerTakenByListedCoin(token({symbol: ' usdt '}), listed)).toBe(
      true,
    );
    expect(
      isTickerTakenByListedCoin(
        token({
          chain_name: 'tron',
          contractAddress: 'TXfake1111111111111111111111111111',
        }),
        listed,
      ),
    ).toBe(true);
  });

  it("flags a token that uses the ticker of the network's own coin", () => {
    expect(isTickerTakenByListedCoin(token({symbol: 'ETH'}), listed)).toBe(
      true,
    );
    expect(
      isTickerTakenByListedCoin(
        token({symbol: 'TRX', chain_name: 'tron', contractAddress: 'TXfake'}),
        listed,
      ),
    ).toBe(true);
  });

  it('accepts the listed coin itself, by its contract', () => {
    expect(
      isTickerTakenByListedCoin(token({contractAddress: USDT_ETH}), listed),
    ).toBe(false);
    expect(
      isTickerTakenByListedCoin(
        token({contractAddress: USDT_ETH.toLowerCase()}),
        listed,
      ),
    ).toBe(false);
    expect(
      isTickerTakenByListedCoin(
        token({chain_name: 'tron', contractAddress: USDT_TRON}),
        listed,
      ),
    ).toBe(false);
  });

  // Only the contract says which token it is.
  it('flags a token that has only the id of the listed coin', () => {
    expect(isTickerTakenByListedCoin(token({_id: 'a2'}), listed)).toBe(true);
    expect(
      isTickerTakenByListedCoin(token({_id: 'a1', symbol: 'ETH'}), listed),
    ).toBe(true);
    expect(
      isTickerTakenByListedCoin(
        token({_id: 'a2', contractAddress: USDT_ETH}),
        listed,
      ),
    ).toBe(false);
  });

  it('compares contracts exactly on networks where letter case matters', () => {
    expect(
      isTickerTakenByListedCoin(
        token({chain_name: 'tron', contractAddress: USDT_TRON.toLowerCase()}),
        listed,
      ),
    ).toBe(true);
  });

  it('leaves alone a ticker that is not listed on that network', () => {
    expect(isTickerTakenByListedCoin(token({symbol: 'PEPE'}), listed)).toBe(
      false,
    );
    // The same ticker listed on other networks only (a bridged token).
    expect(
      isTickerTakenByListedCoin(
        token({chain_name: 'binance_smart_chain'}),
        listed,
      ),
    ).toBe(false);
  });

  it("never flags a network's own coin or incomplete input", () => {
    expect(
      isTickerTakenByListedCoin(
        {_id: 'x', symbol: 'ETH', chain_name: 'ethereum'},
        listed,
      ),
    ).toBe(false);
    expect(isTickerTakenByListedCoin(token(), undefined)).toBe(false);
    expect(isTickerTakenByListedCoin(token(), [])).toBe(false);
    expect(isTickerTakenByListedCoin(null, listed)).toBe(false);
    expect(isTickerTakenByListedCoin(token({symbol: undefined}), listed)).toBe(
      false,
    );
  });
});
