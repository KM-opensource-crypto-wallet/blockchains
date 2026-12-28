/**
 * The stake accounts of a wallet come from the node; StakeWiz only gives the
 * names. Without it the stakes must still show.
 *
 * Runner: node-env jest config (same as SolanaChain.sendRawTransaction).
 */
import {Connection, PublicKey} from '@solana/web3.js';
import {getStakeActivation} from '@anza-xyz/solana-rpc-get-stake-activation';
import {SolanaChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain';
import {StakeWiz} from 'dok-wallet-blockchain-networks/service/stakeWiz';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: true,
  config: {},
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  isSwapBlockingError: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  withRpcSessionFetch: jest.fn(f => f),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'http://localhost'),
  getPremiumRPCUrl: jest.fn(() => 'http://localhost'),
  getFreeRPCUrl: jest.fn(() => []),
}));
jest.mock('dok-wallet-blockchain-networks/service/solflare', () => ({
  getSolanaContract: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  getStakingByChain: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/stakeWiz', () => ({
  StakeWiz: {getListOfValidator: jest.fn()},
}));
jest.mock('@anza-xyz/solana-rpc-get-stake-activation', () => ({
  getStakeActivation: jest.fn(),
}));
jest.mock('nanoid', () => ({nanoid: () => 'test-id'}));

const VOTER = 'Vote111111111111111111111111111111111111111';
const STAKE = new PublicKey('Stake11111111111111111111111111111111111111');
let accounts;
const read = async () =>
  (await SolanaChain().getStaking({address: 'me'})).map(item => [
    item.validatorInfo.name,
    item.amount,
    item.status,
  ]);

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  accounts = jest
    .spyOn(Connection.prototype, 'getParsedProgramAccounts')
    .mockResolvedValue([
      {
        pubkey: STAKE,
        account: {
          lamports: 5000000000,
          data: {parsed: {info: {stake: {delegation: {voter: VOTER}}}}},
        },
      },
    ]);
  getStakeActivation.mockResolvedValue({status: 'active'});
  StakeWiz.getListOfValidator.mockResolvedValue({
    data: [{vote_identity: VOTER, name: 'Known'}],
  });
});
afterEach(() => jest.restoreAllMocks());

it('names the stakes', async () => {
  expect(await read()).toEqual([['Known', 5000000000, 'active']]);
});

it.each([
  ['does not answer', () => Promise.reject(new Error('timeout'))],
  ['answers without a list', async () => undefined],
])('shows the stakes also when the list of names %s', async (_, answer) => {
  StakeWiz.getListOfValidator.mockImplementation(answer);
  expect(await read()).toEqual([[VOTER, 5000000000, 'active']]);
});

it('says that the stakes could not be read, not that there are none', async () => {
  accounts.mockRejectedValue(new Error('timeout'));
  await expect(read()).rejects.toThrow('timeout');
});
