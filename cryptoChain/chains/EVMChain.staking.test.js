/**
 * What is staked with the EVM providers. A node that cannot read any of them
 * is no answer: the next node is asked, and after the last one it fails.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.staking.test.js
 */
import {EvmStakingProvider} from 'dok-wallet-blockchain-networks/service/stakingProvider';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';

jest.mock('redux/store', () => ({store: {dispatch: jest.fn()}}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {
    getlistOfProviders: jest.fn(),
    getEstimateFeeForStaking: jest.fn(),
  },
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => ''),
  getPremiumRPCUrl: jest.fn(() => ''),
  getFreeRPCUrl: jest.fn(() => ['https://free1.test', 'https://free2.test']),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  getRpcSessionHeaders: jest.fn(async () => null),
  isRpcProxyUrl: jest.fn(() => false),
  refreshSessionForReplay: jest.fn(async () => ''),
}));

const row = (name, stakedAmountRaw) => ({name, stakedAmountRaw});
const unread = name => ({name, isUnread: true});
const read = async () =>
  (
    await EVMChain('ethereum').getStaking({
      address: '0x1',
      contractAddress: '0x2',
    })
  ).map(item => [item.validatorInfo.name, item.amount, !!item.isUnread]);

beforeEach(() => {
  EvmStakingProvider.getlistOfProviders.mockReset();
  ['error', 'log', 'warn'].forEach(name =>
    jest.spyOn(console, name).mockImplementation(() => {}),
  );
});
afterEach(() => jest.restoreAllMocks());

it('keeps those that could not be read apart from those without a stake', async () => {
  EvmStakingProvider.getlistOfProviders.mockResolvedValue([
    row('Aave', '1000000'),
    row('Spark', '0'),
    unread('Morpho'),
  ]);
  expect(await read()).toEqual([
    ['Aave', '1000000', false],
    ['Morpho', undefined, true],
  ]);
});

it('keeps one that only has coins waiting for their payout', async () => {
  EvmStakingProvider.getlistOfProviders.mockResolvedValue([
    {...row('Maple', '0'), waitingAmount: '2500000'},
    {...row('Spark', '0'), waitingAmount: '0'},
  ]);
  const staking = await EVMChain('ethereum').getStaking({
    address: '0x1',
    contractAddress: '0x2',
  });
  expect(staking.map(item => item.waitingAmount)).toEqual(['2500000']);
});

it('asks the next node when one can read none', async () => {
  EvmStakingProvider.getlistOfProviders
    .mockResolvedValueOnce([unread('Aave'), unread('Morpho')])
    .mockResolvedValueOnce([row('Aave', '1000000'), row('Morpho', '0')]);
  expect(await read()).toEqual([['Aave', '1000000', false]]);
});

it('fails when no node can read any', async () => {
  EvmStakingProvider.getlistOfProviders.mockResolvedValue([unread('Aave')]);
  await expect(read()).rejects.toThrow();
});

it('is empty for a token without providers', async () => {
  EvmStakingProvider.getlistOfProviders.mockResolvedValue([]);
  expect(await read()).toEqual([]);
});
