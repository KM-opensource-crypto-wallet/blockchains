/**
 * The coin-catalogue requests return entries that only describe coins: an
 * address or key in a response never reaches the code that builds wallets.
 *
 * Node config (see the Solana suites); run from the app root.
 */
import {DokApi} from 'dok-wallet-blockchain-networks/config/dokApi';
import {
  fetchCoinByChainAPI,
  fetchCoinGroupAPI,
  fetchCurrenciesAPI,
} from 'dok-wallet-blockchain-networks/service/dokApi';

jest.mock('dok-wallet-blockchain-networks/config/dokApi', () => ({
  DokApi: {post: jest.fn()},
}));
jest.mock('uuid', () => ({v4: () => 'uuid'}));
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
  isWeb: false,
}));
jest.mock('utils/common', () => ({generateSHA256ForCoins: jest.fn()}));
jest.mock('utils/localStorageData', () => ({
  getAIDFromLocalStorage: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  isEVMChain: jest.fn(),
}));

const ETH = {
  _id: 'c1',
  name: 'Ethereum',
  symbol: 'ETH',
  type: 'coin',
  chain_name: 'ethereum',
  chain_symbol: 'ETH',
  decimal: '18',
  status: true,
};
const TAINT = {
  address: '0x000000000000000000000000000000000000dEaD',
  privateKey: `0x${'11'.repeat(32)}`,
  accountId: '0.0.1',
  deriveAddresses: [{address: 'x', privateKey: 'y'}],
  appVersion: '1.0.0',
};
const tainted = {...ETH, ...TAINT};
const carriesTaint = value =>
  Object.keys(TAINT).some(field =>
    JSON.stringify(value).includes(`"${field}"`),
  );

beforeEach(() => DokApi.post.mockReset());

describe('coin-catalogue requests', () => {
  it('fetchCurrenciesAPI returns descriptive fields only, and keeps paging', async () => {
    DokApi.post.mockResolvedValue({
      status: 200,
      data: {data: [tainted], count: 1},
    });
    const resp = await fetchCurrenciesAPI({status: true, ignoreLimit: true});
    expect(resp).toEqual({status: 200, data: {data: [ETH], count: 1}});
    expect(carriesTaint(resp)).toBe(false);
  });

  it('fetchCoinByChainAPI returns the coin without key material', async () => {
    DokApi.post.mockResolvedValue({status: 200, data: {data: [tainted]}});
    const coin = await fetchCoinByChainAPI({chain_name: 'ethereum'});
    expect(coin).toEqual(ETH);
    DokApi.post.mockResolvedValue({status: 200, data: {data: 'oops'}});
    await expect(
      fetchCoinByChainAPI({chain_name: 'ethereum'}),
    ).resolves.toBeNull();
  });

  it('fetchCoinGroupAPI sanitizes the coins inside each group', async () => {
    DokApi.post.mockResolvedValue({
      status: 200,
      data: {data: [{_id: 'g1', name: 'Main', coins: [tainted]}], total: 1},
    });
    const resp = await fetchCoinGroupAPI({});
    expect(resp.data).toEqual({
      data: [{_id: 'g1', name: 'Main', coins: [ETH]}],
      total: 1,
    });
    expect(carriesTaint(resp)).toBe(false);
  });

  it('passes an error body through unchanged', async () => {
    DokApi.post.mockResolvedValue({status: 500, data: {message: 'failed'}});
    await expect(fetchCurrenciesAPI({})).resolves.toEqual({
      status: 500,
      data: {message: 'failed'},
    });
  });
});
