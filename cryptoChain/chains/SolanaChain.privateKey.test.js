/**
 * The two forms of a Solana key: 64 bytes in base58, and the 32-byte seed in
 * hex that Android saved for an address with an own path.
 *
 * Runner: node-env jest config (same as SolanaChain.signMessage).
 */
jest.mock('myWallet/wallet.service', () => ({createWallet: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: true,
  config: {},
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  withRpcSessionFetch: jest.fn(f => f),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'http://localhost'),
  getFreeRPCUrl: jest.fn(() => 'http://localhost'),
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

import {Keypair} from '@solana/web3.js';
import bs58 from 'bs58';
import {Buffer} from 'buffer';
import {SolanaChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain';

const seed = Buffer.from('22'.repeat(32), 'hex');
const own = Keypair.fromSeed(Uint8Array.from(seed));

it.each([
  ['base58', bs58.encode(own.secretKey)],
  ['hex', seed.toString('hex')],
])('takes a key in %s', (_, privateKey) => {
  const chain = SolanaChain();
  expect(chain.isValidPrivateKey({privateKey})).toBe(true);
  expect(chain.createWalletByPrivateKey({privateKey}).address).toBe(
    own.publicKey.toBase58(),
  );
});

it.each(['', 'abc', '22'.repeat(31), bs58.encode(seed)])(
  'refuses %j',
  privateKey => {
    expect(SolanaChain().isValidPrivateKey({privateKey})).toBe(false);
  },
);
