/**
 * findCatalogTokens: tokens of our own coin catalogue matched by chain and
 * exact contract, for naming a token the wallet does not hold. The catalogue
 * is read once an hour; a slow or failed read never holds up the caller.
 */
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchCurrenciesAPI: jest.fn(),
}));

const {
  fetchCurrenciesAPI,
} = require('dok-wallet-blockchain-networks/service/dokApi');
const {
  CATALOG_TOKENS_TTL_MS,
  CATALOG_TOKENS_WAIT_MS,
  findCatalogTokens,
  resetCatalogTokens,
} = require('dok-wallet-blockchain-networks/service/catalogTokens');

const SOL_USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const BSC_USDT = '0x55d398326f99059fF775485246999027B3197955';
const catalogue = [
  {
    _id: '1',
    name: 'Tether',
    symbol: 'USDT',
    type: 'token',
    chain_name: 'solana',
    contractAddress: SOL_USDT,
    decimal: 6,
    icon: 'usdt.png',
  },
  {
    _id: '2',
    name: 'Tether USD',
    symbol: 'USDT',
    type: 'token',
    chain_name: 'binance_smart_chain',
    contractAddress: BSC_USDT,
    decimal: 18,
    icon: 'usdt-bsc.png',
  },
  {_id: '3', name: 'Solana', symbol: 'SOL', type: 'coin', chain_name: 'solana'},
];
const answer = coins => ({status: 200, data: {data: coins}});

describe('findCatalogTokens', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    resetCatalogTokens();
    fetchCurrenciesAPI.mockResolvedValue(answer(catalogue));
  });

  it('names a Solana token by its exact mint', async () => {
    await expect(
      findCatalogTokens({chainName: 'solana', contracts: [SOL_USDT]}),
    ).resolves.toEqual({
      [SOL_USDT]: {
        name: 'Tether',
        symbol: 'USDT',
        decimals: 6,
        icon: 'usdt.png',
      },
    });
    expect(fetchCurrenciesAPI).toHaveBeenCalledWith({
      status: true,
      ignoreLimit: true,
    });
  });

  it('never matches a mint that differs only in case, nor another chain', async () => {
    await expect(
      findCatalogTokens({
        chainName: 'solana',
        contracts: [SOL_USDT.toLowerCase(), BSC_USDT],
      }),
    ).resolves.toEqual({});
  });

  it('matches an EVM contract whatever its case', async () => {
    await expect(
      findCatalogTokens({
        chainName: 'binance_smart_chain',
        contracts: [BSC_USDT.toLowerCase()],
      }),
    ).resolves.toEqual({
      [BSC_USDT.toLowerCase()]: {
        name: 'Tether USD',
        symbol: 'USDT',
        decimals: 18,
        icon: 'usdt-bsc.png',
      },
    });
  });

  it('reads the catalogue once an hour', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
    await findCatalogTokens({chainName: 'solana', contracts: [SOL_USDT]});
    await findCatalogTokens({chainName: 'solana', contracts: [SOL_USDT]});
    expect(fetchCurrenciesAPI).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1000 + CATALOG_TOKENS_TTL_MS + 1);
    await findCatalogTokens({chainName: 'solana', contracts: [SOL_USDT]});
    expect(fetchCurrenciesAPI).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it('reads it again after a failure, and answers nothing meanwhile', async () => {
    fetchCurrenciesAPI.mockRejectedValueOnce(new Error('down'));
    await expect(
      findCatalogTokens({chainName: 'solana', contracts: [SOL_USDT]}),
    ).resolves.toEqual({});
    await expect(
      findCatalogTokens({chainName: 'solana', contracts: [SOL_USDT]}),
    ).resolves.toHaveProperty(SOL_USDT);
    expect(fetchCurrenciesAPI).toHaveBeenCalledTimes(2);
  });

  it('does not wait more than 3 s for the catalogue', async () => {
    jest.useFakeTimers();
    fetchCurrenciesAPI.mockReturnValue(new Promise(() => {}));
    const pending = findCatalogTokens({
      chainName: 'solana',
      contracts: [SOL_USDT],
    });
    jest.advanceTimersByTime(CATALOG_TOKENS_WAIT_MS);
    await expect(pending).resolves.toEqual({});
    expect(CATALOG_TOKENS_WAIT_MS).toBe(3000);
  });

  it('skips entries without a symbol or whole-number decimals', async () => {
    fetchCurrenciesAPI.mockResolvedValue(
      answer([
        {...catalogue[0], decimal: 'six'},
        {...catalogue[1], symbol: ''},
      ]),
    );
    await expect(
      findCatalogTokens({
        chainName: 'solana',
        contracts: [SOL_USDT],
      }),
    ).resolves.toEqual({});
    await expect(
      findCatalogTokens({
        chainName: 'binance_smart_chain',
        contracts: [BSC_USDT],
      }),
    ).resolves.toEqual({});
  });

  it('asks nothing when there is nothing to look up', async () => {
    await expect(
      findCatalogTokens({chainName: 'solana', contracts: []}),
    ).resolves.toEqual({});
    expect(fetchCurrenciesAPI).not.toHaveBeenCalled();
  });
});
