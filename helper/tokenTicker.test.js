/**
 * A token that reuses the ticker of a listed coin of its network is not
 * priced by that ticker.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tokenTicker.test.js
 */
import {
  isTickerTakenByListedCoin,
  sameContract,
} from 'dok-wallet-blockchain-networks/helper/tokenTicker';

jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  isEVMChain: chain => ['ethereum', 'binance_smart_chain'].includes(chain),
}));

jest.mock('dok-wallet-blockchain-networks/config/config', () => {
  const {CHAIN_CONFIG} = jest.requireActual(
    'dok-wallet-blockchain-networks/config/config',
  );
  return {
    TOKEN_CONTRACTS: {
      ethereum: CHAIN_CONFIG.ethereum.token_contracts.production,
      tron: CHAIN_CONFIG.tron.token_contracts.production,
    },
  };
});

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

describe('sameContract', () => {
  // USDT on TON, as the list, a wallet and the explorer write it.
  const FORMS = [
    'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs',
    'UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p',
    '0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe',
  ];

  it('knows a TON account in each of its forms', () => {
    FORMS.forEach(a =>
      FORMS.forEach(b => expect(sameContract(a, b, 'ton')).toBe(true)),
    );
    const other = `0:${'11'.repeat(32)}`;
    expect(sameContract(FORMS[0], other, 'ton')).toBe(false);
    expect(sameContract('not an address', FORMS[0], 'ton')).toBe(false);
    expect(sameContract('one text', ' one text ', 'ton')).toBe(true);
  });

  it('compares the letters exactly, but not on EVM networks', () => {
    expect(sameContract('0xAb', '0xaB', 'ethereum')).toBe(true);
    expect(sameContract('TAb', 'TaB', 'tron')).toBe(false);
    expect(sameContract(undefined, undefined, 'ton')).toBe(false);
  });
});

describe('TOKEN_CONTRACTS', () => {
  it('names the contracts of the main networks, and none of a test network', () => {
    const {IS_SANDBOX, TOKEN_CONTRACTS} = jest.requireActual(
      'dok-wallet-blockchain-networks/config/config',
    );
    expect(TOKEN_CONTRACTS).toEqual({
      ethereum: IS_SANDBOX
        ? {}
        : {
            USDT: USDT_ETH.toLowerCase(),
            USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
          },
      tron: IS_SANDBOX ? {} : {USDT: USDT_TRON},
    });
  });
});

describe('isTickerTakenByListedCoin', () => {
  it('knows the real USDT when the list names another contract', () => {
    const changedList = [token()];
    expect(isTickerTakenByListedCoin(token(), changedList)).toBe(true);
    expect(
      isTickerTakenByListedCoin(
        token({contractAddress: USDT_ETH}),
        changedList,
      ),
    ).toBe(false);
  });

  it('accepts a bridged token only when the list has its contract', () => {
    const contractAddress = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174';
    const bridged = token({symbol: 'USDC.e', chain_name: 'polygon'});
    const usdc = {symbol: 'USDC', chain_name: 'ethereum'};
    const list = [usdc, {...bridged, contractAddress}];
    expect(isTickerTakenByListedCoin({...bridged, contractAddress}, list)).toBe(
      false,
    );
    expect(isTickerTakenByListedCoin(bridged, list)).toBe(true);
    expect(isTickerTakenByListedCoin(bridged, [usdc])).toBe(true);
    expect(isTickerTakenByListedCoin(bridged, [])).toBe(true);
  });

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
    expect(isTickerTakenByListedCoin(token({symbol: 'ABC'}), [])).toBe(false);
    expect(isTickerTakenByListedCoin(null, listed)).toBe(false);
    expect(isTickerTakenByListedCoin(token({symbol: undefined}), listed)).toBe(
      false,
    );
  });
});
