/**
 * The address of a server can hold the key of the user who added it. When a
 * server fails, the logs name its host only.
 *
 * Runner: node-env jest config:
 *   npx jest --config '{"testEnvironment":"node","testMatch":["**\/serverAddressInLogs.test.js"]}'
 */
import {Buffer} from 'buffer';
import {JsonRpcProvider} from 'ethers';
import {ApiPromise} from '@polkadot/api';
import {
  Keypair,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';
import {FilecoinChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/FilecoinChain';
import {PolkadotChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain';
import {SolanaChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain';
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';

const mockAddress = 'https://node.example/v3/0123456789abcdef-key';
const KEY = '0123456789abcdef-key';

jest.mock('filecoin.js', () => ({
  HttpJsonRpcConnector: class {},
  LotusClient: class {},
  LotusWalletProvider: class {
    getBalance = async () => {
      throw new Error('offline');
    };
  },
}));
jest.mock('services/logger', () => ({
  logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn()},
  addBreadcrumb: jest.fn(),
  captureError: jest.fn(),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('utils/wlData', () => ({WL_APP_NAME: 'KIML Wallet'}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  customFetchWithTimeout: async () => {
    throw new Error('offline');
  },
  isSwapBlockingError: () => false,
  parseBalance: value => value,
}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({}));
jest.mock('dok-wallet-blockchain-networks/service/solflare', () => ({}));
jest.mock('dok-wallet-blockchain-networks/service/stakeWiz', () => ({
  StakeWiz: {},
}));
jest.mock('nanoid', () => ({nanoid: () => 'test-id'}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: () => mockAddress,
  getFreeRPCUrl: () => [mockAddress],
  getRPCUrl: () => mockAddress,
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => {
  const offline = async () => {
    throw new Error('offline');
  };
  return {
    buildRpcProxyUrl: () => null,
    buildScanProxyUrl: () => null,
    getRpcSessionHeaders: async () => null,
    isRpcProxyUrl: () => false,
    refreshSessionForReplay: async () => '',
    rpcSessionAdapter: offline,
    withRpcSessionFetch: ask => ask,
  };
});

const ADDRESS = {
  solana: 'Vote111111111111111111111111111111111111111',
  tron: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  polkadot: '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5',
  filecoin: 'f1ydrwynitbbfs5ckb7c3qna5cu25quxetfc6nsdy',
};

// Pays only its own fee.
const solanaKey = Keypair.generate();
const solanaTransaction = Buffer.from(
  new VersionedTransaction(
    new TransactionMessage({
      payerKey: solanaKey.publicKey,
      recentBlockhash: ADDRESS.solana,
      instructions: [],
    }).compileToV0Message(),
  ).serialize(),
).toString('base64');

let lines;
beforeEach(() => {
  lines = [];
  ['log', 'warn', 'error'].forEach(level =>
    jest
      .spyOn(console, level)
      .mockImplementation((...parts) => lines.push(parts.map(String))),
  );
  jest
    .spyOn(JsonRpcProvider.prototype, 'send')
    .mockRejectedValue(new Error('offline'));
  jest
    .spyOn(JsonRpcProvider.prototype, '_send')
    .mockRejectedValue(new Error('offline'));
  jest.spyOn(ApiPromise, 'create').mockRejectedValue(new Error('offline'));
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
});
afterEach(() => {
  jest.restoreAllMocks();
});

it.each([
  [
    'EVM',
    () =>
      EVMChain('ethereum').isNftContract({
        contractAddress: '0x2222222222222222222222222222222222222222',
      }),
  ],
  ['Solana', () => SolanaChain().getBalance({address: ADDRESS.solana})],
  [
    'Solana, the fee of a site',
    () =>
      SolanaChain().estimateWalletConnectFee({
        transactions: [solanaTransaction],
        account: solanaKey.publicKey.toBase58(),
      }),
  ],
  [
    'Solana, the preview of a site',
    () =>
      SolanaChain().simulateWalletConnectTransactions({
        transactions: [solanaTransaction],
      }),
  ],
  [
    'Solana, a payment',
    () =>
      SolanaChain().sendRawTransaction({
        payload: {signTypeData: {transaction: solanaTransaction}},
        privateKey: Buffer.from(solanaKey.secretKey.slice(0, 32)).toString(
          'hex',
        ),
      }),
  ],
  ['Tron', () => TronChain().getBalance({address: ADDRESS.tron})],
  ['Polkadot', () => PolkadotChain().getBalance({address: ADDRESS.polkadot})],
  [
    'Filecoin',
    () => FilecoinChain('filecoin').getBalance({address: ADDRESS.filecoin}),
  ],
])('%s names the host of a server that fails, not its key', async (_, ask) => {
  await Promise.resolve()
    .then(ask)
    .catch(() => null);
  const text = lines.flat().join('\n');
  expect(text).toContain('node.example');
  expect(text).not.toContain(KEY);
});
