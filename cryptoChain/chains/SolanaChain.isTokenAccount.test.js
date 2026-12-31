/**
 * A token payment to a token account instead of a wallet. The usual token
 * accounts are refused as addresses already; these have a key of their own.
 *
 * Runner: node-env jest config (same as SolanaChain.sendRawTransaction).
 */
import {Connection, PublicKey, SystemProgram} from '@solana/web3.js';
import {TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {SolanaChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain';
import {refuseZeroReceiver} from 'dok-wallet-blockchain-networks/helper/zeroAddress';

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
  getPremiumRPCUrl: jest.fn(() => 'http://localhost'),
  getFreeRPCUrl: jest.fn(() => ['http://second']),
}));
jest.mock('dok-wallet-blockchain-networks/service/solflare', () => ({
  getSolanaContract: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  getStakingByChain: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/stakeWiz', () => ({
  StakeWiz: {},
}));
jest.mock('nanoid', () => ({nanoid: () => 'test-id'}));

const ADDRESS = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
let getAccountInfo;
const ask = () => SolanaChain().isTokenAccount({address: ADDRESS});

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  getAccountInfo = jest.spyOn(Connection.prototype, 'getAccountInfo');
});
afterEach(() => jest.restoreAllMocks());

it.each([
  ['an account of a token', {owner: TOKEN_PROGRAM_ID}, true],
  ['an account of a Token-2022 token', {owner: TOKEN_2022_PROGRAM_ID}, true],
  ['a wallet', {owner: SystemProgram.programId}, false],
  [
    // It owns token accounts, and its signers can pay from them.
    'a shared (multisig) wallet',
    // eslint-disable-next-line no-undef
    {owner: TOKEN_PROGRAM_ID, data: Buffer.alloc(355)},
    false,
  ],
  ['an account of another program', {owner: PublicKey.default}, false],
  ['a new wallet, not on the network yet', null, false],
])('%s', async (_, info, expected) => {
  getAccountInfo.mockResolvedValue(info);
  await expect(ask()).resolves.toBe(expected);
});

it('asks the next node, and stops no payment when none answers', async () => {
  getAccountInfo
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({owner: TOKEN_PROGRAM_ID});
  await expect(ask()).resolves.toBe(true);
  getAccountInfo.mockRejectedValue(new Error('timeout'));
  await expect(ask()).resolves.toBe(false);
});

// See zeroAddress.test.js: nobody has the key of the address of zeros.
it('refuses the address of zeros as a receiver, and no other', () => {
  const isValid = address => SolanaChain().isValidAddress({address});
  expect(isValid(PublicKey.default.toBase58())).toBe(false);
  expect(isValid('1'.repeat(32))).toBe(false);
  expect(isValid(ADDRESS)).toBe(true);
  expect(isValid('hello')).toBe(false);
  expect(isValid(undefined)).toBe(false);
  const refuse = to => () => refuseZeroReceiver({chain: SolanaChain(), to});
  expect(refuse('1'.repeat(32))).toThrow(/address of zeros/);
  [ADDRESS, 'hello', undefined].forEach(to => expect(refuse(to)).not.toThrow());
});
