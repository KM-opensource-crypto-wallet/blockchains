/**
 * SolanaChain.simulateWalletConnectTransactions: the transaction's writable
 * accounts before (getMultipleAccounts) and after (simulateTransaction with
 * `accounts`), raw JSON-RPC because web3.js's typed client rejects jsonParsed
 * accounts. Lookup-table accounts are resolved; a node failure moves on to the
 * next node and, when all fail, throws (shown as "Preview not available right
 * now"); a transaction that cannot be read answers null.
 *
 * Runner: node-env jest config:
 *   npx jest --config '{"testEnvironment":"node","testMatch":["**\/SolanaChain.simulate.test.js"]}'
 */
import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import {customFetchWithTimeout} from 'dok-wallet-blockchain-networks/helper';
import {SolanaChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: true,
  config: {},
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  customFetchWithTimeout: jest.fn(),
  differentInCurrentTime: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  isSwapBlockingError: jest.fn(),
  isValidStringWithValue: jest.fn(),
  parseBalance: jest.fn(v => v),
  SWAP_QUOTE_EXPIRED_ERROR: 'expired',
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  withRpcSessionFetch: jest.fn(f => f),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'https://free.test'),
  getPremiumRPCUrl: jest.fn(() => 'https://premium.test'),
  getFreeRPCUrl: jest.fn(() => ['https://free.test']),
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

const key = seed => Keypair.fromSeed(Uint8Array.from({length: 32}, () => seed)).publicKey;
const PAYER = key(1);
const RECIPIENT = key(2);
const TOKEN_SRC = key(3);
const TOKEN_DST = key(4);
const TABLE = key(5);
const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const recentBlockhash = bs58.encode(Uint8Array.from({length: 32}, () => 9));
const PRE = [{lamports: 10}];
const POST = [{lamports: 4}];

const tokenTransfer = dst =>
  new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      {pubkey: TOKEN_SRC, isSigner: false, isWritable: true},
      {pubkey: dst, isSigner: false, isWritable: true},
      {pubkey: PAYER, isSigner: true, isWritable: false},
    ],
    data: Buffer.from([3, 1, 0, 0, 0, 0, 0, 0, 0]),
  });

const build = (lookupTables = []) => {
  const message = new TransactionMessage({
    payerKey: PAYER,
    recentBlockhash,
    instructions: [
      SystemProgram.transfer({fromPubkey: PAYER, toPubkey: RECIPIENT, lamports: 1}),
      tokenTransfer(TOKEN_DST),
    ],
  }).compileToV0Message(lookupTables);
  return Buffer.from(new VersionedTransaction(message).serialize()).toString('base64');
};

// Raw account data of an address lookup table holding `addresses`.
const tableData = addresses => {
  const meta = Buffer.alloc(56);
  meta.writeUInt32LE(1, 0);
  meta.writeBigUInt64LE(2n ** 64n - 1n, 4);
  return Buffer.concat([meta, ...addresses.map(a => a.toBuffer())]);
};

// Routes each JSON-RPC call by node and method.
const answers = {};
const calls = [];
const respond = () =>
  customFetchWithTimeout.mockImplementation(async (url, options) => {
    const {method, params} = JSON.parse(options.body);
    calls.push({url, method, params});
    const answer = answers[url]?.[method];
    const body = typeof answer === 'function' ? answer(params) : answer;
    return {json: async () => body ?? {jsonrpc: '2.0', id: 1, error: {code: -32000, message: 'down'}}};
  });

const healthy = {
  getMultipleAccounts: {jsonrpc: '2.0', id: 1, result: {context: {slot: 1}, value: PRE}},
  simulateTransaction: {
    jsonrpc: '2.0',
    id: 1,
    result: {context: {slot: 1}, value: {err: null, logs: [], accounts: POST, unitsConsumed: 300}},
  },
  getFeeForMessage: {jsonrpc: '2.0', id: 1, result: {context: {slot: 1}, value: 5000}},
};

beforeEach(() => {
  calls.length = 0;
  Object.keys(answers).forEach(url => delete answers[url]);
  respond();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('reads the writable accounts before and after, and the fee', async () => {
  answers['https://premium.test'] = healthy;
  const transaction = build();
  const items = await SolanaChain().simulateWalletConnectTransactions({
    transactions: [transaction],
    account: PAYER.toBase58(),
  });
  const before = calls.find(c => c.method === 'getMultipleAccounts');
  const simulated = calls.find(c => c.method === 'simulateTransaction');
  const writable = [PAYER, RECIPIENT, TOKEN_SRC, TOKEN_DST].map(k => k.toBase58());
  expect([...before.params[0]].sort()).toEqual([...writable].sort());
  expect(before.params[1]).toMatchObject({encoding: 'jsonParsed'});
  expect(simulated.params).toEqual([
    transaction,
    {
      encoding: 'base64',
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: 'finalized',
      accounts: {encoding: 'jsonParsed', addresses: before.params[0]},
    },
  ]);
  expect(items).toEqual([
    {
      addresses: before.params[0],
      pre: PRE,
      post: POST,
      err: null,
      feeLamports: '5000',
      feePayer: PAYER.toBase58(),
    },
  ]);
});

it('includes writable accounts loaded from a lookup table', async () => {
  const table = new AddressLookupTableAccount({
    key: TABLE,
    state: {
      deactivationSlot: 2n ** 64n - 1n,
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: [TOKEN_DST],
    },
  });
  answers['https://premium.test'] = {
    ...healthy,
    getAccountInfo: {
      jsonrpc: '2.0',
      id: 1,
      result: {
        context: {slot: 1},
        value: {
          data: [tableData([TOKEN_DST]).toString('base64'), 'base64'],
          executable: false,
          lamports: 1,
          owner: 'AddressLookupTab1e1111111111111111111111111',
          rentEpoch: 0,
          space: 88,
        },
      },
    },
  };
  await SolanaChain().simulateWalletConnectTransactions({
    transactions: [build([table])],
    account: PAYER.toBase58(),
  });
  const before = calls.find(c => c.method === 'getMultipleAccounts');
  expect(before.params[0]).toContain(TOKEN_DST.toBase58());
});

it('moves on to the next node when one fails', async () => {
  answers['https://premium.test'] = {
    ...healthy,
    simulateTransaction: {jsonrpc: '2.0', id: 1, error: {code: 429, message: 'Too many requests'}},
  };
  answers['https://free.test'] = healthy;
  const items = await SolanaChain().simulateWalletConnectTransactions({
    transactions: [build()],
    account: PAYER.toBase58(),
  });
  expect(items).toHaveLength(1);
  expect(calls.filter(c => c.method === 'simulateTransaction').map(c => c.url)).toEqual([
    'https://premium.test',
    'https://free.test',
  ]);
});

it('throws when every node fails', async () => {
  await expect(
    SolanaChain().simulateWalletConnectTransactions({
      transactions: [build()],
      account: PAYER.toBase58(),
    }),
  ).rejects.toThrow();
});

it('answers null for a transaction it cannot read', async () => {
  answers['https://premium.test'] = healthy;
  await expect(
    SolanaChain().simulateWalletConnectTransactions({
      transactions: ['not a transaction'],
      account: PAYER.toBase58(),
    }),
  ).resolves.toBeNull();
  expect(calls).toHaveLength(0);
});

// The network fee for the request screen: the node's fee for each message
// (the one worked out from the transaction when the node has none, e.g. for
// a blockhash it has not finalized) and the wallet's balance.
describe('estimateWalletConnectFee', () => {
  const balance = value => ({jsonrpc: '2.0', id: 1, result: {context: {slot: 1}, value}});
  const nodeFee = value => ({jsonrpc: '2.0', id: 1, result: {context: {slot: 1}, value}});

  it("prices each transaction with the node's fee and checks the balance", async () => {
    answers['https://premium.test'] = {getBalance: balance(6000), getFeeForMessage: nodeFee(7000)};
    const fee = await SolanaChain().estimateWalletConnectFee({
      transactions: [build()],
      account: PAYER.toBase58(),
    });
    // build() also sends 1 lamport from the wallet.
    expect(fee).toEqual({
      feeLamports: '7000',
      sendsLamports: '1',
      totalLamports: '7001',
      balanceLamports: '6000',
      paidBySite: false,
      problem: 'balance',
    });
    expect(calls.find(c => c.method === 'getBalance').params[0]).toBe(PAYER.toBase58());
  });

  it('uses the fee worked out from the transaction when the node has none', async () => {
    answers['https://premium.test'] = {getBalance: balance(10 ** 9), getFeeForMessage: nodeFee(null)};
    const fee = await SolanaChain().estimateWalletConnectFee({
      transactions: [build()],
      account: PAYER.toBase58(),
    });
    expect(fee.feeLamports).toBe('5000');
    expect(fee.problem).toBeNull();
  });

  it('moves on to the next node, and throws when none answers', async () => {
    answers['https://free.test'] = {getBalance: balance(10 ** 9), getFeeForMessage: nodeFee(5000)};
    const fee = await SolanaChain().estimateWalletConnectFee({
      transactions: [build()],
      account: PAYER.toBase58(),
    });
    expect(fee.balanceLamports).toBe(String(10 ** 9));
    delete answers['https://free.test'];
    await expect(
      SolanaChain().estimateWalletConnectFee({
        transactions: [build()],
        account: PAYER.toBase58(),
      }),
    ).rejects.toThrow();
  });

  it('answers null for a transaction it cannot read, without asking a node', async () => {
    await expect(
      SolanaChain().estimateWalletConnectFee({
        transactions: ['not a transaction'],
        account: PAYER.toBase58(),
      }),
    ).resolves.toBeNull();
    expect(calls).toHaveLength(0);
  });
});
