/**
 * SolanaChain.getTransaction backs the transaction details page. A token's
 * page shows only a transfer of that token's mint, and the SOL page only SOL
 * amounts; any other transaction gives no data.
 *
 * Runner: node-env jest config (same as SolanaChain.sendRawTransaction).
 */
import {Connection, PublicKey} from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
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
const tokenTransfer = ({mint, checked, sender = SENDER}) => ({
  slot: 10,
  blockTime: 1700000000,
  meta: {
    err: null,
    preTokenBalances: [
      {accountIndex: 1, mint, owner: sender},
      {accountIndex: 2, mint, owner: RECEIVER},
    ],
    postTokenBalances: [
      {accountIndex: 1, mint, owner: sender},
      {accountIndex: 2, mint, owner: RECEIVER},
    ],
  },
  transaction: {
    message: {
      accountKeys: [key(sender), key(SOURCE_ATA), key(DEST_ATA)],
      instructions: [
        {
          program: 'spl-token',
          parsed: checked
            ? {
                type: 'transferChecked',
                info: {
                  authority: sender,
                  source: SOURCE_ATA,
                  destination: DEST_ATA,
                  mint,
                  tokenAmount: {amount: '2500000'},
                },
              }
            : {
                type: 'transfer',
                info: {
                  authority: sender,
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

const address = seed =>
  new PublicKey(Uint8Array.from({length: 32}, () => seed)).toBase58();
const OWNER = address(3);
const SOURCE = address(4);
const SECOND = address(5);
const STRANGERS_EMPTY = address(6);

// The list of the USDC of OWNER. `accounts`: token account → signatures,
// newest first; `transactions`: signature → transaction.
const history = (accounts, transactions) => {
  const proto = Connection.prototype;
  const list = Object.keys(accounts).map(pubkey => ({
    pubkey: new PublicKey(pubkey),
    account: {
      owner: TOKEN_PROGRAM_ID,
      data: {parsed: {info: {tokenAmount: {amount: '0'}}}},
    },
  }));
  ['getTokenAccountsByOwner', 'getParsedTokenAccountsByOwner'].forEach(method =>
    jest.spyOn(proto, method).mockResolvedValue({value: list}),
  );
  jest
    .spyOn(proto, 'getSignaturesForAddress')
    .mockImplementation(async account =>
      accounts[account.toBase58()].map(signature => ({
        signature,
        blockTime: transactions[signature].blockTime,
      })),
    );
  jest
    .spyOn(proto, 'getParsedTransactions')
    .mockImplementation(async signatures =>
      signatures.map(signature => transactions[signature]),
    );
  return SolanaChain().getTokenTransactions({
    address: OWNER,
    contractAddress: USDC,
  });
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
        address: SENDER,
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

  // 0.9 and 0.6 from two accounts of the wallet, sent as one payment.
  const fromTwoAccounts = sender => {
    const payment = tokenTransfer({mint: USDC, checked: true, sender});
    const {instructions} = payment.transaction.message;
    const part = (amount, info) => ({
      ...instructions[0],
      parsed: {
        ...instructions[0].parsed,
        info: {
          ...instructions[0].parsed.info,
          tokenAmount: {amount},
          ...info,
        },
      },
    });
    payment.transaction.message.instructions = [
      part('900000'),
      part('600000', {source: 'SecondAta'}),
      // To somebody else, in the same transaction.
      part('8', {destination: 'OtherAta'}),
      // Other people's payments and other tokens do not count.
      part('7', {
        authority: 'Stranger',
        source: 'StrangerAta',
        destination: 'OtherAta',
      }),
      part('9', {mint: FAKE_MINT}),
    ];
    payment.transaction.signatures = [SIG];
    return payment;
  };

  it('adds up a payment taken from several accounts, on its page and in the list', async () => {
    nodeReturns(fromTwoAccounts());
    const {data} = await SolanaChain().getTransaction({
      txHash: SIG,
      address: SENDER,
      contractAddress: USDC,
    });
    expect(data).toMatchObject({
      amount: '1500008',
      from: SENDER,
      to: RECEIVER,
    });
    await expect(
      history({[SOURCE]: [SIG]}, {[SIG]: fromTwoAccounts(OWNER)}),
    ).resolves.toMatchObject([{amount: '1500008', from: OWNER, to: RECEIVER}]);
  });

  describe('the list of a token', () => {
    const received = (signature, blockTime) => {
      const payment = tokenTransfer({mint: USDC, checked: true});
      const {info} = payment.transaction.message.instructions[0].parsed;
      info.authority = 'Stranger';
      info.tokenAmount.amount = String(blockTime);
      payment.meta.postTokenBalances[1].owner = OWNER;
      payment.transaction.signatures = [signature];
      return {...payment, blockTime};
    };

    it('reads all accounts of the wallet, newest first', async () => {
      const rows = await history(
        {
          [STRANGERS_EMPTY]: [],
          [SOURCE]: ['old', 'both'],
          [SECOND]: ['new', 'both'],
        },
        {
          old: received('old', 100),
          both: received('both', 200),
          new: received('new', 300),
        },
      );
      expect(rows.map(({link, to}) => [link, to])).toEqual([
        ['new', OWNER],
        ['both', OWNER],
        ['old', OWNER],
      ]);
    });

    it('is empty without an account, and leaves out transfers of other tokens', async () => {
      await expect(history({}, {})).resolves.toEqual([]);
      const other = {
        ...tokenTransfer({mint: FAKE_MINT, checked: true}),
      };
      other.transaction.signatures = [SIG];
      await expect(history({[SOURCE]: [SIG]}, {[SIG]: other})).resolves.toEqual(
        [],
      );
    });

    it('asks for a few accounts only, the usual one always', async () => {
      const many = Object.fromEntries(
        Array.from({length: 30}, (_, i) => [
          new PublicKey(Uint8Array.from({length: 32}, () => 40 + i)).toBase58(),
          [],
        ]),
      );
      const usual = getAssociatedTokenAddressSync(
        new PublicKey(USDC),
        new PublicKey(OWNER),
      ).toBase58();
      await history({...many, [usual]: []}, {});
      const asked = Connection.prototype.getSignaturesForAddress.mock.calls.map(
        ([account]) => account.toBase58(),
      );
      expect(asked).toHaveLength(6);
      expect(asked).toContain(usual);
    });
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

  // An address can be named in a transaction of other people.
  describe('the SOL page', () => {
    const ME = address(9);
    const STRANGER = address(10);
    const THIRD = address(11);
    const STAKE = address(12);
    const move = (source, destination, lamports, type = 'transfer') => ({
      program: 'system',
      parsed: {
        type,
        info:
          type === 'createAccount'
            ? {source, newAccount: destination, lamports}
            : {source, destination, lamports},
      },
    });
    const stake = (type, info) => ({program: 'stake', parsed: {type, info}});
    const transaction = (instructions, meta) => ({
      slot: 11,
      blockTime: 1700000000,
      meta: {err: null, preTokenBalances: [], postTokenBalances: [], ...meta},
      transaction: {
        signatures: [SIG],
        message: {
          accountKeys: [ME, STAKE, STRANGER].map(key),
          instructions,
        },
      },
    });
    const read = async item => {
      const proto = Connection.prototype;
      jest
        .spyOn(proto, 'getSignaturesForAddress')
        .mockResolvedValue([{signature: SIG}]);
      jest.spyOn(proto, 'getParsedTransactions').mockResolvedValue([item]);
      nodeReturns(item);
      const [row] = await SolanaChain().getTransactions({address: ME});
      const {data} = await SolanaChain().getTransaction({
        txHash: SIG,
        address: ME,
      });
      return [row, data];
    };

    it.each([
      [
        'the own part of a payment to many',
        [move(STRANGER, THIRD, 9000), move(STRANGER, ME, 1)],
        {from: STRANGER, to: ME, amount: '1', transactionType: 'regular'},
        {},
      ],
      [
        'all that a site made the wallet send',
        [move(ME, STRANGER, 10), move(ME, THIRD, 500)],
        {from: ME, to: THIRD, amount: '510', transactionType: 'regular'},
        {},
      ],
      [
        'the first payment to a new address',
        [move(ME, THIRD, 890880, 'createAccount')],
        {from: ME, to: THIRD, amount: '890880'},
        {},
      ],
      [
        'a new stake',
        [
          move(ME, STAKE, 7000, 'createAccount'),
          stake('initialize', {
            stakeAccount: STAKE,
            authorized: {staker: ME, withdrawer: ME},
          }),
          stake('delegate', {
            stakeAccount: STAKE,
            stakeAuthority: ME,
            voteAccount: THIRD,
          }),
        ],
        {from: ME, amount: '7000', transactionType: 'stake'},
        {},
      ],
      [
        'the end of a stake',
        [stake('deactivate', {stakeAccount: STAKE, stakeAuthority: ME})],
        {from: ME, to: STAKE, amount: '7000', transactionType: 'unstake'},
        {preBalances: [1, 7000, 1], postBalances: [1, 7000, 1]},
      ],
      [
        'money back from a stake',
        [
          stake('withdraw', {
            stakeAccount: STAKE,
            withdrawAuthority: ME,
            destination: ME,
            lamports: 7000,
          }),
        ],
        {from: STAKE, to: ME, amount: '7000', transactionType: 'withdraw'},
        {},
      ],
      [
        'money back from a vote account',
        [
          {
            program: 'vote',
            parsed: {
              type: 'withdraw',
              info: {voteAccount: STAKE, destination: ME, lamports: 7000},
            },
          },
        ],
        {from: STAKE, to: ME, amount: '7000', transactionType: 'regular'},
        {},
      ],
    ])('shows %s', async (_, instructions, expected, meta) => {
      const [row, data] = await read(transaction(instructions, meta));
      expect(row).toMatchObject({...expected, status: 'SUCCESS'});
      expect(data).toMatchObject({...expected, status: 'SUCCESS'});
    });

    it.each([
      ['a payment between others', [move(STRANGER, THIRD, 9000)]],
      [
        "somebody else's stake",
        [stake('deactivate', {stakeAccount: STAKE, stakeAuthority: STRANGER})],
      ],
      ['a call without SOL', [{program: 'spl-memo', parsed: 'hello'}]],
    ])('leaves out %s', async (_, instructions) => {
      const [row, data] = await read(transaction(instructions));
      expect(row).toBeUndefined();
      expect(data).toBeNull();
    });

    it("shows a payment beside somebody else's stake", async () => {
      const [row] = await read(
        transaction([
          stake('deactivate', {stakeAccount: STAKE, stakeAuthority: STRANGER}),
          move(STRANGER, ME, 5),
        ]),
      );
      expect(row).toMatchObject({amount: '5', transactionType: 'regular'});
    });
  });

  it('never shows a token amount on the SOL page', async () => {
    nodeReturns(tokenTransfer({mint: USDC, checked: true}));
    const result = await SolanaChain().getTransaction({txHash: SIG});
    expect(result?.data ?? null).toBeNull();

    nodeReturns(solTransfer);
    const {data} = await SolanaChain().getTransaction({
      txHash: SIG,
      address: SENDER,
    });
    expect(data).toMatchObject({amount: '5000', from: SENDER, to: RECEIVER});
  });

  // It keeps the newest ones only, and answers null for the others.
  it('gives no empty list when the node lacks the transactions', async () => {
    jest
      .spyOn(Connection.prototype, 'getSignaturesForAddress')
      .mockResolvedValue([{signature: 's1'}, {signature: 's2'}]);
    jest
      .spyOn(Connection.prototype, 'getParsedTransactions')
      .mockResolvedValue([null, null]);
    await expect(
      SolanaChain().getTransactions({address: OWNER}),
    ).rejects.toThrow('does not have these transactions');
  });

  it('gives no empty list of token payments without an answer', async () => {
    history({}, {});
    const read = () =>
      SolanaChain().getTokenTransactions({
        address: OWNER,
        contractAddress: USDC,
      });
    await expect(read()).resolves.toEqual([]);
    ['getTokenAccountsByOwner', 'getParsedTokenAccountsByOwner'].forEach(
      method =>
        jest
          .spyOn(Connection.prototype, method)
          .mockRejectedValue(new Error('429')),
    );
    jest
      .spyOn(Connection.prototype, 'getSignaturesForAddress')
      .mockRejectedValue(new Error('429'));
    await expect(read()).rejects.toThrow('429');
  });
});
