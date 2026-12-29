/**
 * Solana token payments for classic SPL and Token-2022 mints: the mint's own
 * program derives the token accounts, creates the recipient's account and
 * runs the transfer; Token-2022 transfers carry the transfer hook's accounts;
 * the memo comes right before the transfer; the recipient's new account is
 * priced at its real size. Mints whose decimals differ from the wallet's, that
 * cannot be transferred or that take a transfer fee are refused.
 *
 * Runner: node-env jest config (same as SolanaChain.broadcast).
 */
import {Buffer} from 'buffer';
import {Connection, Keypair, PublicKey} from '@solana/web3.js';
import {
  ACCOUNT_SIZE,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  AccountType,
  ExtensionType,
  InterestBearingMintConfigStateLayout,
  MINT_SIZE,
  MintLayout,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  TransferFeeConfigLayout,
  TransferHookLayout,
  decodeTransferCheckedInstruction,
  decodeTransferInstruction,
  getAssociatedTokenAddressSync,
  getExtraAccountMetaAddress,
} from '@solana/spl-token';
import {hideAmounts} from 'dok-wallet-blockchain-networks/helper/hideAmounts';
import bs58 from 'bs58';
import {
  prepareTokenTransferMessage,
  SolanaChain,
} from 'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain';

// web3.js assigns getBlockHeight per instance in the constructor.
jest.mock('@solana/web3.js', () => {
  const actual = jest.requireActual('@solana/web3.js');
  class StubbableConnection extends actual.Connection {
    constructor(...args) {
      super(...args);
      delete this.getBlockHeight;
    }
  }
  return {...actual, Connection: StubbableConnection};
});
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
  config: {},
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => {
  const BigNumber = jest.requireActual('bignumber.js');
  return {
    convertToSmallAmount: jest.fn((amount, decimals) =>
      new BigNumber(amount).shiftedBy(Number(decimals)).toFixed(0),
    ),
    customFetchWithTimeout: jest.fn(async () => {
      throw new Error('no priority fee service in tests');
    }),
    differentInCurrentTime: jest.fn(),
    getExplorerTxUrl: jest.fn(),
    isSwapBlockingError: jest.fn(() => false),
    isValidStringWithValue: jest.fn(
      value => typeof value === 'string' && value.trim().length > 0,
    ),
    parseBalance: jest.fn(value => value),
    SOLANA_PREFLIGHT_REJECTED_PREFIX:
      'Solana transaction rejected before sending',
    SWAP_QUOTE_EXPIRED_ERROR: 'expired',
  };
});
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  withRpcSessionFetch: jest.fn(f => f),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'http://premium'),
  getPremiumRPCUrl: jest.fn(() => 'http://premium'),
  getFreeRPCUrl: jest.fn(() => ['http://free-a', 'http://free-b']),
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

const key = seed => Keypair.fromSeed(Uint8Array.from({length: 32}, () => seed));
const wallet = key(7);
const privateKey = bs58.encode(wallet.secretKey);
const recipient = key(8).publicKey;
const MINT = key(9).publicKey;
const HOOK_PROGRAM = key(10).publicKey;
const HOOK_EXTRA_ACCOUNT = key(11).publicKey;
const AUTHORITY = key(12).publicKey;
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const ATA_PROGRAM = ASSOCIATED_TOKEN_PROGRAM_ID.toBase58();
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';

const extension = (type, data = Buffer.alloc(0)) => {
  const header = Buffer.alloc(4);
  header.writeUInt16LE(type, 0);
  header.writeUInt16LE(data.length, 2);
  return Buffer.concat([header, data]);
};

const mintData = ({decimals = 6, extensions = []} = {}) => {
  const base = Buffer.alloc(MINT_SIZE);
  MintLayout.encode(
    {
      mintAuthorityOption: 0,
      mintAuthority: PublicKey.default,
      supply: 1000000000n,
      decimals,
      isInitialized: true,
      freezeAuthorityOption: 0,
      freezeAuthority: PublicKey.default,
    },
    base,
  );
  if (!extensions.length) {
    return base;
  }
  const padded = Buffer.alloc(ACCOUNT_SIZE + 1);
  base.copy(padded);
  padded[ACCOUNT_SIZE] = AccountType.Mint;
  return Buffer.concat([padded, ...extensions]);
};

const transferFee = (basisPoints, maximumFee) => {
  const data = Buffer.alloc(TransferFeeConfigLayout.span);
  const fee = {epoch: 600n, maximumFee, transferFeeBasisPoints: basisPoints};
  TransferFeeConfigLayout.encode(
    {
      transferFeeConfigAuthority: AUTHORITY,
      withdrawWithheldAuthority: AUTHORITY,
      withheldAmount: 0n,
      olderTransferFee: fee,
      newerTransferFee: fee,
    },
    data,
  );
  return extension(ExtensionType.TransferFeeConfig, data);
};

// ScaledUiAmount (extension 25): authority, multiplier, when the new one
// starts, new multiplier. Written by hand: the web app's token library does
// not know this extension.
const multiplier = (current, next = current, startsAt = 0) => {
  const data = Buffer.alloc(56);
  AUTHORITY.toBuffer().copy(data, 0);
  data.writeDoubleLE(current, 32);
  data.writeBigInt64LE(BigInt(startsAt), 40);
  data.writeDoubleLE(next, 48);
  return extension(25, data);
};

const interest = (averageRate, currentRate) => {
  const data = Buffer.alloc(InterestBearingMintConfigStateLayout.span);
  InterestBearingMintConfigStateLayout.encode(
    {
      rateAuthority: AUTHORITY,
      initializationTimestamp: 1700000000,
      preUpdateAverageRate: averageRate,
      lastUpdateTimestamp: 1700000000,
      currentRate,
    },
    data,
  );
  return extension(ExtensionType.InterestBearingConfig, data);
};

const transferHook = programId => {
  const data = Buffer.alloc(TransferHookLayout.span);
  TransferHookLayout.encode({authority: AUTHORITY, programId}, data);
  return extension(ExtensionType.TransferHook, data);
};

// The hook's validation account, listing one fixed writable account.
const hookValidationData = () => {
  const entry = Buffer.alloc(35);
  entry[0] = 0;
  HOOK_EXTRA_ACCOUNT.toBuffer().copy(entry, 1);
  entry[33] = 0;
  entry[34] = 1;
  const header = Buffer.alloc(16);
  header.writeUInt32LE(4 + entry.length, 8);
  header.writeUInt32LE(1, 12);
  return Buffer.concat([header, entry]);
};

const accountInfo = (data, owner) => ({
  data,
  owner,
  executable: false,
  lamports: 1000000,
  rentEpoch: 0,
});

let accounts;
const setAccounts = entries => {
  accounts = new Map(
    entries.map(([address, info]) => [address.toBase58(), info]),
  );
};
const ata = (owner, programId) =>
  getAssociatedTokenAddressSync(MINT, owner, false, programId);

const prepare = ({decimals = 6, memo} = {}) =>
  prepareTokenTransferMessage({
    toAddress: recipient.toBase58(),
    solanaProvider: new Connection('http://premium'),
    contractAddress: MINT.toBase58(),
    amount: '1.5',
    memo,
    decimals,
    privateKey,
  });

const programsOf = message =>
  message.instructions.map(ix => ix.programId.toBase58());

// The wallet's accounts of the token, as the node lists them.
let walletAccounts;
const held = (address, amount, state = 'initialized') => ({
  pubkey: address,
  account: {
    data: {parsed: {info: {state, tokenAmount: {amount: String(amount)}}}},
  },
});
const otherAccount = seed => key(seed).publicKey;

describe('Solana token payments', () => {
  let getAccountInfo;

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    getAccountInfo = jest
      .spyOn(Connection.prototype, 'getAccountInfo')
      .mockImplementation(
        async address => accounts.get(address.toBase58()) ?? null,
      );
    jest.spyOn(Connection.prototype, 'getLatestBlockhash').mockResolvedValue({
      blockhash: bs58.encode(Uint8Array.from({length: 32}, () => 3)),
      lastValidBlockHeight: 100,
    });
    walletAccounts = [];
    jest
      .spyOn(Connection.prototype, 'getParsedTokenAccountsByOwner')
      .mockImplementation(async () => ({value: walletAccounts}));
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('a balance spread over several accounts of the wallet', () => {
    const usual = () => ata(wallet.publicKey, TOKEN_PROGRAM_ID);
    const sent = async options => {
      const {transactionMessage} = await prepare(options);
      return transactionMessage.instructions
        .filter(ix => ix.programId.equals(TOKEN_PROGRAM_ID))
        .map(ix => decodeTransferInstruction(ix, TOKEN_PROGRAM_ID))
        .map(({keys, data}) => [keys.source.pubkey.toBase58(), data.amount]);
    };
    beforeEach(() => {
      setAccounts([[MINT, accountInfo(mintData(), TOKEN_PROGRAM_ID)]]);
    });

    it('counts all of them', async () => {
      walletAccounts = [
        held(otherAccount(21), 5),
        held(usual(), 1000000),
        held(otherAccount(22), 0),
      ];
      await expect(
        SolanaChain().getTokenBalance({
          address: wallet.publicKey.toBase58(),
          contractAddress: MINT.toBase58(),
        }),
      ).resolves.toBe('1000005');
      walletAccounts = [];
      await expect(
        SolanaChain().getTokenBalance({
          address: wallet.publicKey.toBase58(),
          contractAddress: MINT.toBase58(),
        }),
      ).resolves.toBe('0');
    });

    it('is 0 for a token the network does not have, an error without an answer', async () => {
      const read = () =>
        SolanaChain().getTokenBalance({
          address: wallet.publicKey.toBase58(),
          contractAddress: MINT.toBase58(),
        });
      const node = jest.spyOn(
        Connection.prototype,
        'getParsedTokenAccountsByOwner',
      );
      node.mockRejectedValue(
        new Error(
          'failed to get token accounts owned by account X: Invalid param: could not find mint',
        ),
      );
      await expect(read()).resolves.toBe('0');
      node.mockRejectedValue(new Error('429'));
      await expect(read()).rejects.toThrow('429');
      node.mockRestore();
    });

    it('pays from the usual account when it covers the amount', async () => {
      walletAccounts = [
        held(otherAccount(21), 9000000),
        held(usual(), 1500000),
      ];
      expect(await sent()).toEqual([[usual().toBase58(), 1500000n]]);
    });

    it('pays from one other account that covers the amount', async () => {
      walletAccounts = [
        held(usual(), 5),
        held(otherAccount(21), 2000000, 'frozen'),
        held(otherAccount(22), 2000000),
      ];
      expect(await sent()).toEqual([[otherAccount(22).toBase58(), 1500000n]]);
    });

    it('pays from several when none covers the amount, never more than it', async () => {
      walletAccounts = [
        held(otherAccount(21), 300000),
        held(usual(), 500000),
        held(otherAccount(22), 900000),
      ];
      expect(await sent({memo: 'invoice 7'})).toEqual([
        [usual().toBase58(), 500000n],
        [otherAccount(22).toBase58(), 900000n],
        [otherAccount(21).toBase58(), 100000n],
      ]);
    });

    it('says so when more accounts are needed than fit into one payment', async () => {
      walletAccounts = Array.from({length: 8}, (_, i) =>
        held(otherAccount(30 + i), 200000),
      );
      const {message} = await prepare().catch(e => e);
      expect(message).toMatch(
        /^The tokens are spread over 8 accounts.*You can send up to 1200000 now\.$/,
      );
      // An error report keeps the reason, not the amount.
      expect(hideAmounts(message)).toMatch(
        /You can send up to \[AMOUNT\] now\.$/,
      );
    });

    it('names what is left when a part is frozen', async () => {
      walletAccounts = [
        held(usual(), 1000000),
        held(otherAccount(21), 500000, 'frozen'),
      ];
      await expect(prepare()).rejects.toMatchObject({
        userTitle: 'Transaction not sent',
        message: expect.stringMatching(/frozen.*You can send up to 1000000\.$/),
      });
    });

    it('says so when the memo does not fit beside so many accounts', async () => {
      setAccounts([[MINT, accountInfo(mintData(), TOKEN_2022_PROGRAM_ID)]]);
      walletAccounts = Array.from({length: 6}, (_, i) =>
        held(otherAccount(30 + i), 250000),
      );
      await expect(prepare({memo: 'x'.repeat(100)})).rejects.toMatchObject({
        userTitle: 'Transaction not sent',
        message: expect.stringMatching(/^The tokens are spread .*shorter memo/),
      });
      const {transactionMessage} = await prepare({memo: 'x'.repeat(60)});
      expect(programsOf(transactionMessage)).toHaveLength(13);
    });

    it('repeats the memo before each Token-2022 transfer', async () => {
      setAccounts([[MINT, accountInfo(mintData(), TOKEN_2022_PROGRAM_ID)]]);
      walletAccounts = [
        held(otherAccount(21), 1000000),
        held(otherAccount(22), 900000),
      ];
      const {transactionMessage} = await prepare({memo: 'ref 42'});
      expect(programsOf(transactionMessage)).toEqual([
        ATA_PROGRAM,
        MEMO_PROGRAM,
        TOKEN_2022_PROGRAM_ID.toBase58(),
        MEMO_PROGRAM,
        TOKEN_2022_PROGRAM_ID.toBase58(),
      ]);
    });
  });

  it('sends a classic SPL token as before: classic program, new account, plain transfer', async () => {
    setAccounts([[MINT, accountInfo(mintData(), TOKEN_PROGRAM_ID)]]);

    const {transactionMessage, needATA, ataSize} = await prepare({
      memo: 'invoice 7',
    });

    expect(needATA).toBe(true);
    expect(ataSize).toBe(ACCOUNT_SIZE);
    expect(programsOf(transactionMessage)).toEqual([
      ATA_PROGRAM,
      MEMO_PROGRAM,
      TOKEN_PROGRAM_ID.toBase58(),
    ]);
    const [create, memo, transfer] = transactionMessage.instructions;
    // CreateIdempotent, for the classic program's account of the recipient.
    expect([...create.data]).toEqual([1]);
    expect(create.keys[1].pubkey).toEqual(ata(recipient, TOKEN_PROGRAM_ID));
    expect(create.keys[5].pubkey).toEqual(TOKEN_PROGRAM_ID);
    expect(memo.data.toString()).toBe('invoice 7');
    const decoded = decodeTransferInstruction(transfer, TOKEN_PROGRAM_ID);
    expect(decoded.keys.source.pubkey).toEqual(
      ata(wallet.publicKey, TOKEN_PROGRAM_ID),
    );
    expect(decoded.keys.destination.pubkey).toEqual(
      ata(recipient, TOKEN_PROGRAM_ID),
    );
    expect(decoded.keys.owner.pubkey).toEqual(wallet.publicKey);
    expect(decoded.data.amount).toBe(1500000n);
  });

  it('sends a Token-2022 token through the Token-2022 program with a checked transfer', async () => {
    setAccounts([
      [MINT, accountInfo(mintData({decimals: 9}), TOKEN_2022_PROGRAM_ID)],
      [
        ata(recipient, TOKEN_2022_PROGRAM_ID),
        accountInfo(Buffer.alloc(170), TOKEN_2022_PROGRAM_ID),
      ],
    ]);

    const {transactionMessage, needATA} = await prepare({decimals: 9});

    expect(needATA).toBe(false);
    expect(programsOf(transactionMessage)).toEqual([
      TOKEN_2022_PROGRAM_ID.toBase58(),
    ]);
    const decoded = decodeTransferCheckedInstruction(
      transactionMessage.instructions[0],
      TOKEN_2022_PROGRAM_ID,
    );
    expect(decoded.keys.source.pubkey).toEqual(
      ata(wallet.publicKey, TOKEN_2022_PROGRAM_ID),
    );
    expect(decoded.keys.mint.pubkey).toEqual(MINT);
    expect(decoded.keys.destination.pubkey).toEqual(
      ata(recipient, TOKEN_2022_PROGRAM_ID),
    );
    expect(decoded.data.amount).toBe(1500000000n);
    expect(decoded.data.decimals).toBe(9);
    expect(transactionMessage.instructions[0].keys).toHaveLength(4);
  });

  it('adds the transfer hook accounts and puts the memo right before the transfer', async () => {
    const validation = getExtraAccountMetaAddress(MINT, HOOK_PROGRAM);
    setAccounts([
      [
        MINT,
        accountInfo(
          mintData({extensions: [transferHook(HOOK_PROGRAM)]}),
          TOKEN_2022_PROGRAM_ID,
        ),
      ],
      [validation, accountInfo(hookValidationData(), HOOK_PROGRAM)],
    ]);

    const {transactionMessage, needATA, ataSize} = await prepare({
      memo: 'ref 42',
    });

    expect(needATA).toBe(true);
    // Account + type + ImmutableOwner header + TransferHookAccount (1 byte).
    expect(ataSize).toBe(ACCOUNT_SIZE + 1 + 4 + 5);
    expect(programsOf(transactionMessage)).toEqual([
      ATA_PROGRAM,
      MEMO_PROGRAM,
      TOKEN_2022_PROGRAM_ID.toBase58(),
    ]);
    const [create, , transfer] = transactionMessage.instructions;
    expect(create.keys[5].pubkey).toEqual(TOKEN_2022_PROGRAM_ID);
    expect(transfer.keys.map(meta => meta.pubkey.toBase58())).toEqual([
      ata(wallet.publicKey, TOKEN_2022_PROGRAM_ID).toBase58(),
      MINT.toBase58(),
      ata(recipient, TOKEN_2022_PROGRAM_ID).toBase58(),
      wallet.publicKey.toBase58(),
      HOOK_EXTRA_ACCOUNT.toBase58(),
      HOOK_PROGRAM.toBase58(),
      validation.toBase58(),
    ]);
    expect(transfer.keys[4]).toMatchObject({isSigner: false, isWritable: true});
  });

  it('prices the new account at its real size for a mint with a zero transfer fee and an empty hook', async () => {
    const unknownExtension = extension(16, Buffer.alloc(32, 1));
    setAccounts([
      [
        MINT,
        accountInfo(
          mintData({
            extensions: [
              transferFee(0, 0n),
              unknownExtension,
              transferHook(PublicKey.default),
            ],
          }),
          TOKEN_2022_PROGRAM_ID,
        ),
      ],
    ]);
    jest
      .spyOn(Connection.prototype, 'simulateTransaction')
      .mockResolvedValue({value: {unitsConsumed: 0}});
    jest
      .spyOn(Connection.prototype, 'getFeeForMessage')
      .mockResolvedValue({value: 5000});
    const rent = jest
      .spyOn(Connection.prototype, 'getMinimumBalanceForRentExemption')
      .mockImplementation(async size => size * 10);

    const result = await SolanaChain().getEstimateFeeForToken({
      fromAddress: wallet.publicKey.toBase58(),
      toAddress: recipient.toBase58(),
      contractAddress: MINT.toBase58(),
      amount: '1.5',
      decimals: 6,
      privateKey,
    });

    // 165 + 1 + ImmutableOwner (4) + TransferFeeAmount (4 + 8) +
    // TransferHookAccount (4 + 1): the size of such an account on chain.
    expect(rent).toHaveBeenCalledWith(187);
    expect(result.fee).toBe(5000 + 1870);
  });

  it('prices a classic token account at the classic size', async () => {
    setAccounts([[MINT, accountInfo(mintData(), TOKEN_PROGRAM_ID)]]);
    jest
      .spyOn(Connection.prototype, 'simulateTransaction')
      .mockResolvedValue({value: {unitsConsumed: 0}});
    jest
      .spyOn(Connection.prototype, 'getFeeForMessage')
      .mockResolvedValue({value: 5000});
    const rent = jest
      .spyOn(Connection.prototype, 'getMinimumBalanceForRentExemption')
      .mockImplementation(async size => size * 10);

    await SolanaChain().getEstimateFeeForToken({
      fromAddress: wallet.publicKey.toBase58(),
      toAddress: recipient.toBase58(),
      contractAddress: MINT.toBase58(),
      amount: '1.5',
      decimals: 6,
      privateKey,
    });

    expect(rent).toHaveBeenCalledWith(ACCOUNT_SIZE);
  });

  it('refuses a token that takes a transfer fee, without asking another node', async () => {
    setAccounts([
      [
        MINT,
        accountInfo(
          mintData({extensions: [transferFee(100, 5000n)]}),
          TOKEN_2022_PROGRAM_ID,
        ),
      ],
    ]);

    await expect(
      SolanaChain().sendToken({
        to: recipient.toBase58(),
        amount: '1.5',
        privateKey,
        contractAddress: MINT.toBase58(),
        decimal: 6,
      }),
    ).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(
        /^The token takes a fee on every transfer/,
      ),
    });
    expect(getAccountInfo).toHaveBeenCalledTimes(1);
  });

  it('refuses a non-transferable token', async () => {
    setAccounts([
      [
        MINT,
        accountInfo(
          mintData({extensions: [extension(ExtensionType.NonTransferable)]}),
          TOKEN_2022_PROGRAM_ID,
        ),
      ],
    ]);

    await expect(prepare()).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: 'The token cannot be transferred.',
    });
  });

  it('refuses when the network decimals differ from the wallet', async () => {
    setAccounts([
      [MINT, accountInfo(mintData({decimals: 9}), TOKEN_PROGRAM_ID)],
    ]);

    await expect(prepare({decimals: 6})).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(
        /^The token has 9 decimals on the network, not 6/,
      ),
    });
  });

  it('refuses a mint that no token program owns', async () => {
    setAccounts([[MINT, accountInfo(mintData(), HOOK_PROGRAM)]]);

    await expect(prepare()).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(
        /^The token does not belong to a Solana token program/,
      ),
    });
  });

  const PAST = Math.floor(Date.now() / 1000) - 3600;
  const FUTURE = Math.floor(Date.now() / 1000) + 30 * 86400;
  const setMint = extensions =>
    setAccounts([
      [
        MINT,
        accountInfo(
          mintData({extensions: [extensions]}),
          TOKEN_2022_PROGRAM_ID,
        ),
      ],
    ]);

  // The network counts such a token in other units than the wallet shows, so
  // the amount typed is not the amount the receiver sees.
  it.each([
    ['has a multiplier', multiplier(10)],
    ['has a new multiplier in effect', multiplier(1, 10, PAST)],
    ['gets a multiplier later', multiplier(1, 5, FUTURE)],
    ['has a multiplier that ends later', multiplier(10, 1, FUTURE)],
    ['earns interest', interest(0, 500)],
    ['earned interest before', interest(500, 0)],
  ])('refuses a token that %s', async (_, extensions) => {
    setMint(extensions);
    await expect(prepare()).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(/^The token shows its amounts/),
    });
  });

  it.each([
    ['multiplier is 1', multiplier(1)],
    ['multiplier went back to 1', multiplier(10, 1, PAST)],
    ['interest rate was never set', interest(0, 0)],
  ])('sends a token whose %s', async (_, extensions) => {
    setMint(extensions);
    const {transactionMessage} = await prepare();
    expect(programsOf(transactionMessage)).toContain(
      TOKEN_2022_PROGRAM_ID.toBase58(),
    );
  });

  it('keeps compute budget instructions after the transfer', async () => {
    setAccounts([[MINT, accountInfo(mintData(), TOKEN_PROGRAM_ID)]]);

    const {transactionMessage} = await prepareTokenTransferMessage({
      toAddress: recipient.toBase58(),
      solanaProvider: new Connection('http://premium'),
      contractAddress: MINT.toBase58(),
      amount: '1',
      decimals: 6,
      privateKey,
      estimateGas: 30000,
      gasFee: 1000,
    });

    expect(programsOf(transactionMessage)).toEqual([
      ATA_PROGRAM,
      TOKEN_PROGRAM_ID.toBase58(),
      COMPUTE_BUDGET,
      COMPUTE_BUDGET,
    ]);
  });
});

describe('SolanaChain.isValidAddress', () => {
  it.each([
    ['a wallet address', wallet.publicKey.toBase58(), true],
    ['an account of a program', ata(recipient, TOKEN_PROGRAM_ID), false],
    ['another network', '0x2222222222222222222222222222222222222222', false],
    ['some text', 'not an address!', false],
    ['nothing', undefined, false],
  ])('%s', (_, address, expected) => {
    expect(SolanaChain().isValidAddress({address})).toBe(expected);
  });
});
