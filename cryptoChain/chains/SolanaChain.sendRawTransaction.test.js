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
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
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
  let sendTransaction;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    sendTransaction = jest
      .spyOn(Connection.prototype, 'sendTransaction')
      .mockResolvedValue('broadcast-signature');
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('adds the wallet signature while keeping the co-signer signature already on the transaction', async () => {
    const transaction = buildPartiallySignedTxBase64();
    const {signature} = await SolanaChain().sendRawTransaction({
      payload: {signTypeData: {transaction}},
      privateKey,
    });
    expect(signature).toBe('broadcast-signature');

    expect(sendTransaction).toHaveBeenCalledTimes(1);
    const [sent, options] = sendTransaction.mock.calls[0];
    expect(sent).toBeInstanceOf(VersionedTransaction);
    expect(options).toMatchObject({skipPreflight: true});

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
});

// In-app swaps: each transaction a provider built is checked before it is
// priced or signed, and one swap sends at most a few transactions.
describe('SolanaChain swap checks', () => {
  const TOKEN_PROGRAM = new PublicKey(
    'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  );
  // As LI.FI sends it: co-signed, so the wallet does not refresh it.
  const providerTx = (instructions, lookupTables = []) => {
    const message = new TransactionMessage({
      payerKey: coSigner.publicKey,
      recentBlockhash,
      instructions: [].concat(instructions),
    }).compileToV0Message(lookupTables);
    const tx = new VersionedTransaction(message);
    tx.sign([coSigner]);
    return {data: Buffer.from(tx.serialize()).toString('base64')};
  };
  const assignWallet = providerTx(
    SystemProgram.assign({
      accountPubkey: wallet.publicKey,
      programId: recipient,
    }),
  );
  let simulate;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    simulate = jest.spyOn(Connection.prototype, 'simulateTransaction');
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
        [SystemProgram.allocate({accountPubkey: wallet.publicKey, space: 1})],
        solSwap,
        /stopped: it has a System instruction for your wallet/,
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
