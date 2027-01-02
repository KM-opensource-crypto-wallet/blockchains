/*
 * Review of Solana WalletConnect transactions (pure, never throws). The bytes
 * are decoded exactly as SolanaChain signs them (base64 VersionedTransaction).
 * Refused: assigning the wallet account to another program (also by creating
 * an account on its address), making it an account for data, handing the owner
 * or close authority of a token account the wallet controls (alone or as one of
 * its signers) to someone else, and giving someone else the right to withdraw from one of its
 * stake accounts. SOL leaving the wallet (transfers, new accounts it funds, closed token
 * accounts) is shown; System instructions for the wallet that it cannot read
 * are danger. Token delegations are graded like EVM approvals, and a plain
 * Approve (it names neither the token nor its decimals) is danger for any
 * amount; instructions for programs the wallet cannot read are danger. The fee payer always comes
 * from the transaction itself, and when the wallet pays, the most the network
 * fee can be (base fee plus the priority fee the transaction sets) is shown.
 * Token instructions for the wallet that the review cannot read are danger, as
 * are those it signs for an account it shares with others (an SPL multisig)
 * and a change of who holds a right on a mint; a
 * transaction on a durable nonce is flagged because it never expires.
 */
import {PublicKey, VersionedTransaction} from '@solana/web3.js';
import {Buffer} from 'buffer';
import {describeTime} from 'dok-wallet-blockchain-networks/helper/describeTime';
import {memoRow} from 'dok-wallet-blockchain-networks/helper/memoRow';

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const TOKEN_PROGRAMS = [
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
];
const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
const ASSOCIATED_TOKEN_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const MEMO_PROGRAMS = [
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo',
];
const STAKE_PROGRAM = 'Stake11111111111111111111111111111111111111';
const STAKE_INITIALIZE = 0;
const STAKE_SET_LOCKUP = 6;
const STAKE_INITIALIZE_CHECKED = 9;
const STAKE_SET_LOCKUP_CHECKED = 12;
// Other stake instructions in plain words, by their number.
const STAKE_INSTRUCTIONS = {
  2: 'Stakes with a validator',
  5: 'Stops staking',
  7: 'Joins two stake accounts',
};
// Those that move an amount from the first account to the second.
const STAKE_MOVES = {
  3: 'Splits a stake account',
  4: 'Withdraws stake',
  16: 'Moves stake',
  17: 'Moves SOL of a stake account',
};
// Instructions that give a right on a stake account to someone else: where
// the right stands (0: to stake, 1: to withdraw), and the new holder: in the
// data, or as an account.
const STAKE_AUTHORIZE = {
  1: {holderAt: 4, rightAt: 36},
  8: {holderAt: 4, rightAt: 36},
  10: {rightAt: 4},
  11: {rightAt: 4},
};
const CLOCK_ACCOUNT = 'SysvarC1ock11111111111111111111111111111111';
const RENT_ACCOUNT = 'SysvarRent111111111111111111111111111111111';
// A stake pool takes a stake account that the same transaction gives to it.
const STAKE_POOL_PROGRAM = 'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy';
const STAKE_POOL_DEPOSITS = [9, 23];
const STAKE_RIGHT_WITHDRAW = 1;
// ComputeBudget instructions (first data byte).
const BUDGET_REQUEST_UNITS_DEPRECATED = 0;
const BUDGET_SET_UNIT_LIMIT = 2;
const BUDGET_SET_UNIT_PRICE = 3;
// Network rules the fee follows: 5,000 lamports per signature; without a
// SetComputeUnitLimit an instruction of a built-in program may use up to
// 3,000 units and any other up to 200,000, and a transaction never more than
// 1,400,000. The built-in programs are those mainnet nodes price at 3,000
// (the Stake, Vote, Config and Address Lookup Table programs are not).
const LAMPORTS_PER_SIGNATURE = 5000n;
const DEFAULT_UNITS_PER_INSTRUCTION = 200000n;
const DEFAULT_UNITS_PER_BUILTIN_INSTRUCTION = 3000n;
const BUILTIN_PROGRAMS = new Set([
  '11111111111111111111111111111111',
  'ComputeBudget111111111111111111111111111111',
  'BPFLoaderUpgradeab1e11111111111111111111111',
  'BPFLoader2111111111111111111111111111111111',
  'BPFLoader1111111111111111111111111111111111',
  'LoaderV411111111111111111111111111111111111',
  'KeccakSecp256k11111111111111111111111111111',
  'Ed25519SigVerify111111111111111111111111111',
]);
const MAX_UNITS_PER_TRANSACTION = 1400000n;
// Precompiles charge 5,000 lamports for each signature they check; the first
// data byte is the count. One that is too short to read counts as one, so the
// fee is never too low.
const PRECOMPILE_PROGRAMS = new Set([
  'KeccakSecp256k11111111111111111111111111111',
  'Ed25519SigVerify111111111111111111111111111',
  'Secp256r1SigVerify1111111111111111111111111',
]);
const precompileSignatures = ix =>
  PRECOMPILE_PROGRAMS.has(ix.program) ? BigInt(ix.data[0] ?? 1) : 0n;
const MICRO_LAMPORTS = 1000000n;
// A fee the wallet's own sends never come near (0.01 SOL), and one that is
// only explained by a mistake or by a site spending the balance (0.1 SOL).
const HIGH_FEE_LAMPORTS = 10000000n;
const VERY_HIGH_FEE_LAMPORTS = 100000000n;
// Rent of a token account (165 bytes), paid by whoever creates it.
const TOKEN_ACCOUNT_RENT_LAMPORTS = 2039280n;
const ATA_CREATE = 0;
const ATA_CREATE_IDEMPOTENT = 1;
const SYSTEM_CREATE_ACCOUNT = 0;
const SYSTEM_ASSIGN = 1;
const SYSTEM_TRANSFER = 2;
const SYSTEM_CREATE_ACCOUNT_WITH_SEED = 3;
const SYSTEM_ADVANCE_NONCE = 4;
const SYSTEM_WITHDRAW_NONCE = 5;
const SYSTEM_AUTHORIZE_NONCE = 7;
const SYSTEM_ALLOCATE = 8;
const SYSTEM_ALLOCATE_WITH_SEED = 9;
const SYSTEM_TRANSFER_WITH_SEED = 11;
const SYSTEM_CREATE_ACCOUNT_ALLOW_PREFUND = 13;
// Instructions that make a program the owner of an account, with the index
// of that account. Creating an account on an address that holds no SOL (13:
// also one that does) sets its owner like Assign.
const SYSTEM_SETS_OWNER_OF = {
  [SYSTEM_ASSIGN]: 0,
  [SYSTEM_CREATE_ACCOUNT]: 1,
  [SYSTEM_CREATE_ACCOUNT_ALLOW_PREFUND]: 0,
};
// Instructions the review reads itself; any other System instruction that
// names the wallet is shown as one it cannot read.
const SYSTEM_READ = [
  SYSTEM_CREATE_ACCOUNT,
  SYSTEM_TRANSFER,
  SYSTEM_CREATE_ACCOUNT_WITH_SEED,
  SYSTEM_ADVANCE_NONCE,
];
const TOKEN_TRANSFER = 3;
const TOKEN_APPROVE = 4;
const TOKEN_SET_AUTHORITY = 6;
const TOKEN_MINT_TO = 7;
const TOKEN_BURN = 8;
const TOKEN_CLOSE_ACCOUNT = 9;
const TOKEN_FREEZE_ACCOUNT = 10;
const TOKEN_THAW_ACCOUNT = 11;
const TOKEN_TRANSFER_CHECKED = 12;
const TOKEN_APPROVE_CHECKED = 13;
const TOKEN_MINT_TO_CHECKED = 14;
const TOKEN_BURN_CHECKED = 15;
// Several token instructions in one.
const TOKEN_BATCH = 255;
// SOL out of a wrapped SOL account: source, destination, owner.
const TOKEN_UNWRAP_LAMPORTS = 45;
// Token-2022 TransferFeeExtension, sub-instruction TransferCheckedWithFee.
const TOKEN_TRANSFER_FEE_EXTENSION = 26;
const TRANSFER_CHECKED_WITH_FEE = 1;
// Instructions that cannot move or hand over what the wallet holds: account
// setup (InitializeAccount 1/16/18, InitializeImmutableOwner 22, Reallocate
// 29), Revoke 5, SyncNative 17, read-only helpers (21, 23, 24) and the
// owner's own switches for required memos (30) and the CPI guard (34).
const TOKEN_HARMLESS = [1, 5, 16, 17, 18, 21, 22, 23, 24, 29, 30, 34];
// Instructions the review reads itself (each only when the wallet is the
// owner or authority it needs); for any other party they change nothing the
// wallet holds.
const TOKEN_READ = [
  TOKEN_TRANSFER,
  TOKEN_APPROVE,
  TOKEN_SET_AUTHORITY,
  TOKEN_MINT_TO,
  TOKEN_BURN,
  TOKEN_CLOSE_ACCOUNT,
  TOKEN_FREEZE_ACCOUNT,
  TOKEN_THAW_ACCOUNT,
  TOKEN_TRANSFER_CHECKED,
  TOKEN_APPROVE_CHECKED,
  TOKEN_MINT_TO_CHECKED,
  TOKEN_BURN_CHECKED,
];
// Where each of them has its owner or authority. When that is an SPL multisig,
// the signers it needs follow it.
const TOKEN_AUTHORITY_INDEX = Object.freeze({
  [TOKEN_TRANSFER]: 2,
  [TOKEN_APPROVE]: 2,
  [TOKEN_SET_AUTHORITY]: 1,
  [TOKEN_MINT_TO]: 2,
  [TOKEN_BURN]: 2,
  [TOKEN_CLOSE_ACCOUNT]: 2,
  [TOKEN_FREEZE_ACCOUNT]: 2,
  [TOKEN_THAW_ACCOUNT]: 2,
  [TOKEN_TRANSFER_CHECKED]: 3,
  [TOKEN_APPROVE_CHECKED]: 3,
  [TOKEN_MINT_TO_CHECKED]: 2,
  [TOKEN_BURN_CHECKED]: 2,
  [TOKEN_TRANSFER_FEE_EXTENSION]: 3,
});
// spl-token AuthorityType: AccountOwner = 2, CloseAccount = 3.
const TOKEN_ACCOUNT_AUTHORITIES = [2, 3];
const CLOSE_ACCOUNT_AUTHORITY = 3;
const TOKEN_AUTHORITY_NAMES = Object.freeze({
  0: 'Creating new tokens',
  1: 'Freezing token accounts',
  2: 'Owner of the token account',
  3: 'Closing the token account',
  4: 'Changing the transfer fee',
  5: 'Withdrawing transfer fees',
  6: 'Closing the token',
  7: 'Changing the interest rate',
  8: 'Moving tokens out of any account',
  9: 'Confidential transfer settings',
  10: 'Changing the transfer hook',
  11: 'Confidential transfer fee settings',
  12: 'Changing the token information',
  13: 'Changing the token group',
  14: 'Changing the token group member',
  15: 'Changing the shown amounts',
  16: 'Pausing the token',
});
const U64_MAX = 2n ** 64n - 1n;
// A checked approval above either of these is far more than a site needs:
// half of what the field holds, or a trillion whole tokens.
const HUGE_APPROVAL_RAW = 2n ** 63n;
const HUGE_APPROVAL_TOKENS = 10n ** 12n;

// Accounts loaded from an address lookup table cannot be resolved offline.
const LOOKUP_TABLE_ADDRESS = 'an address from a lookup table (not shown)';
const LOOKUP_TABLE_REASON =
  'This transaction uses addresses from an address lookup table that the wallet cannot show. Only continue if you trust this site.';

const decode = base64Tx => {
  try {
    return VersionedTransaction.deserialize(Buffer.from(base64Tx, 'base64'));
  } catch (e) {
    return null;
  }
};

const readU64 = (data, offset) => {
  let value = 0n;
  for (let i = 7; i >= 0; i--) {
    value = (value << 8n) + BigInt(data[offset + i] ?? 0);
  }
  return value;
};

// System instructions start with a u32 (little-endian) index.
const readU32 = (data, offset) => Number(readU64(data, offset) % 0x100000000n);

// The lamports at `offset`, or null when the data is too short to hold them
// (readU64 alone would read the missing bytes as zero).
const readLamports = (data, offset) =>
  offset + 8 <= data.length ? readU64(data, offset) : null;

// CreateAccountWithSeed: index, base pubkey, seed (u64 length + bytes),
// lamports, space, owner.
const createWithSeedLamports = data => {
  const seedLength = readU64(data, 36);
  return seedLength > BigInt(data.length)
    ? null
    : readLamports(data, 44 + Number(seedLength));
};

const formatUnits = (amount, decimals) => {
  const base = 10n ** BigInt(decimals);
  const fraction = (amount % base)
    .toString()
    .padStart(decimals, '0')
    .replace(/0+$/, '');
  return `${amount / base}${fraction ? `.${fraction}` : ''}`;
};

const formatSol = lamports => {
  const fraction = (lamports % 1000000000n)
    .toString()
    .padStart(9, '0')
    .replace(/0+$/, '');
  return `${lamports / 1000000000n}${fraction ? `.${fraction}` : ''} SOL`;
};

// One instruction → {program, accounts, data}; accounts from address lookup
// tables cannot be resolved offline and come back as null, unless the caller
// read the tables and passes every account of the message (`accountKeys`).
const instructionsOf = (tx, accountKeys) => {
  const keys =
    accountKeys ?? tx.message.staticAccountKeys.map(key => key.toBase58());
  return tx.message.compiledInstructions.map(ix => ({
    program: keys[ix.programIdIndex] ?? null,
    accounts: ix.accountKeyIndexes.map(index => keys[index] ?? null),
    data: ix.data,
  }));
};

// The most this transaction can cost its fee payer: the base fee for every
// signature (its own and those its precompiles check) plus the priority fee
// its ComputeBudget instructions set (unit limit x unit price). Without a
// unit limit the network's default applies.
const maxNetworkFee = (tx, instructions = instructionsOf(tx)) => {
  let unitLimit = null;
  let unitPrice = 0n;
  let extra = 0n;
  let defaultUnits = 0n;
  let precompileSigs = 0n;
  instructions.forEach(ix => {
    precompileSigs += precompileSignatures(ix);
    defaultUnits += BUILTIN_PROGRAMS.has(ix.program)
      ? DEFAULT_UNITS_PER_BUILTIN_INSTRUCTION
      : DEFAULT_UNITS_PER_INSTRUCTION;
    if (ix.program !== COMPUTE_BUDGET_PROGRAM) {
      return;
    }
    const op = ix.data[0];
    if (op === BUDGET_SET_UNIT_LIMIT && ix.data.length >= 5) {
      const units = BigInt(readU32(ix.data, 1));
      unitLimit = unitLimit === null || units > unitLimit ? units : unitLimit;
    } else if (op === BUDGET_SET_UNIT_PRICE && ix.data.length >= 9) {
      const price = readU64(ix.data, 1);
      unitPrice = price > unitPrice ? price : unitPrice;
    } else if (op === BUDGET_REQUEST_UNITS_DEPRECATED && ix.data.length >= 9) {
      // Older form: units and a fixed additional fee in lamports.
      extra += BigInt(readU32(ix.data, 5));
    }
  });
  let units = unitLimit === null ? defaultUnits : unitLimit;
  if (units > MAX_UNITS_PER_TRANSACTION) {
    units = MAX_UNITS_PER_TRANSACTION;
  }
  const priority = (units * unitPrice + MICRO_LAMPORTS - 1n) / MICRO_LAMPORTS;
  const signatures =
    BigInt(tx.message.header?.numRequiredSignatures ?? 1) + precompileSigs;
  return signatures * LAMPORTS_PER_SIGNATURE + priority + extra;
};

// How the wallet signs a token instruction: 'own' when it is the owner or
// authority itself, 'shared' when that is another account (an SPL multisig)
// and the wallet is one of the signers listed behind it, null otherwise.
const tokenRoleOf = (ix, wallet) => {
  const at = TOKEN_AUTHORITY_INDEX[ix.data[0]];
  if (at === undefined) {
    return null;
  }
  if (ix.accounts[at] === wallet) {
    return 'own';
  }
  return ix.accounts.slice(at + 1).includes(wallet) ? 'shared' : null;
};

const isFeeTransfer = ix =>
  ix.data[0] === TOKEN_TRANSFER_FEE_EXTENSION &&
  ix.data[1] === TRANSFER_CHECKED_WITH_FEE;

const newAuthorityOf = data =>
  data[2] === 1 ? new PublicKey(data.slice(3, 35)).toBase58() : null;

// The instructions of a token batch: for each one the number of its accounts,
// the length of its data and the data; the accounts stand one after another.
// Any other instruction, or a batch that cannot be read, stays as it is.
const openTokenBatch = ix => {
  if (!TOKEN_PROGRAMS.includes(ix.program) || ix.data[0] !== TOKEN_BATCH) {
    return [ix];
  }
  const inside = [];
  let at = 1;
  let account = 0;
  while (at < ix.data.length) {
    const accountsEnd = account + ix.data[at];
    const dataEnd = at + 2 + ix.data[at + 1];
    if (
      !(dataEnd > at + 2 && dataEnd <= ix.data.length) ||
      accountsEnd > ix.accounts.length
    ) {
      return [ix];
    }
    inside.push({
      program: ix.program,
      accounts: ix.accounts.slice(account, accountsEnd),
      data: ix.data.slice(at + 2, dataEnd),
    });
    at = dataEnd;
    account = accountsEnd;
  }
  return inside.length ? inside : [ix];
};

// The new holder of a right that a stake instruction names as an account: the
// second one after the stake account. The Stake program takes these with and
// without the network's own `sysvar` account among them. Null when that place
// is not known (a lookup table).
const stakeHolderOf = (ix, sysvar) => {
  const others = ix.accounts.slice(1).filter(address => address !== sysvar);
  return others[0] == null ? null : others[1] ?? null;
};

const readAddress = (data, offset) =>
  data.length >= offset + 32
    ? new PublicKey(data.slice(offset, offset + 32)).toBase58()
    : null;

const associatedAccountOf = (owner, mint, tokenProgram) => {
  try {
    return PublicKey.findProgramAddressSync(
      [
        new PublicKey(owner).toBuffer(),
        new PublicKey(tokenProgram).toBuffer(),
        new PublicKey(mint).toBuffer(),
      ],
      new PublicKey(ASSOCIATED_TOKEN_PROGRAM),
    )[0].toBase58();
  } catch (e) {
    return null;
  }
};

// The deposit into a stake pool that takes the stake account `ix` gives to
// `holder`, if any: the pool must be the new holder, and its tokens must go to
// the wallet's own account for them. Places as in the official client; what
// comes from a lookup table is null and never fits.
const stakePoolDepositOf = (instructions, ix, holder, wallet) =>
  instructions.find(({program, data, accounts}) => {
    if (
      program !== STAKE_POOL_PROGRAM ||
      !STAKE_POOL_DEPOSITS.includes(data[0]) ||
      ix.accounts[0] == null ||
      accounts[4] !== ix.accounts[0] ||
      holder == null ||
      accounts[2] !== holder
    ) {
      return false;
    }
    const own = associatedAccountOf(wallet, accounts[10], accounts[13]);
    return own !== null && accounts[7] === own;
  });

// {holder, isWithdraw} of a stake instruction that gives a right away, or
// null for the others. A holder that cannot be read is null.
const stakeAuthorizeOf = ix => {
  const place =
    ix.program === STAKE_PROGRAM && ix.data.length >= 4
      ? STAKE_AUTHORIZE[readU32(ix.data, 0)]
      : null;
  if (!place) {
    return null;
  }
  const {holderAt, rightAt} = place;
  return {
    holder:
      holderAt === undefined
        ? stakeHolderOf(ix, CLOCK_ACCOUNT)
        : readAddress(ix.data, holderAt),
    // Anything but the right to stake alone.
    isWithdraw: ix.data.length < rightAt + 4 || readU32(ix.data, rightAt) !== 0,
  };
};

// `instructions`: those of the whole transaction, when a deposit into a stake
// pool is allowed.
const takeoverOf = (ix, wallet, instructions = []) => {
  const stakeRight = stakeAuthorizeOf(ix);
  if (
    stakeRight?.isWithdraw &&
    stakeRight.holder !== wallet &&
    ix.accounts.includes(wallet) &&
    !stakePoolDepositOf(instructions, ix, stakeRight.holder, wallet)
  ) {
    return 'This request lets another address withdraw the SOL of one of your stake accounts.';
  }
  if (
    ix.program === SYSTEM_PROGRAM &&
    ix.data.length >= 4 &&
    readU32(ix.data, 0) in SYSTEM_SETS_OWNER_OF &&
    ix.accounts[SYSTEM_SETS_OWNER_OF[readU32(ix.data, 0)]] === wallet
  ) {
    return 'This request assigns your wallet account to another program, which would take control of it.';
  }
  // The network takes no payment and no fee from an account that holds data.
  if (
    ix.program === SYSTEM_PROGRAM &&
    ix.data.length >= 4 &&
    [SYSTEM_ALLOCATE, SYSTEM_ALLOCATE_WITH_SEED].includes(
      readU32(ix.data, 0),
    ) &&
    ix.accounts[0] === wallet
  ) {
    return 'This request turns your wallet account into one for data, which can no longer send SOL or pay fees.';
  }
  if (
    TOKEN_PROGRAMS.includes(ix.program) &&
    ix.data[0] === TOKEN_SET_AUTHORITY &&
    tokenRoleOf(ix, wallet) !== null &&
    TOKEN_ACCOUNT_AUTHORITIES.includes(ix.data[1])
  ) {
    const newAuthority = newAuthorityOf(ix.data);
    // Clearing the close authority hands it back to the account owner.
    const clearsCloseAuthority =
      ix.data[1] === CLOSE_ACCOUNT_AUTHORITY && newAuthority === null;
    if (newAuthority !== wallet && !clearsCloseAuthority) {
      return 'This request hands control of one of your token accounts to another address.';
    }
  }
  return null;
};

// SOL that the System instructions send or fund from `wallet` (transfers and
// new accounts). Other ways SOL leaves (a program creating a token account
// the wallet pays for) are not counted, so this is the least the transaction
// takes from the wallet besides the fee.
// SOL one System instruction sends from the wallet (to accounts[1]), or
// null when it sends none.
const systemLamportsOf = (ix, wallet) => {
  if (ix.program !== SYSTEM_PROGRAM || ix.accounts[0] !== wallet) {
    return null;
  }
  const index = readU32(ix.data, 0);
  if (index === SYSTEM_TRANSFER || index === SYSTEM_CREATE_ACCOUNT) {
    return readLamports(ix.data, 4);
  }
  if (index === SYSTEM_CREATE_ACCOUNT_WITH_SEED) {
    return createWithSeedLamports(ix.data);
  }
  return null;
};

const lamportsSentBy = (instructions, wallet) =>
  instructions.reduce(
    (sum, ix) => sum + (systemLamportsOf(ix, wallet) ?? 0n),
    0n,
  );

/**
 * What the network fee check needs from one base64 transaction:
 * {feePayer, feeLamports, sendsLamports} (decimal strings), or null when it
 * cannot be read. feeLamports is worked out from the transaction itself (base
 * fee per signature + priority fee); the node's getFeeForMessage is preferred
 * when it answers.
 */
export const getSolanaFeeFacts = (base64Tx, walletAddress) => {
  const tx = decode(base64Tx);
  if (!tx) {
    return null;
  }
  try {
    const instructions = instructionsOf(tx);
    return {
      feePayer: tx.message.staticAccountKeys[0]?.toBase58() ?? null,
      feeLamports: String(maxNetworkFee(tx, instructions)),
      sendsLamports: String(lamportsSentBy(instructions, walletAddress)),
    };
  } catch (e) {
    return null;
  }
};

export const getSolanaTakeoverReason = (base64Tx, walletAddress) => {
  const tx = decode(base64Tx);
  if (!tx) {
    return null;
  }
  const instructions = instructionsOf(tx).flatMap(openTokenBatch);
  for (const ix of instructions) {
    const reason = takeoverOf(ix, walletAddress, instructions);
    if (reason) {
      return reason;
    }
  }
  return null;
};

export const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112';
// SOL a swap may send besides the amount shown: rent for the accounts it
// opens (about 0.002 SOL each) and a small tip.
export const SWAP_SOL_ALLOWANCE_LAMPORTS = 10000000n;
// The most the network fees of one swap may add up to, for the transactions
// the wallet pays: 0.05 SOL.
export const SWAP_MAX_FEE_LAMPORTS = 50000000n;
// Programs that hold what the wallet stakes or lends (stake and vote
// accounts, Kamino and marginfi lending positions) and can move it or hand
// it over inside their own instruction, where the checks below cannot see
// it. A swap never needs one.
const SWAP_REFUSED_PROGRAMS = {
  Stake11111111111111111111111111111111111111: 'the Stake program',
  Vote111111111111111111111111111111111111111: 'the Vote program',
  KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD: 'Kamino Lend',
  MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA: 'marginfi',
};
const TOKEN_INITIALIZE_ACCOUNT = [1, 16, 18];

// The owner a token InitializeAccount gives the account: an account of
// InitializeAccount, in the data of InitializeAccount2 and 3.
const initializedOwnerOf = ix => {
  if (ix.data[0] === TOKEN_INITIALIZE_ACCOUNT[0]) {
    return ix.accounts[2];
  }
  try {
    return new PublicKey(ix.data.subarray(1, 33)).toBase58();
  } catch (e) {
    return null;
  }
};

// The token and owner ({mint, owner}) of each account the swap can tell: the
// wallet's associated accounts of the token being swapped, and the accounts
// the swap itself opens (the programs check the token they are opened for).
const knownTokenAccounts = (instructions, wallet, mint) => {
  const accounts = new Map();
  const remember = (account, tokenMint, owner) => {
    if (account && tokenMint) {
      accounts.set(account, {mint: tokenMint, owner});
    }
  };
  TOKEN_PROGRAMS.forEach(program => {
    remember(associatedAccountOf(wallet, mint, program), mint, wallet);
  });
  instructions.forEach(ix => {
    if (
      ix.program === ASSOCIATED_TOKEN_PROGRAM &&
      [undefined, ATA_CREATE, ATA_CREATE_IDEMPOTENT].includes(ix.data[0])
    ) {
      remember(ix.accounts[1], ix.accounts[3], ix.accounts[2]);
    } else if (
      TOKEN_PROGRAMS.includes(ix.program) &&
      TOKEN_INITIALIZE_ACCOUNT.includes(ix.data[0])
    ) {
      remember(ix.accounts[0], ix.accounts[1], initializedOwnerOf(ix));
    }
  });
  return accounts;
};

// A token transfer: {source, mint, amount}. Plain Transfer does not name its
// token (mint null); amount is null when the data is too short.
const tokenTransferOf = ix => {
  const op = ix.data[0];
  if (op === TOKEN_TRANSFER) {
    return {
      source: ix.accounts[0],
      mint: null,
      amount: readLamports(ix.data, 1),
    };
  }
  if (op === TOKEN_TRANSFER_CHECKED) {
    return {
      source: ix.accounts[0],
      mint: ix.accounts[1],
      amount: readLamports(ix.data, 1),
    };
  }
  if (isFeeTransfer(ix)) {
    return {
      source: ix.accounts[0],
      mint: ix.accounts[1],
      amount: readLamports(ix.data, 2),
    };
  }
  return null;
};

// What a swap may never do with what the wallet holds, one instruction at a
// time; null when the instruction is none of it.
const swapInstructionRefusal = (ix, wallet) => {
  const takeover = takeoverOf(ix, wallet);
  if (takeover) {
    return takeover;
  }
  if (SWAP_REFUSED_PROGRAMS[ix.program]) {
    return `It has an instruction for ${
      SWAP_REFUSED_PROGRAMS[ix.program]
    }, which can move or hand over what you stake or lend.`;
  }
  if (
    ix.program === SYSTEM_PROGRAM &&
    !SYSTEM_READ.includes(readU32(ix.data, 0)) &&
    ix.accounts.includes(wallet)
  ) {
    return 'It has a System instruction for your wallet that the wallet cannot read.';
  }
  if (!TOKEN_PROGRAMS.includes(ix.program)) {
    return null;
  }
  const op = ix.data[0];
  // A batch of token instructions, SOL taken out of a token account to another
  // address, or a newer one.
  if (
    !(op === TOKEN_UNWRAP_LAMPORTS && ix.accounts[1] === wallet) &&
    !TOKEN_READ.includes(op) &&
    !TOKEN_HARMLESS.includes(op) &&
    !isFeeTransfer(ix) &&
    ix.accounts.includes(wallet)
  ) {
    return 'It has a token instruction for your wallet that the wallet cannot read. Choose another provider.';
  }
  if (tokenRoleOf(ix, wallet) === null) {
    return null;
  }
  if (op === TOKEN_APPROVE || op === TOKEN_APPROVE_CHECKED) {
    return 'This request lets another address spend tokens from one of your token accounts.';
  }
  if (op === TOKEN_CLOSE_ACCOUNT && ix.accounts[1] !== wallet) {
    return 'It closes one of your token accounts and sends what is in it to another address.';
  }
  if (op === TOKEN_BURN || op === TOKEN_BURN_CHECKED) {
    return 'It burns tokens from one of your token accounts.';
  }
  return null;
};

/**
 * In-app swaps: every transaction of one swap ([{transaction (base64),
 * accountKeys}], accountKeys = every account of the message, lookup tables
 * read) is checked together against what the swap screen shows: `mint` (null
 * for SOL) and `units` (the amount in its smallest unit, a BigInt). Refused:
 * a takeover; letting another address spend, closing a token account to
 * another address, or burning from the wallet's token accounts; a System
 * instruction for the wallet that cannot be read; an instruction for a
 * program that holds what the wallet stakes or lends; network fees the wallet
 * pays above SWAP_MAX_FEE_LAMPORTS in all; sending more of the coin or token
 * than shown, any other token, or SOL on a token swap beyond
 * SWAP_SOL_ALLOWANCE_LAMPORTS. Returns the reason, or null.
 * Not seen here: what other programs move inside their own instruction.
 */
export const getSolanaSwapRefusal = (legs, walletAddress, {mint, units}) => {
  const decoded = legs.map(leg => decode(leg.transaction));
  if (decoded.includes(null)) {
    return 'This transaction could not be read.';
  }
  const fees = decoded
    .filter(tx => tx.message.staticAccountKeys[0]?.toBase58() === walletAddress)
    .reduce((sum, tx) => sum + maxNetworkFee(tx), 0n);
  if (fees > SWAP_MAX_FEE_LAMPORTS) {
    return `Its network fees can add up to ${formatSol(
      fees,
    )}, more than the ${formatSol(
      SWAP_MAX_FEE_LAMPORTS,
    )} a swap may cost. Choose another provider.`;
  }
  const instructions = decoded.flatMap((tx, i) =>
    instructionsOf(tx, legs[i].accountKeys),
  );
  const swapMint = mint || WRAPPED_SOL_MINT;
  const tokenAccounts = knownTokenAccounts(
    instructions,
    walletAddress,
    swapMint,
  );
  let tokens = 0n;
  for (const ix of instructions) {
    const refusal = swapInstructionRefusal(ix, walletAddress);
    if (refusal) {
      return refusal;
    }
    const transfer =
      TOKEN_PROGRAMS.includes(ix.program) &&
      tokenRoleOf(ix, walletAddress) !== null
        ? tokenTransferOf(ix)
        : null;
    if (transfer) {
      const transferMint =
        transfer.mint ?? tokenAccounts.get(transfer.source)?.mint;
      if (transfer.amount === null || transferMint !== swapMint) {
        return 'It sends a token other than the one shown.';
      }
      tokens += transfer.amount;
    }
  }
  if (typeof units !== 'bigint') {
    return 'The swap amount cannot be read.';
  }
  // SOL put into the wallet's own wrapped-SOL accounts can leave from there,
  // as can wrapped SOL it already held; neither is counted twice.
  let sent = 0n;
  let wrapped = 0n;
  for (const ix of instructions) {
    const lamports = systemLamportsOf(ix, walletAddress);
    const to = lamports === null ? null : tokenAccounts.get(ix.accounts[1]);
    if (to?.mint === WRAPPED_SOL_MINT && to.owner === walletAddress) {
      wrapped += lamports;
    } else if (lamports !== null) {
      sent += lamports;
    }
  }
  const lamports = mint
    ? sent + wrapped
    : sent + (wrapped > tokens ? wrapped : tokens);
  if (lamports > (mint ? 0n : units) + SWAP_SOL_ALLOWANCE_LAMPORTS) {
    return mint
      ? 'It also sends SOL that the swap screen does not show. Choose another provider.'
      : 'It sends more SOL than the amount shown. Choose another provider.';
  }
  if (tokens > units) {
    return 'It sends more of the token than the amount shown. Choose another provider.';
  }
  return null;
};

// The lock of a stake account: until when, and who can lift it before.
const stakeLockRows = ({time, epoch, custodian}) => [
  ...(time ? [{label: 'Locked until', value: describeTime(time)}] : []),
  ...(epoch ? [{label: 'Locked until', value: `epoch ${epoch}`}] : []),
  ...(custodian ? [{label: 'Can lift the lock', value: custodian}] : []),
];
// SetLockup: a mark and a value for the time, the epoch and the custodian,
// each only when it changes. The checked form names the custodian as account.
const readNewLock = (ix, isChecked) => {
  let at = 4;
  const next = (size, read) => {
    const isSet = ix.data[at] === 1;
    at += 1;
    const value = isSet ? read(ix.data, at) : null;
    at += isSet ? size : 0;
    return value;
  };
  const time = next(8, readLamports);
  const epoch = next(8, readLamports);
  return {
    time,
    epoch,
    custodian: isChecked ? ix.accounts[2] : next(32, readAddress),
  };
};

// What a Stake instruction for the wallet does.
const stakeRows = (ix, wallet) => {
  if (ix.data.length < 4) {
    return [];
  }
  const index = readU32(ix.data, 0);
  const account = ix.accounts[0] ?? LOOKUP_TABLE_ADDRESS;
  if (index === STAKE_INITIALIZE || index === STAKE_INITIALIZE_CHECKED) {
    // The wallet is not among the accounts here, also when it pays for it.
    const holder =
      index === STAKE_INITIALIZE
        ? readAddress(ix.data, 36)
        : stakeHolderOf(ix, RENT_ACCOUNT);
    const time = index === STAKE_INITIALIZE ? readLamports(ix.data, 68) : null;
    const epoch = index === STAKE_INITIALIZE ? readLamports(ix.data, 76) : null;
    return [
      {label: 'New stake account', value: account},
      {label: 'May withdraw', value: holder ?? LOOKUP_TABLE_ADDRESS},
      ...(time || epoch
        ? stakeLockRows({time, epoch, custodian: readAddress(ix.data, 84)})
        : []),
    ];
  }
  if (!ix.accounts.includes(wallet)) {
    return [];
  }
  const right = stakeAuthorizeOf(ix);
  if (right) {
    return [
      {label: 'Stake account', value: account},
      {
        label: right.isWithdraw ? 'May withdraw now' : 'May stake now',
        value: right.holder ?? LOOKUP_TABLE_ADDRESS,
      },
    ];
  }
  if (index === STAKE_SET_LOCKUP || index === STAKE_SET_LOCKUP_CHECKED) {
    return [
      {label: 'Changes the lock of', value: account},
      ...stakeLockRows(readNewLock(ix, index === STAKE_SET_LOCKUP_CHECKED)),
    ];
  }
  if (STAKE_MOVES[index]) {
    const lamports = readLamports(ix.data, 4);
    return [
      {
        label: STAKE_MOVES[index],
        value: `${
          lamports === null
            ? 'an amount the wallet cannot read'
            : formatSol(lamports)
        } of ${account} to ${ix.accounts[1] ?? LOOKUP_TABLE_ADDRESS}`,
      },
    ];
  }
  return [
    {
      label: STAKE_INSTRUCTIONS[index] ?? `Stake instruction #${index}`,
      value: ix.accounts
        .filter(address => address !== wallet && !/^Sysvar/.test(address ?? ''))
        .map(address => address ?? LOOKUP_TABLE_ADDRESS)
        .join(', '),
    },
  ];
};

const reviewOne = (base64Tx, wallet, result, raise, prefix, signOnly) => {
  const tx = decode(base64Tx);
  if (!tx) {
    raise('danger', 'This Solana transaction could not be read.');
    return;
  }
  const label = name => `${prefix}${name}`;
  const feePayer = tx.message.staticAccountKeys[0]?.toBase58() ?? '—';
  result.rows.push({label: label('Fee payer'), value: feePayer});
  const instructions = instructionsOf(tx);
  if (feePayer === wallet) {
    const fee = maxNetworkFee(tx, instructions);
    result.rows.push({
      label: label('Network fee (max)'),
      value: formatSol(fee),
    });
    if (fee > VERY_HIGH_FEE_LAMPORTS) {
      raise(
        'danger',
        `This transaction sets a network fee of up to ${formatSol(
          fee,
        )}, paid from your wallet. That is far more than a normal fee.`,
      );
    } else if (fee > HIGH_FEE_LAMPORTS) {
      raise(
        'warn',
        `This transaction sets a network fee of up to ${formatSol(
          fee,
        )}, paid from your wallet. That is higher than usual.`,
      );
    }
  }
  // A transaction that starts by advancing a nonce account uses that nonce
  // instead of a recent blockhash, so it stays valid until it is sent.
  const first = instructions[0];
  if (
    first?.program === SYSTEM_PROGRAM &&
    first.data.length >= 4 &&
    readU32(first.data, 0) === SYSTEM_ADVANCE_NONCE
  ) {
    result.rows.push({
      label: label('Expires'),
      value: 'Never (durable nonce)',
    });
    raise(
      signOnly ? 'danger' : 'warn',
      signOnly
        ? 'This transaction never expires, and the site keeps your signature: it can send the transaction at any later time.'
        : 'This transaction uses a durable nonce, so it does not expire if it is not sent now.',
    );
  }
  const unknownPrograms = [];
  const shown = (...addresses) => {
    if (addresses.some(address => address == null)) {
      raise('danger', LOOKUP_TABLE_REASON);
    }
    return addresses.map(address => address ?? LOOKUP_TABLE_ADDRESS);
  };
  const steps = instructions.flatMap(openTokenBatch);
  steps.forEach(ix => {
    const takeover = takeoverOf(ix, wallet, steps);
    if (takeover) {
      result.blocked = true;
      raise('danger', `${takeover} It cannot be signed.`);
      return;
    }
    if (ix.program === SYSTEM_PROGRAM) {
      const index = readU32(ix.data, 0);
      const fromWallet = ix.accounts[0] === wallet;
      if (
        fromWallet &&
        [
          SYSTEM_TRANSFER,
          SYSTEM_CREATE_ACCOUNT,
          SYSTEM_CREATE_ACCOUNT_WITH_SEED,
        ].includes(index)
      ) {
        // A transfer, or a new account funded from the wallet.
        const lamports =
          index === SYSTEM_CREATE_ACCOUNT_WITH_SEED
            ? createWithSeedLamports(ix.data)
            : readLamports(ix.data, 4);
        const [address] = shown(ix.accounts[1]);
        const target =
          index === SYSTEM_TRANSFER ? address : `new account ${address}`;
        result.rows.push({
          label: label('Sends'),
          value:
            lamports === null
              ? `an amount the wallet cannot read to ${target}`
              : `${formatSol(lamports)} to ${target}`,
        });
        if (lamports === null) {
          raise('danger', 'This Solana transaction could not be read.');
        }
      } else if (
        [SYSTEM_WITHDRAW_NONCE, SYSTEM_TRANSFER_WITH_SEED].includes(index) &&
        ix.accounts.includes(wallet)
      ) {
        // WithdrawNonceAccount: account, receiver. TransferWithSeed: account,
        // the address it is made from, receiver.
        const lamports = readLamports(ix.data, 4);
        const [account, receiver] = shown(
          ix.accounts[0],
          ix.accounts[index === SYSTEM_WITHDRAW_NONCE ? 1 : 2],
        );
        result.rows.push({
          label: label('Sends'),
          value: `${
            lamports === null
              ? 'an amount the wallet cannot read'
              : formatSol(lamports)
          } of ${account} to ${receiver}`,
        });
        raise(
          'danger',
          'This sends SOL out of another account. Only continue if you trust this site.',
        );
      } else if (
        index === SYSTEM_AUTHORIZE_NONCE &&
        ix.accounts.includes(wallet)
      ) {
        const [account] = shown(ix.accounts[0]);
        result.rows.push(
          {label: label('Nonce account'), value: account},
          {
            label: label('New holder'),
            value: readAddress(ix.data, 4) ?? 'could not be read',
          },
        );
        raise(
          'danger',
          'This changes who holds a nonce account and the SOL in it. Only continue if you trust this site.',
        );
      } else if (!SYSTEM_READ.includes(index) && ix.accounts.includes(wallet)) {
        result.rows.push({
          label: label('System instruction'),
          value: `#${index}`,
        });
        raise(
          'danger',
          'This transaction includes a System Program instruction for your wallet that the wallet cannot show. Only continue if you trust this site.',
        );
      }
      return;
    }
    if (TOKEN_PROGRAMS.includes(ix.program)) {
      const op = ix.data[0];
      const role = tokenRoleOf(ix, wallet);
      if (role === 'shared' && (TOKEN_READ.includes(op) || isFeeTransfer(ix))) {
        result.rows.push({
          label: label('Acts for'),
          value: shown(ix.accounts[TOKEN_AUTHORITY_INDEX[op]])[0],
        });
        raise(
          'danger',
          'You sign here for an account you share with others. Your signature helps to carry out what is shown.',
        );
      }
      if (op === TOKEN_TRANSFER || op === TOKEN_TRANSFER_CHECKED) {
        // Transfer: source, destination, owner. TransferChecked: source,
        // mint, destination, owner (+ decimals in the data).
        const checked = op === TOKEN_TRANSFER_CHECKED;
        if (role) {
          const amount = readU64(ix.data, 1);
          const [destination, mint] = shown(
            ix.accounts[checked ? 2 : 1],
            ...(checked ? [ix.accounts[1]] : []),
          );
          result.rows.push({
            label: label('Sends tokens'),
            value: checked
              ? `${formatUnits(
                  amount,
                  ix.data[9] ?? 0,
                )} of ${mint} to token account ${destination}`
              : `${amount} (smallest unit) to token account ${destination}`,
          });
          if (!checked) {
            raise(
              'warn',
              'A transfer in this request does not name its token, so the amount is shown in its smallest unit. Check that it is the token you want to send.',
            );
          }
        }
        return;
      }
      if (op === TOKEN_APPROVE || op === TOKEN_APPROVE_CHECKED) {
        // Approve: source, delegate, owner. ApproveChecked: source, mint,
        // delegate, owner (+ decimals in the data).
        const checked = op === TOKEN_APPROVE_CHECKED;
        const delegate = ix.accounts[checked ? 2 : 1];
        if (!role) {
          return;
        }
        const amount = readU64(ix.data, 1);
        const decimals = ix.data[9] ?? 0;
        const [source, shownDelegate, mint] = shown(
          ix.accounts[0],
          delegate,
          ...(checked ? [ix.accounts[1]] : []),
        );
        result.rows.push(
          {label: label('Token account'), value: source},
          ...(checked ? [{label: label('Token'), value: mint}] : []),
          {label: label('Delegate'), value: shownDelegate},
          {
            label: label('Amount'),
            value:
              amount === U64_MAX
                ? 'Unlimited'
                : checked
                ? formatUnits(amount, decimals)
                : `${amount} (smallest unit)`,
          },
        );
        if (amount === U64_MAX) {
          raise(
            'danger',
            `Gives ${delegate} unlimited access to one of your token accounts.`,
          );
        } else if (amount > 0n && !checked) {
          raise(
            'danger',
            `Lets ${delegate} spend from one of your token accounts. The wallet cannot tell which token or how much that is.`,
          );
        } else if (
          amount >= HUGE_APPROVAL_RAW ||
          amount >= HUGE_APPROVAL_TOKENS * 10n ** BigInt(decimals)
        ) {
          raise(
            'danger',
            `Lets ${delegate} spend a very large amount from one of your token accounts.`,
          );
        } else if (amount > 0n) {
          raise(
            'warn',
            `Lets ${delegate} spend this amount from one of your token accounts.`,
          );
        }
      } else if (op === TOKEN_SET_AUTHORITY && role) {
        // SetAuthority: mint or token account, current authority.
        const right = ix.data[1];
        const newAuthority = newAuthorityOf(ix.data);
        result.rows.push(
          {
            label: label('Changes who may'),
            value: TOKEN_AUTHORITY_NAMES[right] ?? `Right #${right}`,
          },
          {
            label: label(
              TOKEN_ACCOUNT_AUTHORITIES.includes(right)
                ? 'Token account'
                : 'Token',
            ),
            value: shown(ix.accounts[0])[0],
          },
          {
            label: label('New holder'),
            value:
              newAuthority ??
              (right === CLOSE_ACCOUNT_AUTHORITY
                ? 'The owner of the token account'
                : 'Nobody, for good'),
          },
        );
        if (TOKEN_ACCOUNT_AUTHORITIES.includes(right)) {
          // Handing it to someone else is refused above.
          raise('warn', 'Changes a right on one of your token accounts.');
        } else if (newAuthority === null) {
          // Usual when a token is launched: nobody else gets the right.
          raise(
            'warn',
            'Removes a right you hold on a token. It cannot be brought back.',
          );
        } else if (newAuthority !== wallet) {
          raise(
            'danger',
            `Gives a right you hold on a token to ${newAuthority}. You lose it.`,
          );
        } else {
          raise('warn', 'Changes a right you hold on a token.');
        }
      } else if (op === TOKEN_CLOSE_ACCOUNT && role) {
        // CloseAccount: account, destination, owner. The account's SOL (all
        // of it for wrapped SOL) goes to the destination.
        const [account, destination] = shown(ix.accounts[0], ix.accounts[1]);
        result.rows.push({
          label: label('Closes token account'),
          value: `${account}, its SOL goes to ${destination}`,
        });
        if (ix.accounts[1] !== wallet) {
          raise(
            'danger',
            'Closes one of your token accounts and sends the SOL it holds to another address.',
          );
        }
      } else if ((op === TOKEN_BURN || op === TOKEN_BURN_CHECKED) && role) {
        // Burn / BurnChecked: account, mint, owner (+ decimals in the data).
        const amount = readU64(ix.data, 1);
        const [account, mint] = shown(ix.accounts[0], ix.accounts[1]);
        result.rows.push({
          label: label('Burns tokens'),
          value:
            op === TOKEN_BURN_CHECKED
              ? `${formatUnits(
                  amount,
                  ix.data[9] ?? 0,
                )} of ${mint} from token account ${account}`
              : `${amount} (smallest unit) from token account ${account}`,
        });
        raise('warn', 'Destroys tokens from one of your token accounts.');
      } else if (isFeeTransfer(ix)) {
        // TransferCheckedWithFee: source, mint, destination, owner; data is
        // amount (u64), decimals (u8), fee (u64) after the two index bytes.
        if (role) {
          const complete = ix.data.length >= 19;
          const decimals = ix.data[10] ?? 0;
          const [destination, mint] = shown(ix.accounts[2], ix.accounts[1]);
          result.rows.push({
            label: label('Sends tokens'),
            value: complete
              ? `${formatUnits(
                  readU64(ix.data, 2),
                  decimals,
                )} of ${mint} to token account ${destination}`
              : `an amount the wallet cannot read of ${mint} to token account ${destination}`,
          });
          if (complete) {
            result.rows.push({
              label: label('Token transfer fee'),
              value: `${formatUnits(
                readU64(ix.data, 11),
                decimals,
              )} of ${mint}`,
            });
          } else {
            raise('danger', 'This Solana transaction could not be read.');
          }
        }
      } else if (
        (op === TOKEN_MINT_TO || op === TOKEN_MINT_TO_CHECKED) &&
        role
      ) {
        // MintTo / MintToChecked: mint, destination account, mint authority.
        const [mint, account] = shown(ix.accounts[0], ix.accounts[1]);
        result.rows.push({
          label: label('Mints tokens'),
          value: `${readU64(
            ix.data,
            1,
          )} (smallest unit) of ${mint} to token account ${account}`,
        });
        raise('warn', 'Creates new tokens of a mint you control.');
      } else if (
        (op === TOKEN_FREEZE_ACCOUNT || op === TOKEN_THAW_ACCOUNT) &&
        role
      ) {
        // FreezeAccount / ThawAccount: account, mint, freeze authority.
        const [account] = shown(ix.accounts[0]);
        result.rows.push({
          label: label(
            op === TOKEN_FREEZE_ACCOUNT
              ? 'Freezes token account'
              : 'Unfreezes token account',
          ),
          value: account,
        });
        raise('warn', 'Uses the freeze authority you hold on a token mint.');
      } else if (
        !TOKEN_HARMLESS.includes(op) &&
        !TOKEN_READ.includes(op) &&
        ix.accounts.includes(wallet)
      ) {
        // Any other token instruction that names the wallet (a confidential
        // transfer, a withdrawal of withheld fees, a newer extension).
        result.rows.push({
          label: label('Token instruction'),
          value: `#${op}${
            op === TOKEN_TRANSFER_FEE_EXTENSION || ix.data.length > 1
              ? ` (${ix.data[1] ?? 0})`
              : ''
          }`,
        });
        raise(
          'danger',
          'This transaction includes a token instruction for your wallet that the wallet cannot show. Only continue if you trust this site.',
        );
      }
      return;
    }
    if (ix.program === COMPUTE_BUDGET_PROGRAM) {
      // Read above for the network fee.
      return;
    }
    if (ix.program === ASSOCIATED_TOKEN_PROGRAM) {
      // Create / CreateIdempotent: payer, new token account, its owner, mint.
      const op = ix.data.length ? ix.data[0] : ATA_CREATE;
      if (
        ix.accounts[0] === wallet &&
        (op === ATA_CREATE || op === ATA_CREATE_IDEMPOTENT)
      ) {
        const [owner] = shown(ix.accounts[2]);
        result.rows.push({
          label: label('Creates token account'),
          value: `for ${
            owner === wallet ? 'this wallet' : owner
          }; your wallet pays its rent, about ${formatSol(
            TOKEN_ACCOUNT_RENT_LAMPORTS,
          )}`,
        });
      }
      return;
    }
    if (MEMO_PROGRAMS.includes(ix.program)) {
      const memo = memoRow(ix.data);
      result.rows.push({...memo, label: label(memo.label)});
      return;
    }
    if (ix.program === STAKE_PROGRAM) {
      stakeRows(ix, wallet).forEach(row =>
        result.rows.push({...row, label: label(row.label)}),
      );
      const right = stakeAuthorizeOf(ix);
      if (
        right?.isWithdraw &&
        ix.accounts.includes(wallet) &&
        stakePoolDepositOf(steps, ix, right.holder, wallet)
      ) {
        raise(
          'danger',
          'This gives one of your stake accounts to a stake pool. Anyone can make such a pool: only go on if you know this one.',
        );
      }
    }
    if (
      ix.program === STAKE_POOL_PROGRAM &&
      STAKE_POOL_DEPOSITS.includes(ix.data[0])
    ) {
      const [pool, account, receiver] = shown(
        ix.accounts[0],
        ix.accounts[4],
        ix.accounts[7],
      );
      result.rows.push(
        {label: label('Stake pool'), value: `${pool} takes ${account}`},
        {label: label('Pool tokens go to'), value: receiver},
      );
    }
    const program = ix.program ?? 'unknown';
    if (!unknownPrograms.includes(program)) {
      unknownPrograms.push(program);
    }
  });
  if (unknownPrograms.length) {
    result.rows.push({
      label: label('Other programs'),
      value: unknownPrograms.join(', '),
    });
    raise(
      'danger',
      'This transaction calls programs the wallet cannot check. Only continue if you trust this site.',
    );
  }
};

// `method` picks the field the signer uses: SolanaChain signs `transactions`
// for solana_signAllTransactions and `transaction` for the other methods.
export const reviewSolanaRequest = (signTypeData, walletAddress, method) => {
  const result = {level: 'none', reasons: [], rows: [], blocked: false};
  const raise = (level, reason) => {
    if (LEVEL_RANK[level] > LEVEL_RANK[result.level]) {
      result.level = level;
    }
    if (reason && !result.reasons.includes(reason)) {
      result.reasons.push(reason);
    }
  };
  try {
    const all =
      method === undefined
        ? Array.isArray(signTypeData?.transactions)
        : method === 'solana_signAllTransactions';
    let transactions = [signTypeData?.transaction];
    if (all) {
      transactions = Array.isArray(signTypeData?.transactions)
        ? signTypeData.transactions
        : [undefined];
    }
    if (transactions.length > 1) {
      result.rows.push({
        label: 'Transactions',
        value: `${transactions.length}`,
      });
    }
    // The sign-only methods hand the signed transaction back to the site.
    const signOnly = method !== 'solana_signAndSendTransaction';
    transactions.forEach((tx, i) =>
      reviewOne(
        tx,
        walletAddress,
        result,
        raise,
        transactions.length > 1 ? `#${i + 1} ` : '',
        signOnly,
      ),
    );
  } catch (e) {
    raise('danger', 'This Solana transaction could not be read.');
  }
  return result;
};
