import configureMockStore from 'redux-mock-store';
import {thunk} from 'redux-thunk';
import {selectUserCoins} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {
  checkNewsAvailable,
  searchAndAddCoins,
  setNewsMessage,
} from 'dok-wallet-blockchain-networks/redux/currency/currencySlice';
import {
  fetchCurrenciesAPI,
  getNewsAPI,
} from 'dok-wallet-blockchain-networks/service/dokApi';

// currencySlice reaches the network and the wallet selectors; neither is under
// test here - only which coin `currency` resolves to.
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchCoinGroupAPI: jest.fn(),
  fetchCurrenciesAPI: jest.fn(),
  getNewsAPI: jest.fn(),
}));

jest.mock(
  'dok-wallet-blockchain-networks/redux/wallets/walletsSelector',
  () => ({
    selectAllCoinsWalletByMnemonic: jest.fn(() => []),
    selectAllCoinWithIsInWalletSymbol: jest.fn(() => []),
    selectUserCoins: jest.fn(() => []),
  }),
);

jest.mock('utils/toast', () => ({showToast: jest.fn()}));

const mockStore = configureMockStore([thunk]);

const eth = {_id: 'c1', chain_name: 'ethereum', symbol: 'ETH', type: 'coin'};
const steth = {
  _id: 'c2',
  chain_name: 'ethereum',
  symbol: 'stETH',
  type: 'token',
};

const resolve = (currency, contract) =>
  mockStore({}).dispatch(searchAndAddCoins({currency, contract})).unwrap();

describe('searchAndAddCoins currency matching', () => {
  beforeEach(() => {
    selectUserCoins.mockReturnValue([eth, steth]);
  });

  it('matches the legacy upper-case currency form', async () => {
    await expect(resolve('ethereum:ETH')).resolves.toEqual({coinId: 'c1'});
  });

  it('matches a lower-cased coin slug, which never equalled the symbol before', async () => {
    await expect(resolve('ethereum:eth')).resolves.toEqual({coinId: 'c1'});
  });

  it('matches a mixed-case token symbol from a lower-cased slug', async () => {
    await expect(resolve('ethereum:steth')).resolves.toEqual({coinId: 'c2'});
  });

  it('is case-insensitive on the chain name too', async () => {
    await expect(resolve('Ethereum:eth')).resolves.toEqual({coinId: 'c1'});
  });
});

// Anyone can make a token with the symbol of another one.
describe('searchAndAddCoins with two tokens of one symbol', () => {
  const REAL = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const OTHER = `0x${'1'.repeat(40)}`;
  const usdt = (_id, contractAddress) => ({
    _id,
    chain_name: 'ethereum',
    symbol: 'USDT',
    type: 'token',
    contractAddress,
  });

  beforeEach(() => {
    selectUserCoins.mockReturnValue([eth, usdt('o', OTHER), usdt('r', REAL)]);
  });

  it('takes the one the link names by its contract', async () => {
    const link = resolve('ethereum:usdt', REAL.toLowerCase());
    await expect(link).resolves.toEqual({coinId: 'r'});
  });

  it('takes neither when the link does not say which one', async () => {
    await expect(resolve('ethereum:usdt')).resolves.toEqual({isUnclear: true});
  });

  it('reads a symbol with ":" in full', async () => {
    selectUserCoins.mockReturnValue([
      {...usdt('t1', REAL), symbol: 'A'},
      {...usdt('t2', OTHER), symbol: 'A:B'},
    ]);
    expect(await resolve('ethereum:a:b')).toEqual({coinId: 't2'});
  });

  it('never takes the coin of the network for a contract', async () => {
    fetchCurrenciesAPI.mockResolvedValue({data: {data: []}});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(resolve('ethereum:eth', REAL)).rejects.toMatchObject({
      message: 'Currency not found in the selected wallet',
    });
    console.error.mockRestore();
  });
});

// What the "Add Coins" window offers for a link to a coin the wallet lacks.
describe('searchAndAddCoins missing coins', () => {
  const offered = async (currency, catalogue, contract) => {
    fetchCurrenciesAPI.mockImplementation(async ({search}) => ({
      data: {data: catalogue(search)},
    }));
    const store = mockStore({});
    await store.dispatch(searchAndAddCoins({currency, contract}));
    return store
      .getActions()
      .filter(action => action.type === 'currency/setMissingCoins')
      .map(action => action.payload.map(coin => coin._id));
  };
  const catalogue = search =>
    ({
      ethereum: [eth],
      eth: [eth],
      steth: [steth],
    }[search] || []);

  beforeEach(() => {
    selectUserCoins.mockReturnValue([]);
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  // "500 XYZ" must not become an offer to send 500 ETH.
  it('offers nothing for an unknown token, not the coin of its network', async () => {
    await expect(offered('ethereum:xyz', catalogue)).resolves.toEqual([[]]);
    selectUserCoins.mockReturnValue([eth]);
    await expect(offered('ethereum:xyz', catalogue)).resolves.toEqual([[]]);
  });

  it('offers the coin of the network when the link asks for it', async () => {
    await expect(offered('ethereum:eth', catalogue)).resolves.toEqual([['c1']]);
  });

  it('offers only the token with the contract of the link', async () => {
    const real = {...steth, contractAddress: `0x${'a'.repeat(40)}`};
    const other = {...steth, _id: 'c3', contractAddress: `0x${'b'.repeat(40)}`};
    const both = search => (search === 'steth' ? [real, other] : [eth]);
    await expect(
      offered('ethereum:steth', both, other.contractAddress),
    ).resolves.toEqual([['c1', 'c3']]);
    await expect(
      offered('ethereum:steth', both, `0x${'c'.repeat(40)}`),
    ).resolves.toEqual([[]]);
    // Not said which one: no guess.
    await expect(offered('ethereum:steth', both)).resolves.toEqual([[]]);
  });

  it('offers a known token together with the coin that pays its fee', async () => {
    await expect(offered('ethereum:steth', catalogue)).resolves.toEqual([
      ['c1', 'c2'],
    ]);
  });
});

describe('checkNewsAvailable', () => {
  const KEY = 'ios_0.0.45_1';
  const ask = async () => {
    const store = mockStore({});
    const asked = store.dispatch(checkNewsAvailable({key: KEY})).unwrap();
    await asked;
    return store
      .getActions()
      .filter(action => action.type === setNewsMessage.type)
      .map(action => action.payload);
  };

  it('shows the news of this version only', async () => {
    getNewsAPI.mockResolvedValue({
      data: [
        {key: 'other', message: 'no'},
        {key: KEY, message: 'Hello'},
      ],
    });
    await expect(ask()).resolves.toEqual(['Hello']);
  });

  it('no news is an answer', async () => {
    getNewsAPI.mockResolvedValue({data: []});
    await expect(ask()).resolves.toEqual([]);
  });

  it('rejects without an answer, so it is asked again', async () => {
    getNewsAPI.mockRejectedValue(new Error('Network Error'));
    await expect(ask()).rejects.toMatchObject({message: 'Network Error'});
    getNewsAPI.mockResolvedValue({data: '<html>'});
    await expect(ask()).rejects.toMatchObject({
      message: 'The server sent no news list',
    });
  });
});
