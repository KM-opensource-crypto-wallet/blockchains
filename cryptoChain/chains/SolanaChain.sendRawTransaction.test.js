/**
 * SolanaChain.sendRawTransaction (solana_signAndSendTransaction): the wallet
 * must add its signature to the dApp's transaction, not rebuild the
 * transaction from its message, which would zero every signature slot and
 * drop a co-signer's signature before broadcast.
 *
 * Runner: node-env jest config (same as SolanaChain.signAllTransactions).
 */
import {Buffer} from 'buffer';
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SendTransactionError,
  StakeProgram,
  StakeAuthorizationLayout,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  VoteProgram,
} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {SolanaChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain';
import {SWAP_SOL_ALLOWANCE_LAMPORTS} from 'dok-wallet-blockchain-networks/helper/solanaTxReview';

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

// Our wallet, and a dApp-side co-signer that pays the fee.
const wallet = Keypair.fromSeed(Uint8Array.from({length: 32}, () => 7));
const coSigner = Keypair.fromSeed(Uint8Array.from({length: 32}, () => 3));
const privateKey = bs58.encode(wallet.secretKey);
const recipient = new PublicKey('11111111111111111111111111111112');
const recentBlockhash = bs58.encode(Uint8Array.from({length: 32}, () => 9));

// Two required signers: coSigner (fee payer, slot 0) and wallet (slot 1).
// The dApp signs its own slot first, as a partially signed multi-signer
// transaction would arrive over WalletConnect.
const buildPartiallySignedTxBase64 = () => {
  const message = new TransactionMessage({
    payerKey: coSigner.publicKey,
    recentBlockhash,
    instructions: [
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: recipient,
        lamports: 1000,
      }),
    ],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([coSigner]);
  return Buffer.from(tx.serialize()).toString('base64');
};

const verifies = (tx, index, publicKey) =>
  nacl.sign.detached.verify(
    tx.message.serialize(),
    tx.signatures[index],
    publicKey.toBytes(),
  );

describe('SolanaChain.sendRawTransaction (solana_signAndSendTransaction)', () => {
  let sendRawTransaction;
  let statuses;
  const sendForSite = () =>
    SolanaChain()
      .sendRawTransaction({
        payload: {signTypeData: {transaction: buildPartiallySignedTxBase64()}},
        privateKey,
      })
      .catch(e => e);
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    sendRawTransaction = jest
      .spyOn(Connection.prototype, 'sendRawTransaction')
      .mockResolvedValue('broadcast-signature');
    statuses = jest
      .spyOn(Connection.prototype, 'getSignatureStatuses')
      .mockResolvedValue({value: [{confirmationStatus: 'finalized'}]});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('adds the wallet signature while keeping the co-signer signature already on the transaction', async () => {
    const {signature} = await sendForSite();

    const [bytes, options] = sendRawTransaction.mock.calls[0];
    const sent = VersionedTransaction.deserialize(bytes);
    expect(options).toMatchObject({skipPreflight: true});
    // The id of a transaction is its first signature.
    expect(signature).toBe(bs58.encode(sent.signatures[0]));

    // Both required signatures are present and valid for the same message.
    expect(sent.message.header.numRequiredSignatures).toBe(2);
    expect(sent.message.staticAccountKeys[0].equals(coSigner.publicKey)).toBe(
      true,
    );
    expect(sent.message.staticAccountKeys[1].equals(wallet.publicKey)).toBe(
      true,
    );
    expect(verifies(sent, 0, coSigner.publicKey)).toBe(true);
    expect(verifies(sent, 1, wallet.publicKey)).toBe(true);
    // Rebuilding from `.message` would have left slot 0 all zeros.
    expect(sent.signatures[0].some(b => b !== 0)).toBe(true);
  });

  it('sends the same bytes again until the network has them', async () => {
    statuses
      .mockResolvedValueOnce({value: [null]})
      .mockResolvedValue({value: [{confirmationStatus: 'finalized'}]});
    await sendForSite();
    await new Promise(resolve => setTimeout(resolve, 2500));
    const payloads = sendRawTransaction.mock.calls.map(([bytes]) =>
      Buffer.from(bytes).toString('base64'),
    );
    expect(payloads.length).toBeGreaterThan(1);
    expect(new Set(payloads).size).toBe(1);
  });

  it('says that it may have been sent when the answer was lost', async () => {
    sendRawTransaction.mockRejectedValue(new Error('socket hang up'));
    expect(await sendForSite()).toMatchObject({
      maybeSent: true,
      txHash: expect.any(String),
    });
  });
});

// In-app swaps: each transaction a provider built is checked before it is
// priced or signed, and one swap sends at most a few transactions.
describe('SolanaChain swap checks', () => {
  const TOKEN_PROGRAM = new PublicKey(
    'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  );
  // As LI.FI sends it: co-signed, so the wallet does not refresh it.
  const providerTx = (instructions, lookupTables = [], payer = coSigner) => {
    const message = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash,
      instructions: [].concat(instructions),
    }).compileToV0Message(lookupTables);
    const tx = new VersionedTransaction(message);
    if (payer === coSigner) {
      tx.sign([coSigner]);
    }
    return {data: Buffer.from(tx.serialize()).toString('base64')};
  };
  const assignWallet = providerTx(
    SystemProgram.assign({
      accountPubkey: wallet.publicKey,
      programId: recipient,
    }),
  );
  const {
    customFetchWithTimeout,
  } = require('dok-wallet-blockchain-networks/helper');
  // The accounts a transaction can change, before and after its test run. The
  // last run is the answer to every later one, too.
  const answerAccounts = (...runs) => {
    const before = runs.map(run => run.pre);
    const after = runs.map(run => run.post);
    const next = list => (list.length > 1 ? list.shift() : list[0]);
    customFetchWithTimeout.mockImplementation(async (url, {body}) => {
      const answers = {
        getMultipleAccounts: ([addresses]) =>
          next(before) ?? addresses.map(() => null),
        simulateTransaction: ([, {accounts}]) => ({
          accounts: next(after) ?? accounts.addresses.map(() => null),
          err: runErrors.shift() ?? null,
        }),
        getFeeForMessage: () => nodeFee,
      };
      const {method, params} = JSON.parse(body);
      const value = answers[method](params);
      return {json: async () => ({result: {value}})};
    });
  };
  let simulate;
  let nodeFee;
  let runErrors;
  beforeEach(() => {
    nodeFee = 5000;
    runErrors = [];
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    simulate = jest.spyOn(Connection.prototype, 'simulateTransaction');
    answerAccounts();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('refuses to sign a swap that hands over the wallet account', async () => {
    await expect(
      SolanaChain().swap({
        swapData: assignWallet,
        from: wallet.publicKey.toBase58(),
        privateKey,
      }),
    ).rejects.toThrow(/The swap was stopped: this request assigns your wallet/);
    expect(simulate).not.toHaveBeenCalled();
  });

  it('refuses to price it, so the screen says why before Confirm', async () => {
    await expect(
      SolanaChain().getEstimateSwapFee({
        swapData: assignWallet,
        fromAddress: wallet.publicKey.toBase58(),
      }),
    ).rejects.toThrow(/The swap was stopped: this request assigns your wallet/);
  });

  it('refuses a swap that lets another address spend a token account', async () => {
    const approve = providerTx({
      programId: TOKEN_PROGRAM,
      keys: [
        {pubkey: recipient, isSigner: false, isWritable: true},
        {pubkey: coSigner.publicKey, isSigner: false, isWritable: false},
        {pubkey: wallet.publicKey, isSigner: true, isWritable: false},
      ],
      data: Buffer.from([4, 255, 255, 255, 255, 255, 255, 255, 255]),
    });
    await expect(
      SolanaChain().getEstimateSwapFee({
        swapData: approve,
        fromAddress: wallet.publicKey.toBase58(),
      }),
    ).rejects.toThrow(/The swap was stopped: .*spend tokens/);
  });

  // Each swap may send at most the amount shown of the coin or token being
  // swapped, counted over all its transactions.
  describe('amounts', () => {
    const fromAddress = wallet.publicKey.toBase58();
    const MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    const OTHER_MINT = new PublicKey(
      'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY4wQEHw2ZcV6cS',
    );
    const destination = new PublicKey(Uint8Array.from({length: 32}, () => 5));
    const WSOL = new PublicKey('So11111111111111111111111111111111111111112');
    const ATA_PROGRAM = new PublicKey(
      'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
    );
    // An owner's (by default the wallet's) associated account of a token.
    const associated = (mint, owner = wallet.publicKey) =>
      PublicKey.findProgramAddressSync(
        [owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()],
        ATA_PROGRAM,
      )[0];
    // Opens another owner's wrapped-SOL account (CreateIdempotent).
    const openOthersWsol = {
      programId: ATA_PROGRAM,
      keys: [
        wallet.publicKey,
        associated(WSOL, recipient),
        recipient,
        WSOL,
        SystemProgram.programId,
        TOKEN_PROGRAM,
      ].map(pubkey => ({pubkey, isSigner: false, isWritable: false})),
      data: Buffer.from([1]),
    };
    const ownAccount = associated(MINT);
    const tokenSwap = {
      amount: '2',
      contractAddress: MINT.toBase58(),
      decimal: 6,
    };
    const solSwap = {amount: '1'};
    const u64 = value => {
      const bytes = Buffer.alloc(8);
      bytes.writeBigUInt64LE(BigInt(value));
      return bytes;
    };
    const key = pubkey => ({pubkey, isSigner: false, isWritable: true});
    const walletSigns = {pubkey: wallet.publicKey, isSigner: true};
    const tokenIx = (accounts, data) => ({
      programId: TOKEN_PROGRAM,
      keys: [...accounts.map(key), walletSigns],
      data: Buffer.from(data),
    });
    const sendSol = (lamports, toPubkey = recipient) =>
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey,
        lamports,
      });
    // TransferChecked (source, mint, destination, wallet) and plain Transfer.
    const sendToken = (mint, raw) =>
      tokenIx([recipient, mint, destination], [12, ...u64(raw), 6]);
    const sendFrom = (source, raw) =>
      tokenIx([source, destination], [3, ...u64(raw)]);
    const closeTo = to => tokenIx([recipient, to], [9]);
    const estimate = (swapData, shown) =>
      SolanaChain().getEstimateSwapFee({swapData, fromAddress, ...shown});

    beforeEach(() => {
      jest
        .spyOn(Connection.prototype, 'getFeeForMessage')
        .mockResolvedValue({value: 5000});
    });

    it.each([
      [
        'sends more SOL than shown',
        [sendSol(1100000000)],
        solSwap,
        /stopped: it sends more SOL than the amount shown/,
      ],
      [
        'sends SOL on a token swap',
        [sendSol(20000000)],
        tokenSwap,
        /stopped: it also sends SOL that the swap screen does not show/,
      ],
      [
        'sends more of the token than shown',
        [sendToken(MINT, 2000001)],
        tokenSwap,
        /stopped: it sends more of the token than the amount shown/,
      ],
      [
        'sends the SOL shown and the same again as wrapped SOL',
        [sendSol(1000000000), sendToken(WSOL, 1000000000)],
        solSwap,
        /stopped: it sends more SOL than the amount shown/,
      ],
      [
        'wraps SOL for another owner and also sends wrapped SOL',
        [
          openOthersWsol,
          sendSol(1000000000, associated(WSOL, recipient)),
          sendToken(WSOL, 1000000000),
        ],
        solSwap,
        /stopped: it sends more SOL than the amount shown/,
      ],
      [
        'sends another token',
        [sendToken(OTHER_MINT, 1)],
        tokenSwap,
        /stopped: it sends a token other than the one shown/,
      ],
      [
        'sends a token from an account it cannot tell',
        [sendFrom(recipient, 1)],
        tokenSwap,
        /stopped: it sends a token other than the one shown/,
      ],
      [
        'closes a token account to another address',
        [closeTo(destination)],
        solSwap,
        /stopped: it closes one of your token accounts/,
      ],
      [
        'burns tokens',
        [tokenIx([recipient, MINT], [8, ...u64(1)])],
        tokenSwap,
        /stopped: it burns tokens from one of your token accounts/,
      ],
      [
        'has a System instruction it cannot read',
        [
          SystemProgram.nonceAuthorize({
            noncePubkey: recipient,
            authorizedPubkey: wallet.publicKey,
            newAuthorizedPubkey: recipient,
          }),
        ],
        solSwap,
        /stopped: it has a System instruction for your wallet/,
      ],
      [
        'turns the wallet account into one for data',
        [SystemProgram.allocate({accountPubkey: wallet.publicKey, space: 1})],
        solSwap,
        /stopped: this request turns your wallet account into one for data/,
      ],
      [
        'has an amount it cannot read',
        [sendSol(1)],
        {amount: 'all'},
        /stopped: the swap amount cannot be read/,
      ],
    ])('refuses a swap that %s', async (_, instructions, shown, error) => {
      await expect(estimate(providerTx(instructions), shown)).rejects.toThrow(
        error,
      );
    });

    it.each([
      [
        'the SOL shown plus rent for a new account',
        [sendSol(1000000000), sendSol(2039280)],
        solSwap,
      ],
      ['the token shown', [sendToken(MINT, 2000000)], tokenSwap],
      [
        'the SOL shown, wrapped in its own account first',
        [
          sendSol(1000000000, associated(WSOL)),
          sendFrom(associated(WSOL), 1000000000),
        ],
        solSwap,
      ],
      [
        'the token shown from its own account',
        [sendFrom(ownAccount, 2000000)],
        tokenSwap,
      ],
      [
        'a token account closed back to the wallet',
        [closeTo(wallet.publicKey)],
        tokenSwap,
      ],
    ])('prices a swap that sends %s', async (_, instructions, shown) => {
      await expect(
        estimate(providerTx(instructions), shown),
      ).resolves.toMatchObject({fee: 5000});
    });

    it('counts every transaction of the swap against the one amount', async () => {
      const leg = providerTx(sendSol(600000000));
      await expect(
        estimate({svmTransactions: [leg, leg]}, solSwap),
      ).rejects.toThrow(/stopped: it sends more SOL than the amount shown/);
    });

    it('reads the accounts a swap takes from its lookup tables', async () => {
      const table = new AddressLookupTableAccount({
        key: new PublicKey(Uint8Array.from({length: 32}, () => 6)),
        state: {
          deactivationSlot: 2n ** 64n - 1n,
          lastExtendedSlot: 0,
          lastExtendedSlotStartIndex: 0,
          addresses: [MINT],
        },
      });
      jest
        .spyOn(Connection.prototype, 'getAddressLookupTable')
        .mockResolvedValue({value: table});
      const swapData = providerTx([sendToken(MINT, 2000000)], [table]);
      await expect(estimate(swapData, tokenSwap)).resolves.toMatchObject({
        fee: 5000,
      });
    });

    it('checks the amount before signing the swap', async () => {
      await expect(
        SolanaChain().swap({
          swapData: providerTx(sendSol(2000000000)),
          from: fromAddress,
          privateKey,
          ...solSwap,
        }),
      ).rejects.toThrow(/stopped: it sends more SOL than the amount shown/);
      expect(simulate).not.toHaveBeenCalled();
    });

    // A provider's transaction takes the tokens from the usual account only.
    it.each([
      [1400000, /^The swap was stopped: only 1400000 of this token/],
      [2000000, /^expired$/],
    ])(
      'says why the test run failed with %d in the usual account',
      async (inUsual, reason) => {
        simulate.mockResolvedValue({value: {err: {InstructionError: [0, 1]}}});
        jest
          .spyOn(Connection.prototype, 'getParsedTokenAccountsByOwner')
          .mockResolvedValue({
            value: [
              [recipient, 5000000],
              [ownAccount, inUsual],
            ].map(([pubkey, amount]) => ({
              pubkey,
              account: {
                owner: TOKEN_PROGRAM,
                data: {
                  parsed: {info: {tokenAmount: {amount: String(amount)}}},
                },
              },
            })),
          });
        const {message} = await SolanaChain()
          .swap({
            swapData: providerTx([sendFrom(ownAccount, 2000000)]),
            from: fromAddress,
            privateKey,
            ...tokenSwap,
          })
          .catch(e => e);
        expect(message).toMatch(reason);
      },
    );

    it('allows wrapped SOL to be unwrapped to the wallet itself', async () => {
      await expect(
        estimate(
          providerTx([tokenIx([ownAccount, wallet.publicKey], [45, 0])]),
          solSwap,
        ),
      ).resolves.toBeDefined();
    });

    // SOL taken out of a token account, a batch of instructions, a new one.
    it.each([
      ['UnwrapLamports', 45],
      ['Batch', 255],
      ['an unknown one', 200],
    ])('refuses a token instruction it cannot read: %s', async (_, op) => {
      await expect(
        estimate(
          providerTx([tokenIx([ownAccount, destination], [op])]),
          solSwap,
        ),
      ).rejects.toThrow(
        /stopped: It has a token instruction for your wallet that the wallet cannot read/i,
      );
    });

    it('checks every transaction of the swap before signing the first', async () => {
      const leg = providerTx(sendSol(600000000));
      await expect(
        SolanaChain().swap({
          swapData: {svmTransactions: [leg, leg]},
          from: fromAddress,
          privateKey,
          ...solSwap,
        }),
      ).rejects.toThrow(/stopped: it sends more SOL than the amount shown/);
      expect(simulate).not.toHaveBeenCalled();
    });
  });

  // What the swap screen shows must also arrive, at the address it names.
  describe('what the swap pays out', () => {
    const SYSTEM = SystemProgram.programId;
    const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const me = wallet.publicKey.toBase58();
    const units = amount => {
      const data = Buffer.alloc(165);
      data.writeBigUInt64LE(BigInt(amount), 64);
      return data;
    };
    // The address itself, its usual account and its Token-2022 account.
    const accounts = ({sol = 0, token}) => [
      {lamports: sol, owner: SYSTEM, data: Buffer.alloc(0)},
      token === undefined
        ? null
        : {lamports: 2039280, owner: TOKEN_PROGRAM, data: units(token)},
      null,
    ];
    const answered = list =>
      list.map(
        account =>
          account && {
            ...account,
            data: [account.data.toString('base64'), 'base64'],
          },
      );
    const leg = providerTx(
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: recipient,
        lamports: 1000,
      }),
    );
    let sendRaw;
    let readAccounts;
    beforeEach(() => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      sendRaw = jest
        .spyOn(Connection.prototype, 'sendRawTransaction')
        .mockResolvedValue('signature');
      jest
        .spyOn(Connection.prototype, 'getSignatureStatuses')
        .mockResolvedValue({value: [{confirmationStatus: 'finalized'}]});
      readAccounts = jest.spyOn(
        Connection.prototype,
        'getMultipleAccountsInfo',
      );
    });
    // `runs`: what the test run of each transaction leaves behind.
    const swap = async ({before, runs, payout, legs = 1}) => {
      readAccounts.mockResolvedValue(accounts(before));
      runs.forEach(after =>
        simulate.mockResolvedValueOnce({
          value: {err: null, accounts: answered(accounts(after))},
        }),
      );
      const error = await SolanaChain()
        .swap({
          swapData: legs > 1 ? {svmTransactions: Array(legs).fill(leg)} : leg,
          from: me,
          privateKey,
          amount: '1',
          payout: {
            address: me,
            symbol: 'USDC',
            amount: '100',
            slippage: 1,
            contractAddress: MINT,
            decimal: 6,
            ...payout,
          },
        })
        .catch(e => e);
      return String(error?.message ?? 'sent');
    };

    it('is sent when the tokens arrive, also in a new account', async () => {
      await expect(
        swap({before: {token: 5000000}, runs: [{token: 104500000}]}),
      ).resolves.toBe('sent');
      await expect(swap({before: {}, runs: [{token: 99500000}]})).resolves.toBe(
        'sent',
      );
      expect(sendRaw).toHaveBeenCalled();
    });

    it.each([
      ['nothing arrives', {token: 5000000}, /the USDC would not arrive at/],
      ['far less arrives', {token: 6000000}, /only 1 of the 100 USDC shown/],
    ])('is refused when %s', async (_, after, reason) => {
      await expect(
        swap({before: {token: 5000000}, runs: [after]}),
      ).resolves.toMatch(reason);
      expect(sendRaw).not.toHaveBeenCalled();
    });

    it('asks for the accounts of the address the user chose', async () => {
      const chosen = coSigner.publicKey.toBase58();
      await swap({
        before: {},
        runs: [{token: 100000000}],
        payout: {address: chosen},
      });
      const asked = readAccounts.mock.calls[0][0].map(key => key.toBase58());
      expect(asked[0]).toBe(chosen);
      expect(simulate.mock.calls[0][1].accounts.addresses).toEqual(asked);
    });

    it('counts SOL and wrapped SOL, less what the wallet pays itself', async () => {
      const payout = {
        symbol: 'SOL',
        amount: '1',
        contractAddress: null,
        decimal: 9,
      };
      const before = {sol: 50000000, token: 0};
      await expect(
        swap({before, runs: [{sol: 1045000000, token: 0}], payout}),
      ).resolves.toBe('sent');
      await expect(
        swap({before, runs: [{sol: 49000000, token: 1000000000}], payout}),
      ).resolves.toBe('sent');
      await expect(
        swap({before, runs: [{sol: 49000000, token: 0}], payout}),
      ).resolves.toMatch(/SOL shown would arrive/);
    });

    it('is refused when a small amount of SOL does not arrive', async () => {
      const payout = {
        symbol: 'SOL',
        amount: '0.011',
        contractAddress: null,
        decimal: 9,
      };
      const before = {sol: 50000000};
      await expect(
        swap({before, runs: [{sol: 49995000}], payout}),
      ).resolves.toMatch(/SOL shown would arrive/);
      // Less a new account of 0.00204 SOL.
      await expect(
        swap({before, runs: [{sol: 58955000}], payout}),
      ).resolves.toBe('sent');
    });

    // The second transaction only tidies up: stopping there would leave the
    // swap half done although everything arrived.
    it('counts what already came with an earlier transaction', async () => {
      await expect(
        swap({
          before: {token: 5000000},
          runs: [{token: 105000000}, {token: 105000000}],
          legs: 2,
        }),
      ).resolves.toBe('sent');
      expect(readAccounts).toHaveBeenCalledTimes(1);
    });

    it('is not judged by a test run without the accounts', async () => {
      readAccounts.mockResolvedValue(accounts({}));
      simulate.mockResolvedValue({value: {err: null}});
      await expect(swap({before: {}, runs: []})).resolves.toBe('sent');
    });
  });

  // What a provider's own program moves inside its instruction shows only in
  // the test run.
  describe('what leaves the wallet inside a program', () => {
    const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const me = wallet.publicKey.toBase58();
    const tokens = new PublicKey(Uint8Array.from({length: 32}, () => 4));
    const instruction = {
      programId: new PublicKey(Uint8Array.from({length: 32}, () => 11)),
      keys: [
        {pubkey: wallet.publicKey, isSigner: true, isWritable: true},
        {pubkey: tokens, isSigner: false, isWritable: true},
      ],
      data: Buffer.from([1]),
    };
    const ownProgram = providerTx(instruction);
    // The accounts as `ownProgram` lists them: the fee payer, the wallet and
    // its USDC account.
    const state = (sol, usdc, rights) => [
      null,
      {
        lamports: Math.round(sol * 1e9),
        owner: SystemProgram.programId.toBase58(),
      },
      {
        lamports: 2039280,
        owner: TOKEN_PROGRAM.toBase58(),
        data: {
          parsed: {
            type: 'account',
            info: {
              mint: USDC,
              owner: me,
              ...rights,
              tokenAmount: {amount: String(usdc * 1e6), decimals: 6},
            },
          },
        },
      },
    ];
    let sendRaw;
    beforeEach(() => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      simulate.mockResolvedValue({value: {err: null}});
      sendRaw = jest
        .spyOn(Connection.prototype, 'sendRawTransaction')
        .mockResolvedValue('signature');
      jest
        .spyOn(Connection.prototype, 'getSignatureStatuses')
        .mockResolvedValue({value: [{confirmationStatus: 'finalized'}]});
    });
    const swapSol = async (...states) => {
      answerAccounts(
        ...states.slice(1).map((post, i) => ({pre: states[i], post})),
      );
      const error = await SolanaChain()
        .swap({
          swapData: {
            svmTransactions: Array(states.length - 1).fill(ownProgram),
          },
          from: me,
          privateKey,
          amount: '0.5',
        })
        .catch(e => e);
      return String(error?.message ?? 'sent');
    };

    it('signs when only the amount shown leaves', async () => {
      await expect(
        swapSol(state(100, 20000), state(99.5, 20000)),
      ).resolves.toBe('sent');
      expect(sendRaw).toHaveBeenCalled();
    });

    it.each([
      ['more SOL', state(1, 20000), /stopped: it would move more than/],
      ['a token', state(99.5, 0), /stopped: it would also move a coin/],
      [
        'the right to spend a token',
        state(99.5, 20000, {delegate: recipient.toBase58()}),
        /stopped: it would let another address spend/,
      ],
      [
        'the right to close a token account',
        state(99.5, 20000, {closeAuthority: recipient.toBase58()}),
        /stopped: it would let another address spend/,
      ],
    ])('refuses to sign when it also takes %s', async (_, after, reason) => {
      await expect(swapSol(state(100, 20000), after)).resolves.toMatch(reason);
      expect(sendRaw).not.toHaveBeenCalled();
    });

    // The node that read the accounts had not seen the first transaction yet.
    it('reads the accounts again before it refuses a later transaction', async () => {
      const [start, paid] = [state(100, 20000), state(99.5, 20000)];
      const swapTwo = async (...runs) => {
        answerAccounts(...runs.map(([pre, post]) => ({pre, post})));
        return SolanaChain().swap({
          swapData: {svmTransactions: [ownProgram, ownProgram]},
          from: me,
          privateKey,
          amount: '0.5',
        });
      };
      await expect(
        swapTwo([start, paid], [start, paid], [paid, paid]),
      ).resolves.toEqual(expect.any(String));
      expect(sendRaw).toHaveBeenCalledTimes(2);
      await expect(swapTwo([start, paid], [start, paid])).rejects.toThrow(
        /stopped: it would move more than/,
      );
      expect(sendRaw).toHaveBeenCalledTimes(3);
    });

    it('works the network fee out when the node does not know it', async () => {
      nodeFee = null;
      jest.spyOn(Connection.prototype, 'getLatestBlockhash').mockResolvedValue({
        blockhash: recentBlockhash,
        lastValidBlockHeight: 1000,
      });
      const allSpent = 99.5 - Number(SWAP_SOL_ALLOWANCE_LAMPORTS) / 1e9;
      const swapTo = async sol => {
        // The wallet pays the fee, so it is the first account.
        answerAccounts({
          pre: state(100, 20000).slice(1),
          post: state(sol, 20000).slice(1),
        });
        return SolanaChain().swap({
          swapData: providerTx(instruction, [], wallet),
          from: me,
          privateKey,
          amount: '0.5',
        });
      };
      await expect(swapTo(allSpent - 0.000005)).resolves.toEqual(
        expect.any(String),
      );
      await expect(swapTo(allSpent - 0.000006)).rejects.toThrow(
        /stopped: it would move more than/,
      );
    });

    it('does not sign when only the run with the accounts fails', async () => {
      runErrors = ['failed'];
      await expect(swapSol(state(100, 20000), state(1, 20000))).resolves.toBe(
        'expired',
      );
      expect(sendRaw).not.toHaveBeenCalled();
    });

    it('does not sign when no node gives the accounts', async () => {
      answerAccounts({pre: [], post: state(0, 0)});
      await expect(
        SolanaChain().swap({
          swapData: ownProgram,
          from: me,
          privateKey,
          amount: '0.5',
        }),
      ).rejects.toThrow();
      expect(sendRaw).not.toHaveBeenCalled();
    });

    it('lets a later transaction spend only what an earlier one brought', async () => {
      await expect(
        swapSol(state(100, 20000), state(99.5, 20080), state(99.5, 20000)),
      ).resolves.toBe('sent');
      expect(sendRaw).toHaveBeenCalledTimes(2);
      await expect(
        swapSol(state(100, 20000), state(99.5, 20080), state(99.5, 19999)),
      ).resolves.toMatch(/stopped: it would also move a coin/);
      expect(sendRaw).toHaveBeenCalledTimes(3);
    });
  });

  // The user would press again, and the first transaction would run twice.
  describe('a swap whose first transaction went out', () => {
    const legs = [600, 400].map(lamports =>
      providerTx(
        SystemProgram.transfer({
          fromPubkey: wallet.publicKey,
          toPubkey: recipient,
          lamports,
        }),
      ),
    );
    const swap = () =>
      SolanaChain()
        .swap({
          swapData: {svmTransactions: legs},
          from: wallet.publicKey.toBase58(),
          privateKey,
          amount: '1',
        })
        .catch(e => e);
    const idOf = bytes =>
      bs58.encode(VersionedTransaction.deserialize(bytes).signatures[0]);
    let sendRaw;
    let statuses;
    beforeEach(() => {
      simulate.mockResolvedValue({value: {err: null}});
      sendRaw = jest
        .spyOn(Connection.prototype, 'sendRawTransaction')
        .mockResolvedValue('signature');
      statuses = jest
        .spyOn(Connection.prototype, 'getSignatureStatuses')
        .mockResolvedValue({value: [{confirmationStatus: 'finalized'}]});
    });

    it('is not called failed when nobody confirms it in time', async () => {
      jest.useFakeTimers();
      statuses.mockResolvedValue({value: [null]});
      const running = swap();
      await jest.advanceTimersByTimeAsync(60000);
      const error = await running;
      jest.useRealTimers();
      expect(sendRaw).toHaveBeenCalledTimes(1);
      expect(error).toMatchObject({
        maybeSent: true,
        txHash: idOf(sendRaw.mock.calls[0][0]),
      });
    });

    describe('and whose second one fails its test run', () => {
      const passed = {value: {err: null}};
      const failed = {value: {err: 'no such account'}};
      const swapLater = async () => {
        jest.useFakeTimers();
        const running = swap();
        await jest.advanceTimersByTimeAsync(60000);
        const result = await running;
        jest.useRealTimers();
        return result;
      };

      it('goes on once the node has seen the first', async () => {
        simulate
          .mockResolvedValue(passed)
          .mockResolvedValueOnce(passed)
          .mockResolvedValueOnce(failed)
          .mockResolvedValueOnce(failed);
        expect(typeof (await swapLater())).toBe('string');
        expect(
          new Set(sendRaw.mock.calls.map(([bytes]) => idOf(bytes))).size,
        ).toBe(2);
      });

      it('does not sign the second when it keeps failing', async () => {
        simulate.mockResolvedValue(failed).mockResolvedValueOnce(passed);
        const error = await swapLater();
        const sent = new Set(sendRaw.mock.calls.map(([bytes]) => idOf(bytes)));
        expect(sent.size).toBe(1);
        expect(error).toMatchObject({maybeSent: true, txHash: [...sent][0]});
      });
    });

    it('is not called failed when the second one is refused', async () => {
      sendRaw.mockResolvedValueOnce('signature').mockRejectedValue(
        new SendTransactionError({
          action: 'send',
          signature: '',
          transactionMessage: 'Transaction simulation failed',
        }),
      );
      const error = await swap();
      expect(sendRaw).toHaveBeenCalledTimes(2);
      expect(error).toMatchObject({
        maybeSent: true,
        txHash: idOf(sendRaw.mock.calls[0][0]),
      });
    });
  });

  // Programs that hold what the wallet stakes or lends move it inside their
  // own instruction, where the amount checks cannot see it.
  describe('stake, vote and lending programs', () => {
    const stakeAccount = new PublicKey(Uint8Array.from({length: 32}, () => 4));
    const signedBy = programId => ({
      programId: new PublicKey(programId),
      keys: [
        {pubkey: stakeAccount, isSigner: false, isWritable: true},
        {pubkey: recipient, isSigner: false, isWritable: true},
        {pubkey: wallet.publicKey, isSigner: true, isWritable: false},
      ],
      data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    it.each([
      [
        'lets another address stake from a stake account',
        StakeProgram.authorize({
          stakePubkey: stakeAccount,
          authorizedPubkey: wallet.publicKey,
          newAuthorizedPubkey: recipient,
          stakeAuthorizationType: StakeAuthorizationLayout.Staker,
        }).instructions,
        /the Stake program/,
      ],
      [
        'withdraws from a stake account',
        StakeProgram.withdraw({
          stakePubkey: stakeAccount,
          authorizedPubkey: wallet.publicKey,
          toPubkey: recipient,
          lamports: 1,
        }).instructions,
        /the Stake program/,
      ],
      [
        'withdraws from a vote account',
        VoteProgram.withdraw({
          votePubkey: stakeAccount,
          authorizedWithdrawerPubkey: wallet.publicKey,
          lamports: 1,
          toPubkey: recipient,
        }).instructions,
        /the Vote program/,
      ],
      [
        'calls Kamino Lend',
        [signedBy('KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD')],
        /Kamino Lend/,
      ],
      [
        'calls marginfi',
        [signedBy('MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA')],
        /marginfi/,
      ],
    ])('refuses a swap that %s', async (_, instructions, program) => {
      await expect(
        SolanaChain().getEstimateSwapFee({
          swapData: providerTx(instructions),
          fromAddress: wallet.publicKey.toBase58(),
          amount: '1',
        }),
      ).rejects.toThrow(
        new RegExp(
          `The swap was stopped: it has an instruction for ${program.source}`,
        ),
      );
    });

    it('refuses a swap that hands a stake account to another address', async () => {
      await expect(
        SolanaChain().getEstimateSwapFee({
          swapData: providerTx(
            StakeProgram.authorize({
              stakePubkey: stakeAccount,
              authorizedPubkey: wallet.publicKey,
              newAuthorizedPubkey: recipient,
              stakeAuthorizationType: StakeAuthorizationLayout.Withdrawer,
            }).instructions,
          ),
          fromAddress: wallet.publicKey.toBase58(),
          amount: '1',
        }),
      ).rejects.toThrow(
        /The swap was stopped: this request lets another address withdraw/,
      );
    });
  });

  // The fee the wallet pays for a swap: the node's fee (which holds the
  // priority fee) or, without one, the most the transaction can cost; a
  // swap whose fees can add up to more than 0.05 SOL is refused.
  describe('network fee', () => {
    const fromAddress = wallet.publicKey.toBase58();
    // Paid by the wallet, so the wallet refreshes its blockhash. Without
    // `units` it sets no unit limit and the network's default applies.
    const walletTx = (units, microLamports) => {
      const message = new TransactionMessage({
        payerKey: wallet.publicKey,
        recentBlockhash,
        instructions: [
          ...(units ? [ComputeBudgetProgram.setComputeUnitLimit({units})] : []),
          ComputeBudgetProgram.setComputeUnitPrice({microLamports}),
          SystemProgram.transfer({
            fromPubkey: wallet.publicKey,
            toPubkey: recipient,
            lamports: 1000,
          }),
        ],
      }).compileToV0Message();
      return {
        data: Buffer.from(
          new VersionedTransaction(message).serialize(),
        ).toString('base64'),
      };
    };
    const estimate = swapData =>
      SolanaChain().getEstimateSwapFee({swapData, fromAddress, amount: '1'});
    let nodeFee;
    beforeEach(() => {
      jest.spyOn(Connection.prototype, 'getLatestBlockhash').mockResolvedValue({
        blockhash: recentBlockhash,
        lastValidBlockHeight: 1,
      });
      nodeFee = jest.spyOn(Connection.prototype, 'getFeeForMessage');
    });

    it('takes the node’s fee as it is, without adding the priority fee again', async () => {
      nodeFee.mockResolvedValue({value: 1005000});
      await expect(estimate(walletTx(200000, 5000000))).resolves.toMatchObject({
        fee: 1005000,
      });
    });

    it('takes the most the transaction can cost when the node has no fee', async () => {
      nodeFee.mockResolvedValue({value: null});
      // 5,000 for the signature + 6,000 units (the default for its two
      // built-in instructions) x 5 lamports.
      await expect(estimate(walletTx(null, 5000000))).resolves.toMatchObject({
        fee: 35000,
      });
    });

    it('stops the swap when neither the node nor the transaction gives a fee', async () => {
      nodeFee.mockResolvedValue({value: null});
      const review = require('dok-wallet-blockchain-networks/helper/solanaTxReview');
      const facts = jest
        .spyOn(review, 'getSolanaFeeFacts')
        .mockReturnValue(null);
      try {
        await expect(estimate(walletTx(null, 5000000))).rejects.toThrow(
          /The swap was stopped: its network fee could not be worked out/,
        );
      } finally {
        facts.mockRestore();
      }
    });

    it('refuses a swap whose fees can add up to more than 0.05 SOL', async () => {
      nodeFee.mockResolvedValue({value: 5000});
      // 1,400,000 units x 20 lamports, twice.
      const leg = walletTx(1400000, 20000000);
      await expect(estimate(leg)).resolves.toMatchObject({fee: 5000});
      await expect(estimate({svmTransactions: [leg, leg]})).rejects.toThrow(
        /The swap was stopped: its network fees can add up to 0.05601 SOL/,
      );
    });
  });

  // The accounts a swap is checked against come from its lookup tables, so a
  // second node must read them the same way.
  describe('lookup tables', () => {
    const {
      getFreeRPCUrl,
    } = require('dok-wallet-blockchain-networks/rpcUrls/rpcUrls');
    const tableKey = new PublicKey(Uint8Array.from({length: 32}, () => 6));
    const tableOf = addresses =>
      new AddressLookupTableAccount({
        key: tableKey,
        state: {
          deactivationSlot: 2n ** 64n - 1n,
          lastExtendedSlot: 0,
          lastExtendedSlotStartIndex: 0,
          addresses,
        },
      });
    const lookedUp = new PublicKey(Uint8Array.from({length: 32}, () => 8));
    const elsewhere = new PublicKey(Uint8Array.from({length: 32}, () => 12));
    const swapData = providerTx(
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: lookedUp,
        lamports: 1000,
      }),
      [tableOf([lookedUp])],
    );
    const estimate = () =>
      SolanaChain().getEstimateSwapFee({
        swapData,
        fromAddress: wallet.publicKey.toBase58(),
        amount: '1',
      });
    const tablesBy = answers =>
      jest
        .spyOn(Connection.prototype, 'getAddressLookupTable')
        .mockImplementation(function () {
          return answers[this.rpcEndpoint]();
        });
    beforeEach(() => {
      getFreeRPCUrl.mockReturnValue(['http://other']);
      jest
        .spyOn(Connection.prototype, 'getFeeForMessage')
        .mockResolvedValue({value: 5000});
    });
    afterEach(() => {
      getFreeRPCUrl.mockReturnValue([]);
    });

    it('prices a swap when both nodes read the tables alike', async () => {
      const read = tablesBy({
        'http://localhost': async () => ({value: tableOf([lookedUp])}),
        'http://other': async () => ({value: tableOf([lookedUp])}),
      });
      await expect(estimate()).resolves.toMatchObject({fee: 5000});
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('refuses a swap when the second node reads them differently', async () => {
      tablesBy({
        'http://localhost': async () => ({value: tableOf([lookedUp])}),
        'http://other': async () => ({value: tableOf([elsewhere])}),
      });
      await expect(estimate()).rejects.toThrow(
        /The swap was stopped: two nodes read the accounts it uses differently/,
      );
    });

    it('goes on when the second node has not caught up with the table', async () => {
      tablesBy({
        'http://localhost': async () => ({
          value: tableOf([lookedUp, elsewhere]),
        }),
        'http://other': async () => ({value: tableOf([lookedUp])}),
      });
      // Uses the entry the second node does not have yet.
      const toLaterEntry = providerTx(
        SystemProgram.transfer({
          fromPubkey: wallet.publicKey,
          toPubkey: elsewhere,
          lamports: 1000,
        }),
        [tableOf([lookedUp, elsewhere])],
      );
      await expect(
        SolanaChain().getEstimateSwapFee({
          swapData: toLaterEntry,
          fromAddress: wallet.publicKey.toBase58(),
          amount: '1',
        }),
      ).resolves.toMatchObject({fee: 5000});
    });

    it('refuses a swap when an entry both nodes have differs', async () => {
      tablesBy({
        'http://localhost': async () => ({
          value: tableOf([lookedUp, elsewhere]),
        }),
        'http://other': async () => ({value: tableOf([elsewhere])}),
      });
      await expect(estimate()).rejects.toThrow(/read the accounts/);
    });

    // Every transaction was checked before the first was sent; a refusal
    // once it landed would leave the route half done.
    it('reads the tables of a later transaction once, before the first is sent', async () => {
      let otherReads = 0;
      tablesBy({
        'http://localhost': async () => ({value: tableOf([lookedUp])}),
        'http://other': async () => {
          otherReads += 1;
          return {value: tableOf([otherReads > 3 ? elsewhere : lookedUp])};
        },
      });
      simulate.mockResolvedValue({value: {err: null}});
      const sent = jest
        .spyOn(Connection.prototype, 'sendRawTransaction')
        .mockResolvedValue('sent');
      jest
        .spyOn(Connection.prototype, 'getSignatureStatuses')
        .mockResolvedValue({value: [{confirmationStatus: 'confirmed'}]});
      await expect(
        SolanaChain().swap({
          swapData: {svmTransactions: [swapData, swapData]},
          from: wallet.publicKey.toBase58(),
          privateKey,
          amount: '1',
        }),
      ).resolves.toBeTruthy();
      // Both before the first is sent, and the first again when it is.
      expect(otherReads).toBe(3);
      expect(sent).toHaveBeenCalled();
    });

    it('goes on when the second node does not answer', async () => {
      tablesBy({
        'http://localhost': async () => ({value: tableOf([lookedUp])}),
        'http://other': async () => {
          throw new Error('offline');
        },
      });
      await expect(estimate()).resolves.toMatchObject({fee: 5000});
    });
  });

  it('refuses a swap of more than 4 transactions', async () => {
    const legs = Array.from({length: 5}, () => assignWallet);
    await expect(
      SolanaChain().getEstimateSwapFee({
        swapData: {svmTransactions: legs},
        fromAddress: wallet.publicKey.toBase58(),
      }),
    ).rejects.toThrow(/The swap was stopped: it needs 5 transactions/);
  });
});
