/**
 * SolanaChain.getTransaction backs the transaction details page. A token's
 * page shows only a transfer of that token's mint, and the SOL page only SOL
 * amounts; any other transaction gives no data.
 *
 * Runner: node-env jest config (same as SolanaChain.sendRawTransaction).
 */
import {Connection} from '@solana/web3.js';
import {SolanaChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: true,
  config: {},
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  customFetchWithTimeout: jest.fn(),
  differentInCurrentTime: jest.fn(),
  getExplorerTxUrl: jest.fn(() => 'https://explorer.test/tx'),
  isSwapBlockingError: jest.fn(),
  isValidStringWithValue: jest.fn(),
  parseBalance: jest.fn(v => v),
  SWAP_QUOTE_EXPIRED_ERROR: 'expired',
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
  StakeWiz: {},
}));
jest.mock('nanoid', () => ({nanoid: () => 'test-id'}));

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const FAKE_MINT = 'FakeMint11111111111111111111111111111111111';
const SENDER = 'Sender1111111111111111111111111111111111111';
const RECEIVER = 'Receiver111111111111111111111111111111111111';
const SOURCE_ATA = 'SourceAta1111111111111111111111111111111111';
const DEST_ATA = 'DestAta111111111111111111111111111111111111';
const SIG = 'sig';

const key = pubkey => ({pubkey: {toString: () => pubkey}});

// A parsed SPL token transfer: plain `transfer` (no mint in the instruction)
// or `transferChecked` (mint named).
const tokenTransfer = ({mint, checked}) => ({
  slot: 10,
  blockTime: 1700000000,
  meta: {
    err: null,
    preTokenBalances: [
      {accountIndex: 1, mint, owner: SENDER},
      {accountIndex: 2, mint, owner: RECEIVER},
    ],
    postTokenBalances: [
      {accountIndex: 1, mint, owner: SENDER},
      {accountIndex: 2, mint, owner: RECEIVER},
    ],
  },
  transaction: {
    message: {
      accountKeys: [key(SENDER), key(SOURCE_ATA), key(DEST_ATA)],
      instructions: [
        {
          program: 'spl-token',
          parsed: checked
            ? {
                type: 'transferChecked',
                info: {
                  authority: SENDER,
                  source: SOURCE_ATA,
                  destination: DEST_ATA,
                  mint,
                  tokenAmount: {amount: '2500000'},
                },
              }
            : {
                type: 'transfer',
                info: {
                  authority: SENDER,
                  source: SOURCE_ATA,
                  destination: DEST_ATA,
                  amount: '2500000',
                },
              },
        },
      ],
    },
  },
});

const solTransfer = {
  slot: 11,
  blockTime: 1700000000,
  meta: {err: null, preTokenBalances: [], postTokenBalances: []},
  transaction: {
    message: {
      accountKeys: [key(SENDER), key(RECEIVER)],
      instructions: [
        {
          program: 'system',
          parsed: {
            type: 'transfer',
            info: {source: SENDER, destination: RECEIVER, lamports: 5000},
          },
        },
      ],
    },
  },
};

const nodeReturns = parsed =>
  jest
    .spyOn(Connection.prototype, 'getParsedTransaction')
    .mockResolvedValue(parsed);

describe('SolanaChain.getTransaction', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reads a transfer of the token's own mint on its page", async () => {
    for (const checked of [false, true]) {
      nodeReturns(tokenTransfer({mint: USDC, checked}));
      const {data} = await SolanaChain().getTransaction({
        txHash: SIG,
        contractAddress: USDC,
      });
      expect(data).toMatchObject({
        amount: '2500000',
        from: SENDER,
        to: RECEIVER,
        status: 'SUCCESS',
      });
    }
  });

  it('gives no data on a token page for a transfer of another mint', async () => {
    for (const checked of [false, true]) {
      nodeReturns(tokenTransfer({mint: FAKE_MINT, checked}));
      expect(
        await SolanaChain().getTransaction({
          txHash: SIG,
          contractAddress: USDC,
        }),
      ).toEqual({data: null});
    }
  });

  it('gives no data on a token page for a SOL payment', async () => {
    nodeReturns(solTransfer);
    expect(
      await SolanaChain().getTransaction({txHash: SIG, contractAddress: USDC}),
    ).toEqual({data: null});
  });

  it('never shows a token amount on the SOL page', async () => {
    nodeReturns(tokenTransfer({mint: USDC, checked: true}));
    const result = await SolanaChain().getTransaction({txHash: SIG});
    expect(result?.data ?? null).toBeNull();

    nodeReturns(solTransfer);
    const {data} = await SolanaChain().getTransaction({txHash: SIG});
    expect(data).toMatchObject({amount: '5000', from: SENDER, to: RECEIVER});
  });
});
