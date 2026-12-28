/**
 * The staking rewards of a Cardano address: Koios keeps them on the stake
 * address, which is the second half of the payment address.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/CardanoChain.rewards.test.js
 */
const mockPost = jest.fn();
const mockMeshLoaded = jest.fn();
jest.mock('axios', () => ({
  create: () => ({interceptors: {request: {use: () => {}}}}),
  post: (...args) => mockPost(...args),
}));
jest.mock('@meshsdk/core', () => ({
  // Large: a refresh must not need it.
  get KoiosProvider() {
    return mockMeshLoaded();
  },
}));
jest.mock('dok-wallet-blockchain-networks/service/cardanoChain', () => ({
  CardanoChainService: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  buildScanProxyUrl: () => 'https://koios.test/api/v1',
  rpcSessionAdapter: jest.fn(),
}));

const {
  CardanoChain,
} = require('dok-wallet-blockchain-networks/cryptoChain/chains/CardanoChain');

// The examples of CIP-19: one key pair, with and without a stake part.
const BASE =
  'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x';
const ENTERPRISE = 'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8';
const STAKE = 'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw';

const rewards = address => CardanoChain().getStakingBalance({address});

beforeEach(() => {
  mockPost.mockReset();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => console.error.mockRestore());

it('reads the rewards of the stake address', async () => {
  mockPost.mockResolvedValue({
    data: [{stake_address: STAKE, rewards_available: '1234567'}],
  });
  await expect(rewards(BASE)).resolves.toEqual({stakingBalance: '1234567'});
  expect(mockPost).toHaveBeenCalledWith(
    '/account_info',
    {_stake_addresses: [STAKE]},
    expect.objectContaining({baseURL: 'https://koios.test/api/v1'}),
  );
  expect(mockMeshLoaded).not.toHaveBeenCalled();
});

it('is 0 for an address that was never staked', async () => {
  mockPost.mockResolvedValue({data: []});
  await expect(rewards(BASE)).resolves.toEqual({stakingBalance: '0'});
});

it('asks nothing for an address without a stake part', async () => {
  await expect(rewards(ENTERPRISE)).resolves.toEqual({stakingBalance: '0'});
  expect(mockPost).not.toHaveBeenCalled();
});

it.each([
  ['the server does not answer', () => Promise.reject(new Error('timeout'))],
  ['the answer is a page', async () => ({data: '<html></html>'})],
  ['the amount is missing', async () => ({data: [{stake_address: STAKE}]})],
  [
    'the answer is about another address',
    async () => ({
      data: [{stake_address: 'stake1other', rewards_available: '5'}],
    }),
  ],
])('is an error, not 0, when %s', async (_, answer) => {
  mockPost.mockImplementation(answer);
  await expect(rewards(BASE)).rejects.toBeDefined();
});
