/**
 * Solana WalletConnect transaction review (solana_signTransaction,
 * solana_signAndSendTransaction, solana_signAllTransactions).
 *
 * Runner: node-env jest config (same as the other Solana suites).
 */
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  AuthorityType,
  createApproveCheckedInstruction,
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createAssociatedTokenAccountInstruction,
  createBurnCheckedInstruction,
  createCloseAccountInstruction,
  createFreezeAccountInstruction,
  createMintToInstruction,
  createRevokeInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  createTransferCheckedWithFeeInstruction,
  createTransferInstruction,
  createWithdrawWithheldTokensFromAccountsInstruction,
  TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';
import bs58 from 'bs58';
import {Buffer} from 'buffer';
import {
  getSolanaFeeFacts,
  getSolanaTakeoverReason,
  reviewSolanaRequest,
} from 'dok-wallet-blockchain-networks/helper/solanaTxReview';

const wallet = Keypair.fromSeed(Uint8Array.from({length: 32}, () => 7));
const other = Keypair.fromSeed(
  Uint8Array.from({length: 32}, () => 8),
).publicKey;
const tokenAccount = Keypair.fromSeed(
  Uint8Array.from({length: 32}, () => 9),
).publicKey;
const WALLET = wallet.publicKey.toBase58();
const blockhash = bs58.encode(Uint8Array.from({length: 32}, () => 5));

const txBase64 = (instructions, payer = wallet.publicKey) =>
  Buffer.from(
    new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer,
        recentBlockhash: blockhash,
        instructions,
      }).compileToV0Message(),
    ).serialize(),
  ).toString('base64');
const review = instructions =>
  reviewSolanaRequest({transaction: txBase64(instructions)}, WALLET);
const row = (r, label) => r.rows.find(x => x.label === label)?.value;

describe('reviewSolanaRequest', () => {
  it('shows a SOL transfer and the decoded fee payer without a warning', () => {
    const r = review([
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: other,
        lamports: 1500000000,
      }),
    ]);
    expect(r.level).toBe('none');
    expect(r.blocked).toBe(false);
    expect(row(r, 'Fee payer')).toBe(WALLET);
    expect(row(r, 'Sends')).toBe(`1.5 SOL to ${other.toBase58()}`);
  });

  it('shows SOL that funds a new account, with no warning', () => {
    const newAccount = Keypair.fromSeed(
      Uint8Array.from({length: 32}, () => 11),
    ).publicKey;
    const r = review([
      SystemProgram.createAccount({
        fromPubkey: wallet.publicKey,
        newAccountPubkey: newAccount,
        lamports: 1000000000,
        space: 0,
        programId: SystemProgram.programId,
      }),
    ]);
    expect(r.level).toBe('none');
    expect(row(r, 'Sends')).toBe(
      `1 SOL to new account ${newAccount.toBase58()}`,
    );
  });

  it('shows SOL that funds a new account derived from a seed', async () => {
    const newAccount = await PublicKey.createWithSeed(
      wallet.publicKey,
      'stake:0',
      other,
    );
    const r = review([
      SystemProgram.createAccountWithSeed({
        fromPubkey: wallet.publicKey,
        newAccountPubkey: newAccount,
        basePubkey: wallet.publicKey,
        seed: 'stake:0',
        lamports: 2500000,
        space: 200,
        programId: other,
      }),
    ]);
    expect(r.level).toBe('none');
    expect(row(r, 'Sends')).toBe(
      `0.0025 SOL to new account ${newAccount.toBase58()}`,
    );
  });

  it('does not show an amount when the instruction is too short to hold one', () => {
    // Index only (CreateAccount, then Transfer), with no lamports after it.
    for (const index of [0, 2]) {
      const r = review([
        new TransactionInstruction({
          programId: SystemProgram.programId,
          keys: [
            {pubkey: wallet.publicKey, isSigner: true, isWritable: true},
            {pubkey: other, isSigner: false, isWritable: true},
          ],
          data: Buffer.from([index, 0, 0, 0]),
        }),
      ]);
      expect(r.level).toBe('danger');
      expect(row(r, 'Sends')).toMatch(/an amount the wallet cannot read/);
    }
  });

  it('marks other System instructions for the wallet as danger', () => {
    const r = review([
      SystemProgram.nonceWithdraw({
        noncePubkey: tokenAccount,
        authorizedPubkey: wallet.publicKey,
        toPubkey: other,
        lamports: 1000000000,
      }),
    ]);
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(row(r, 'System instruction')).toBe('#5');
  });

  it('leaves SOL sent to the wallet without a warning', () => {
    const r = review([
      SystemProgram.transfer({
        fromPubkey: other,
        toPubkey: wallet.publicKey,
        lamports: 5,
      }),
    ]);
    expect(r.level).toBe('none');
  });

  // A transaction that starts by advancing a nonce never expires.
  it('flags a durable-nonce transaction, more strongly when the site keeps it', () => {
    const tx = txBase64([
      SystemProgram.nonceAdvance({
        noncePubkey: tokenAccount,
        authorizedPubkey: wallet.publicKey,
      }),
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: other,
        lamports: 5,
      }),
    ]);
    const sent = reviewSolanaRequest(
      {transaction: tx},
      WALLET,
      'solana_signAndSendTransaction',
    );
    expect(sent.level).toBe('warn');
    expect(row(sent, 'Expires')).toBe('Never (durable nonce)');
    const kept = reviewSolanaRequest(
      {transaction: tx},
      WALLET,
      'solana_signTransaction',
    );
    expect(kept.level).toBe('danger');
    expect(kept.blocked).toBe(false);
    expect(kept.reasons.join(' ')).toMatch(/never expires/);
    // A nonce advance that is not the first instruction changes nothing.
    const later = review([
      SystemProgram.transfer({
        fromPubkey: other,
        toPubkey: wallet.publicKey,
        lamports: 5,
      }),
      SystemProgram.nonceAdvance({
        noncePubkey: tokenAccount,
        authorizedPubkey: wallet.publicKey,
      }),
    ]);
    expect(later.level).toBe('none');
    expect(row(later, 'Expires')).toBeUndefined();
  });

  it('marks closing a token account to another address as danger', () => {
    const toOther = review([
      createCloseAccountInstruction(tokenAccount, other, wallet.publicKey),
    ]);
    expect(toOther.level).toBe('danger');
    expect(row(toOther, 'Closes token account')).toBe(
      `${tokenAccount.toBase58()}, its SOL goes to ${other.toBase58()}`,
    );
    const toWallet = review([
      createCloseAccountInstruction(
        tokenAccount,
        wallet.publicKey,
        wallet.publicKey,
      ),
    ]);
    expect(toWallet.level).toBe('none');
    expect(row(toWallet, 'Closes token account')).toBe(
      `${tokenAccount.toBase58()}, its SOL goes to ${WALLET}`,
    );
  });

  it('warns when tokens are burned from the wallet', () => {
    const r = review([
      createBurnCheckedInstruction(
        tokenAccount,
        other,
        wallet.publicKey,
        2500000n,
        6,
      ),
    ]);
    expect(r.level).toBe('warn');
    expect(row(r, 'Burns tokens')).toBe(
      `2.5 of ${other.toBase58()} from token account ${tokenAccount.toBase58()}`,
    );
  });

  it('blocks assigning the wallet account to another program', () => {
    const tx = txBase64([
      SystemProgram.assign({accountPubkey: wallet.publicKey, programId: other}),
    ]);
    const r = reviewSolanaRequest({transaction: tx}, WALLET);
    expect(r.blocked).toBe(true);
    expect(r.level).toBe('danger');
    expect(getSolanaTakeoverReason(tx, WALLET)).toMatch(/assigns your wallet/);
  });

  // Creating an account on the wallet's own address makes another program its
  // owner, the same as Assign. It works while the wallet holds no SOL;
  // CreateAccountAllowPrefund (13: new account first) also when it does.
  it('blocks creating an account on the wallet address', () => {
    const create = SystemProgram.createAccount({
      fromPubkey: other,
      newAccountPubkey: wallet.publicKey,
      lamports: 1,
      space: 0,
      programId: other,
    });
    const allowPrefund = new TransactionInstruction({
      programId: SystemProgram.programId,
      keys: [
        {pubkey: wallet.publicKey, isSigner: true, isWritable: true},
        {pubkey: other, isSigner: true, isWritable: true},
      ],
      data: Buffer.concat([Buffer.from([13]), create.data.subarray(1)]),
    });
    for (const instruction of [create, allowPrefund]) {
      const tx = txBase64([instruction]);
      const r = reviewSolanaRequest({transaction: tx}, WALLET);
      expect(r.blocked).toBe(true);
      expect(r.level).toBe('danger');
      expect(getSolanaTakeoverReason(tx, WALLET)).toMatch(
        /assigns your wallet/,
      );
    }
  });

  it('does not block creating an account on another address', () => {
    const tx = txBase64([
      new TransactionInstruction({
        programId: SystemProgram.programId,
        keys: [
          {pubkey: other, isSigner: true, isWritable: true},
          {pubkey: wallet.publicKey, isSigner: true, isWritable: true},
        ],
        data: Buffer.alloc(52, 0).fill(13, 0, 1),
      }),
    ]);
    expect(getSolanaTakeoverReason(tx, WALLET)).toBeNull();
  });

  it.each([AuthorityType.AccountOwner, AuthorityType.CloseAccount])(
    'blocks handing a token account authority (%s) to someone else',
    authorityType => {
      const r = review([
        createSetAuthorityInstruction(
          tokenAccount,
          wallet.publicKey,
          authorityType,
          other,
        ),
      ]);
      expect(r.blocked).toBe(true);
    },
  );

  it('does not block clearing the close authority (it falls back to the owner)', () => {
    const tx = txBase64([
      createSetAuthorityInstruction(
        tokenAccount,
        wallet.publicKey,
        AuthorityType.CloseAccount,
        null,
      ),
    ]);
    const r = reviewSolanaRequest({transaction: tx}, WALLET);
    expect(r.blocked).toBe(false);
    expect(row(r, 'New holder')).toBe('The owner of the token account');
    expect(getSolanaTakeoverReason(tx, WALLET)).toBeNull();
  });

  it('only warns when revoking a mint authority (token launch)', () => {
    const r = review([
      createSetAuthorityInstruction(
        tokenAccount,
        wallet.publicKey,
        AuthorityType.MintTokens,
        null,
      ),
    ]);
    expect(r.blocked).toBe(false);
    expect(r.level).toBe('warn');
    expect(row(r, 'Changes who may')).toBe('Creating new tokens');
    expect(row(r, 'Token')).toBe(tokenAccount.toBase58());
    expect(row(r, 'New holder')).toBe('Nobody, for good');
  });

  it.each([
    [AuthorityType.MintTokens, 'Creating new tokens'],
    [AuthorityType.FreezeAccount, 'Freezing token accounts'],
    [AuthorityType.PermanentDelegate, 'Moving tokens out of any account'],
  ])('shows who gets a token right (%s) and marks it danger', (type, name) => {
    const r = review([
      createSetAuthorityInstruction(
        tokenAccount,
        wallet.publicKey,
        type,
        other,
      ),
    ]);
    expect(r.level).toBe('danger');
    expect(row(r, 'Changes who may')).toBe(name);
    expect(row(r, 'New holder')).toBe(other.toBase58());
    expect(r.reasons.join(' ')).toContain(other.toBase58());
  });

  describe('for an account the wallet shares with others', () => {
    const shared = Keypair.fromSeed(
      Uint8Array.from({length: 32}, () => 12),
    ).publicKey;
    const signers = [other, wallet.publicKey];

    it.each([
      [
        'transfer',
        createTransferInstruction(tokenAccount, other, shared, 5n, signers),
        'Sends tokens',
      ],
      [
        'checked transfer',
        createTransferCheckedInstruction(
          tokenAccount,
          other,
          tokenAccount,
          shared,
          5n,
          6,
          signers,
        ),
        'Sends tokens',
      ],
      [
        'transfer with a fee',
        createTransferCheckedWithFeeInstruction(
          tokenAccount,
          other,
          tokenAccount,
          shared,
          5n,
          6,
          1n,
          signers,
        ),
        'Sends tokens',
      ],
      [
        'approval',
        createApproveInstruction(tokenAccount, other, shared, 5n, signers),
        'Delegate',
      ],
      [
        'close',
        createCloseAccountInstruction(tokenAccount, other, shared, signers),
        'Closes token account',
      ],
      [
        'mint',
        createMintToInstruction(other, tokenAccount, shared, 5n, signers),
        'Mints tokens',
      ],
    ])('shows a %s and the account it acts for', (_, instruction, shown) => {
      const r = review([instruction]);
      expect(r.level).toBe('danger');
      expect(row(r, 'Acts for')).toBe(shared.toBase58());
      expect(row(r, shown)).toEqual(expect.any(String));
      expect(r.reasons.join(' ')).toMatch(/share with others/);
    });

    it('refuses to help hand the account to someone else', () => {
      const tx = txBase64([
        createSetAuthorityInstruction(
          tokenAccount,
          shared,
          AuthorityType.AccountOwner,
          other,
          signers,
        ),
      ]);
      expect(getSolanaTakeoverReason(tx, WALLET)).toMatch(/another address/);
    });

    it('says nothing when the wallet is not one of the signers', () => {
      const r = review([
        createTransferInstruction(tokenAccount, other, shared, 5n, [other]),
      ]);
      expect(row(r, 'Acts for')).toBeUndefined();
      expect(r.level).toBe('none');
    });
  });

  it('marks an unlimited token delegate as danger', () => {
    const unlimited = review([
      createApproveInstruction(
        tokenAccount,
        other,
        wallet.publicKey,
        2n ** 64n - 1n,
      ),
    ]);
    expect(unlimited.level).toBe('danger');
    expect(unlimited.blocked).toBe(false);
    expect(row(unlimited, 'Delegate')).toBe(other.toBase58());
    expect(row(unlimited, 'Amount')).toBe('Unlimited');
  });

  // Approve names neither the token nor its decimals.
  it('needs an acknowledgement for any amount a plain approval gives', () => {
    const bounded = review([
      createApproveInstruction(tokenAccount, other, wallet.publicKey, 10n),
    ]);
    expect(bounded.level).toBe('danger');
    expect(row(bounded, 'Token account')).toBe(tokenAccount.toBase58());
    expect(row(bounded, 'Amount')).toBe('10 (smallest unit)');
    expect(bounded.reasons.join(' ')).toMatch(/cannot tell which token/);
    const none = review([
      createApproveInstruction(tokenAccount, other, wallet.publicKey, 0n),
    ]);
    expect(none.level).toBe('none');
  });

  it('shows the token and the amount of a checked approval', () => {
    const mint = Keypair.fromSeed(
      Uint8Array.from({length: 32}, () => 10),
    ).publicKey;
    const approve = (amount, decimals = 6) =>
      review([
        createApproveCheckedInstruction(
          tokenAccount,
          mint,
          other,
          wallet.publicKey,
          amount,
          decimals,
        ),
      ]);
    const bounded = approve(1500000n);
    expect(row(bounded, 'Token account')).toBe(tokenAccount.toBase58());
    expect(row(bounded, 'Token')).toBe(mint.toBase58());
    expect(row(bounded, 'Delegate')).toBe(other.toBase58());
    expect(row(bounded, 'Amount')).toBe('1.5');
    expect(bounded.level).toBe('warn');
    // A trillion whole tokens, or more than half of what the field holds.
    expect(approve(10n ** 18n).level).toBe('danger');
    expect(approve(10n ** 18n - 1n).level).toBe('warn');
    expect(approve(2n ** 63n, 9).level).toBe('danger');
    expect(approve(2n ** 63n - 1n, 9).level).toBe('warn');
  });

  it('shows token transfers sent from the wallet', () => {
    const mint = Keypair.fromSeed(
      Uint8Array.from({length: 32}, () => 10),
    ).publicKey;
    const r = review([
      createTransferInstruction(tokenAccount, other, wallet.publicKey, 5n),
      createTransferCheckedInstruction(
        tokenAccount,
        mint,
        other,
        wallet.publicKey,
        1500000n,
        6,
      ),
    ]);
    expect(r.level).toBe('none');
    const sends = r.rows
      .filter(x => x.label === 'Sends tokens')
      .map(x => x.value);
    expect(sends).toEqual([
      `5 (smallest unit) to token account ${other.toBase58()}`,
      `1.5 of ${mint.toBase58()} to token account ${other.toBase58()}`,
    ]);
  });

  it('warns when a destination comes from an address lookup table', () => {
    const table = new AddressLookupTableAccount({
      key: Keypair.fromSeed(Uint8Array.from({length: 32}, () => 11)).publicKey,
      state: {
        deactivationSlot: 2n ** 64n - 1n,
        lastExtendedSlot: 0,
        lastExtendedSlotStartIndex: 0,
        addresses: [other],
      },
    });
    const tx = Buffer.from(
      new VersionedTransaction(
        new TransactionMessage({
          payerKey: wallet.publicKey,
          recentBlockhash: blockhash,
          instructions: [
            createTransferInstruction(
              tokenAccount,
              other,
              wallet.publicKey,
              5n,
            ),
          ],
        }).compileToV0Message([table]),
      ).serialize(),
    ).toString('base64');
    const r = reviewSolanaRequest({transaction: tx}, WALLET);
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(row(r, 'Sends tokens')).toMatch(/lookup table/);
    expect(r.reasons.join(' ')).toMatch(/lookup table/);
  });

  it('reviews the field the signer uses for each method', () => {
    const approve = txBase64([
      createApproveInstruction(
        tokenAccount,
        other,
        wallet.publicKey,
        2n ** 64n - 1n,
      ),
    ]);
    const data = {transaction: approve, transactions: []};
    expect(
      reviewSolanaRequest(data, WALLET, 'solana_signAndSendTransaction').level,
    ).toBe('danger');
    expect(
      reviewSolanaRequest(data, WALLET, 'solana_signTransaction').level,
    ).toBe('danger');
    expect(
      reviewSolanaRequest(
        {transaction: undefined, transactions: [approve]},
        WALLET,
        'solana_signAllTransactions',
      ).level,
    ).toBe('danger');
  });

  it('marks instructions for programs it cannot check as danger, not blocked', () => {
    const r = review([
      new TransactionInstruction({
        programId: other,
        keys: [{pubkey: wallet.publicKey, isSigner: true, isWritable: true}],
        data: Buffer.from([1, 2, 3]),
      }),
    ]);
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(row(r, 'Other programs')).toBe(other.toBase58());
  });

  it('reviews every transaction of signAllTransactions', () => {
    const ok = txBase64([
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: other,
        lamports: 1,
      }),
    ]);
    const bad = txBase64([
      SystemProgram.assign({accountPubkey: wallet.publicKey, programId: other}),
    ]);
    const r = reviewSolanaRequest({transactions: [ok, bad]}, WALLET);
    expect(r.blocked).toBe(true);
    expect(row(r, 'Transactions')).toBe('2');
  });

  it('flags an unreadable transaction as danger and returns no takeover', () => {
    expect(reviewSolanaRequest({transaction: 'AAAA'}, WALLET).level).toBe(
      'danger',
    );
    expect(getSolanaTakeoverReason('AAAA', WALLET)).toBeNull();
  });
});

// The most the transaction can cost its fee payer is always shown when the
// wallet pays: base fee plus unit limit x unit price.
describe('reviewSolanaRequest network fee', () => {
  const transfer = SystemProgram.transfer({
    fromPubkey: wallet.publicKey,
    toPubkey: other,
    lamports: 1,
  });

  it('shows the base fee of a plain transfer', () => {
    const r = review([transfer]);
    expect(row(r, 'Network fee (max)')).toBe('0.000005 SOL');
    expect(r.level).toBe('none');
  });

  it('adds the priority fee from the unit limit and unit price', () => {
    const r = review([
      ComputeBudgetProgram.setComputeUnitLimit({units: 200000}),
      ComputeBudgetProgram.setComputeUnitPrice({microLamports: 10000}),
      transfer,
    ]);
    // 200,000 x 10,000 / 1,000,000 = 2,000 lamports, plus 5,000 base.
    expect(row(r, 'Network fee (max)')).toBe('0.000007 SOL');
    expect(r.level).toBe('none');
  });

  // Without a unit limit the network gives each built-in program's
  // instruction 3,000 units and any other 200,000 (the fees mainnet nodes
  // answer for these same messages).
  it('uses the default unit limit when only a price is set', () => {
    const r = review([
      ComputeBudgetProgram.setComputeUnitPrice({microLamports: 1000000}),
      transfer,
    ]);
    // Two built-in instructions: 6,000 units x 1 lamport.
    expect(row(r, 'Network fee (max)')).toBe('0.000011 SOL');
    const withProgram = review([
      ComputeBudgetProgram.setComputeUnitPrice({microLamports: 1000000}),
      new TransactionInstruction({
        programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
        keys: [],
        data: Buffer.from('x'),
      }),
    ]);
    // 3,000 for the price instruction + 200,000 for the program.
    expect(row(withProgram, 'Network fee (max)')).toBe('0.000208 SOL');
  });

  it('warns about a high fee and needs an acknowledgement for a very high one', () => {
    const high = review([
      ComputeBudgetProgram.setComputeUnitLimit({units: 1400000}),
      ComputeBudgetProgram.setComputeUnitPrice({microLamports: 20000000}),
      transfer,
    ]);
    expect(row(high, 'Network fee (max)')).toBe('0.028005 SOL');
    expect(high.level).toBe('warn');

    const drain = review([
      ComputeBudgetProgram.setComputeUnitLimit({units: 1400000}),
      ComputeBudgetProgram.setComputeUnitPrice({
        microLamports: 3571428571428n,
      }),
      transfer,
    ]);
    expect(row(drain, 'Network fee (max)')).toBe('5000.000005 SOL');
    expect(drain.level).toBe('danger');
    expect(drain.blocked).toBe(false);
    expect(drain.reasons.join(' ')).toMatch(/network fee of up to 5000/);
  });

  // Each signature a precompile instruction checks costs 5,000 lamports, as
  // mainnet nodes charge; its first data byte is the count.
  it('adds 5,000 lamports for each signature a precompile checks', () => {
    const precompile = (programId, data) =>
      new TransactionInstruction({
        programId: new PublicKey(programId),
        keys: [],
        data: Buffer.from(data),
      });
    const fee = data => row(review([data, transfer]), 'Network fee (max)');
    expect(
      fee(precompile('Ed25519SigVerify111111111111111111111111111', [3, 0])),
    ).toBe('0.00002 SOL');
    expect(
      fee(precompile('KeccakSecp256k11111111111111111111111111111', [1])),
    ).toBe('0.00001 SOL');
    expect(
      fee(precompile('Secp256r1SigVerify1111111111111111111111111', [2])),
    ).toBe('0.000015 SOL');
    // Too short to read: counted as one, so the fee is never too low.
    expect(
      fee(precompile('Ed25519SigVerify111111111111111111111111111', [])),
    ).toBe('0.00001 SOL');
  });

  it('caps the unit limit at what the network allows', () => {
    const r = review([
      ComputeBudgetProgram.setComputeUnitLimit({units: 4000000000}),
      ComputeBudgetProgram.setComputeUnitPrice({microLamports: 1000000}),
      transfer,
    ]);
    // 1,400,000 units x 1 lamport, not 4,000,000,000 units.
    expect(row(r, 'Network fee (max)')).toBe('0.001405 SOL');
  });

  it('shows no fee row when another account pays', () => {
    const r = reviewSolanaRequest(
      {
        transaction: txBase64(
          [
            ComputeBudgetProgram.setComputeUnitPrice({
              microLamports: 3571428571428n,
            }),
            transfer,
          ],
          other,
        ),
      },
      WALLET,
    );
    expect(row(r, 'Network fee (max)')).toBeUndefined();
    expect(r.level).toBe('none');
  });
});

describe('reviewSolanaRequest token instructions', () => {
  const mint = Keypair.fromSeed(
    Uint8Array.from({length: 32}, () => 12),
  ).publicKey;
  const destination = Keypair.fromSeed(
    Uint8Array.from({length: 32}, () => 13),
  ).publicKey;

  it('shows a Token-2022 transfer with fee: amount, destination and fee', () => {
    const r = review([
      createTransferCheckedWithFeeInstruction(
        tokenAccount,
        mint,
        destination,
        wallet.publicKey,
        1500000n,
        6,
        15000n,
        [],
        TOKEN_2022_PROGRAM_ID,
      ),
    ]);
    expect(row(r, 'Sends tokens')).toBe(
      `1.5 of ${mint.toBase58()} to token account ${destination.toBase58()}`,
    );
    expect(row(r, 'Token transfer fee')).toBe(`0.015 of ${mint.toBase58()}`);
    expect(r.level).toBe('none');
  });

  it('marks a token instruction for the wallet it cannot read as danger', () => {
    const r = review([
      createWithdrawWithheldTokensFromAccountsInstruction(
        mint,
        destination,
        wallet.publicKey,
        [],
        [tokenAccount],
        TOKEN_2022_PROGRAM_ID,
      ),
    ]);
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(row(r, 'Token instruction')).toBe('#26 (3)');
  });

  it('leaves the same instruction for another account without a warning', () => {
    const r = review([
      createWithdrawWithheldTokensFromAccountsInstruction(
        mint,
        destination,
        other,
        [],
        [tokenAccount],
        TOKEN_2022_PROGRAM_ID,
      ),
    ]);
    expect(row(r, 'Token instruction')).toBeUndefined();
    expect(r.level).toBe('none');
  });

  it('shows minting and freezing by the wallet as warnings', () => {
    const minted = review([
      createMintToInstruction(mint, destination, wallet.publicKey, 500n),
    ]);
    expect(minted.level).toBe('warn');
    expect(row(minted, 'Mints tokens')).toMatch(/^500 \(smallest unit\)/);
    const frozen = review([
      createFreezeAccountInstruction(tokenAccount, mint, wallet.publicKey),
    ]);
    expect(frozen.level).toBe('warn');
    expect(row(frozen, 'Freezes token account')).toBe(tokenAccount.toBase58());
  });

  it('leaves a revoke without a warning', () => {
    const r = review([createRevokeInstruction(tokenAccount, wallet.publicKey)]);
    expect(r.level).toBe('none');
    expect(row(r, 'Token instruction')).toBeUndefined();
  });

  it('shows the rent the wallet pays for a new token account', () => {
    const own = review([
      createAssociatedTokenAccountInstruction(
        wallet.publicKey,
        tokenAccount,
        wallet.publicKey,
        mint,
      ),
    ]);
    expect(row(own, 'Creates token account')).toBe(
      'for this wallet; your wallet pays its rent, about 0.00203928 SOL',
    );
    expect(own.level).toBe('none');
    const forOther = review([
      createAssociatedTokenAccountIdempotentInstruction(
        wallet.publicKey,
        tokenAccount,
        other,
        mint,
      ),
    ]);
    expect(row(forOther, 'Creates token account')).toMatch(
      new RegExp(`^for ${other.toBase58()};`),
    );
    // Paid by someone else: nothing to show.
    const notPaying = review([
      createAssociatedTokenAccountInstruction(
        other,
        tokenAccount,
        wallet.publicKey,
        mint,
      ),
    ]);
    expect(row(notPaying, 'Creates token account')).toBeUndefined();
  });
});

describe('getSolanaFeeFacts', () => {
  const ONE_SOL = 1000000000;

  it('gives the fee payer, the fee and the SOL the wallet sends', () => {
    const facts = getSolanaFeeFacts(
      txBase64([
        ComputeBudgetProgram.setComputeUnitLimit({units: 200000}),
        ComputeBudgetProgram.setComputeUnitPrice({microLamports: 1000}),
        SystemProgram.transfer({
          fromPubkey: wallet.publicKey,
          toPubkey: other,
          lamports: ONE_SOL,
        }),
      ]),
      WALLET,
    );
    // 5,000 per signature + 200,000 units x 1,000 micro-lamports.
    expect(facts).toEqual({
      feePayer: WALLET,
      feeLamports: '5200',
      sendsLamports: String(ONE_SOL),
    });
  });

  it('counts a new account the wallet funds', () => {
    const facts = getSolanaFeeFacts(
      txBase64([
        SystemProgram.createAccount({
          fromPubkey: wallet.publicKey,
          newAccountPubkey: tokenAccount,
          lamports: 2039280,
          space: 165,
          programId: TOKEN_2022_PROGRAM_ID,
        }),
      ]),
      WALLET,
    );
    expect(facts.sendsLamports).toBe('2039280');
  });

  it('does not count SOL another account sends, and names the other fee payer', () => {
    const facts = getSolanaFeeFacts(
      txBase64(
        [
          SystemProgram.transfer({
            fromPubkey: other,
            toPubkey: wallet.publicKey,
            lamports: ONE_SOL,
          }),
        ],
        other,
      ),
      WALLET,
    );
    expect(facts.feePayer).toBe(other.toBase58());
    expect(facts.sendsLamports).toBe('0');
  });

  it('returns null for a transaction it cannot read', () => {
    expect(getSolanaFeeFacts('not a transaction', WALLET)).toBeNull();
  });
});
