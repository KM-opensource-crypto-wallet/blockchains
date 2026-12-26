import {config} from 'dok-wallet-blockchain-networks/config/config';
import BigNumber from 'bignumber.js';
import {
  AddressLookupTableAccount,
  Authorized,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  StakeProgram,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedWithTransferHookInstruction,
  createTransferInstruction,
  getAssociatedTokenAddress,
  getExtensionData,
  getExtensionTypes,
  getInterestBearingMintConfigState,
  getNonTransferable,
  getTransferFeeConfig,
  unpackMint,
  ACCOUNT_SIZE,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';

import {
  convertToSmallAmount,
  customFetchWithTimeout,
  differentInCurrentTime,
  getExplorerTxUrl,
  isSwapBlockingError,
  isValidStringWithValue,
  parseBalance,
  SOLANA_PREFLIGHT_REJECTED_PREFIX,
  SWAP_QUOTE_EXPIRED_ERROR,
} from 'dok-wallet-blockchain-networks/helper';
import bs58 from 'bs58';
import {Buffer} from 'buffer';
import nacl from 'tweetnacl';
import {getSolanaContract} from 'dok-wallet-blockchain-networks/service/solflare';
import {
  getSolanaFeeFacts,
  getSolanaSwapRefusal,
  getSolanaTakeoverReason,
  SWAP_SOL_ALLOWANCE_LAMPORTS,
} from 'dok-wallet-blockchain-networks/helper/solanaTxReview';
import {
  refuseMissingPayout,
  SWAP_REFUSED_PREFIX,
} from 'dok-wallet-blockchain-networks/helper/swapTxGuard';
import {
  isMaybeSent,
  markMaybeSent,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {computeSolanaNetworkFee} from 'dok-wallet-blockchain-networks/helper/solanaNetworkFee';
import {nanoid} from 'nanoid';
import {
  getFreeRPCUrl,
  getPremiumRPCUrl,
} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {withRpcSessionFetch} from 'dok-wallet-blockchain-networks/rpcUrls/rpcSession';
import {getStakingByChain} from 'dok-wallet-blockchain-networks/service/dokApi';
import {StakeWiz} from 'dok-wallet-blockchain-networks/service/stakeWiz';
import {getStakeActivation} from '@anza-xyz/solana-rpc-get-stake-activation';

const defaultDeductionAmount = 20000n;

// The 64-byte secret key, as text in base58. Android wrote the key of an
// address with an own path as the 32-byte seed in hex, and wallets saved like
// that keep it.
const HEX_SEED = /^[0-9a-f]{64}$/i;
const readSecretKey = privateKey =>
  HEX_SEED.test(privateKey)
    ? Keypair.fromSeed(Uint8Array.from(Buffer.from(privateKey, 'hex')))
        .secretKey
    : bs58.decode(privateKey);

// Headroom on the simulated compute units (Helius "Optimizing transactions":
// ceil(unitsConsumed * 1.1)); a transaction that exceeds its limit fails.
// Integer percent: 450 * 1.1 is 495.00000000000006 in floating point.
const COMPUTE_UNIT_MARGIN_PERCENT = 110;

async function getSimulationUnits(
  connection,
  instructions,
  payer,
  lookupTables,
) {
  const gasFee = await getPriorityFee();
  const testInstructions = [
    ComputeBudgetProgram.setComputeUnitPrice({microLamports: gasFee}),
    ComputeBudgetProgram.setComputeUnitLimit({units: 1_400_000}),
    ...instructions,
  ];
  const transactionMessage = new TransactionMessage({
    instructions: testInstructions,
    payerKey: payer,
    recentBlockhash: PublicKey.default.toString(),
  });

  const testVersionedTxn = new VersionedTransaction(
    transactionMessage.compileToV0Message(lookupTables),
  );

  const simulation = await connection.simulateTransaction(testVersionedTxn, {
    replaceRecentBlockhash: true,
    sigVerify: false,
  });
  const unitsConsumed = simulation?.value?.unitsConsumed || 0;
  if (!unitsConsumed) {
    // Without a compute limit the price would apply to the default limit
    // (200k CU per instruction), a fee the estimate below doesn't show.
    return {units: 0, gasFee: 0};
  }
  return {
    units: Math.ceil((unitsConsumed * COMPUTE_UNIT_MARGIN_PERCENT) / 100),
    gasFee,
  };
}

// Normalizes the backend's SVM swapData into an ordered list of executable
// payloads: LI.FI sends one base64-serialized VersionedTransaction under
// `data`; Relay sends an instruction bundle ({instructions,
// addressLookupTableAddresses}), or several of them under `svmTransactions`.
const getSvmExecutables = swapData => {
  if (Array.isArray(swapData?.svmTransactions)) {
    return swapData.svmTransactions;
  }
  return [swapData];
};

// One swap is sent as at most this many transactions; each is signed only
// after the one before it landed.
const MAX_SWAP_TRANSACTIONS = 4;

const getSwapExecutables = swapData => {
  const executables = getSvmExecutables(swapData);
  if (executables.length > MAX_SWAP_TRANSACTIONS) {
    throw new Error(
      `${SWAP_REFUSED_PREFIX} it needs ${executables.length} transactions; the wallet sends at most ${MAX_SWAP_TRANSACTIONS} for one swap.`,
    );
  }
  return executables;
};

// The amount the swap screen shows, in the smallest unit; rounded up so the
// limit is never below what the provider worked out from the same amount.
const toSwapUnits = (amount, decimals) => {
  const value = new BigNumber(amount);
  const places = Number(decimals);
  return value.isFinite() && !value.isNegative() && Number.isInteger(places)
    ? BigInt(
        value.shiftedBy(places).integerValue(BigNumber.ROUND_CEIL).toFixed(),
      )
    : null;
};

const accountKeysOf = (transaction, tables) => {
  const keys = transaction.message.getAccountKeys({
    addressLookupTableAccounts: tables,
  });
  return Array.from({length: keys.length}, (_, i) => keys.get(i).toBase58());
};

// How long the second node may take to read a swap's lookup tables.
const LOOKUP_TABLE_CHECK_TIMEOUT_MS = 8000;

// The lookup tables of a swap transaction as another configured node reads
// them (null for a table it does not have), or null when there is no other
// node or it gives no answer in time.
const readLookupTablesElsewhere = async (transaction, solanaProvider) => {
  const otherUrl = [getPremiumRPCUrl('solana'), ...getFreeRPCUrl('solana')]
    .filter(Boolean)
    .find(url => url !== solanaProvider.rpcEndpoint);
  if (!otherUrl) {
    return null;
  }
  const other = new Connection(otherUrl, {
    fetch: withRpcSessionFetch(customFetchWithTimeout),
  });
  let timer;
  try {
    const tables = await Promise.race([
      Promise.all(
        transaction.message.addressTableLookups.map(
          async lookup =>
            (await other.getAddressLookupTable(lookup.accountKey))?.value ??
            null,
        ),
      ),
      new Promise(resolve => {
        timer = setTimeout(() => resolve(null), LOOKUP_TABLE_CHECK_TIMEOUT_MS);
      }),
    ]);
    return tables;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

// Whether two readings of the same lookup tables disagree: an entry both
// have holds a different address. Tables only grow, so a node that is behind
// has fewer entries (or none) and is not counted as disagreeing.
const lookupTablesDisagree = (tables, otherTables) =>
  tables.some((table, i) => {
    const mine = table.state.addresses;
    const theirs = otherTables[i]?.state?.addresses || [];
    return theirs.some(
      (address, index) => index < mine.length && !address.equals(mine[index]),
    );
  });

// Every account of a swap transaction, its lookup tables read (the tables
// the wallet already loaded to build it are reused). A table that cannot be
// read throws, so the next RPC is tried. The swap is checked against these
// accounts, so with `crossCheck` a second node must read the tables the same
// way (lookupTablesDisagree); when none answers, the first node's reading is
// used.
const getSwapAccountKeys = async (
  transaction,
  solanaProvider,
  loadedTables = [],
  crossCheck = true,
) => {
  const lookups = transaction.message.addressTableLookups || [];
  const tables = await Promise.all(
    lookups.map(async lookup => {
      const loaded = loadedTables.find(table =>
        table.key.equals(lookup.accountKey),
      );
      if (loaded) {
        return loaded;
      }
      const table = await solanaProvider.getAddressLookupTable(
        lookup.accountKey,
      );
      if (!table?.value) {
        throw new Error('Address lookup table not found');
      }
      return table.value;
    }),
  );
  const accountKeys = accountKeysOf(transaction, tables);
  const otherTables =
    crossCheck && lookups.length
      ? await readLookupTablesElsewhere(transaction, solanaProvider)
      : null;
  if (otherTables && lookupTablesDisagree(tables, otherTables)) {
    throw new Error(
      `${SWAP_REFUSED_PREFIX} two nodes read the accounts it uses differently. Try again later.`,
    );
  }
  return accountKeys;
};

// The transactions of a provider's swap are checked together, each time one
// is built and before it is simulated, priced or signed, against the amount
// the swap screen shows (helper/solanaTxReview getSolanaSwapRefusal).
// `legs`: [{transaction, accountKeys}]; `shown`: {amount, contractAddress,
// decimal} (no contractAddress for SOL).
const refuseUnsafeSolanaSwapLegs = (legs, walletAddress, shown) => {
  const reason = getSolanaSwapRefusal(
    legs.map(leg => ({
      transaction: Buffer.from(leg.transaction.serialize()).toString('base64'),
      accountKeys: leg.accountKeys,
    })),
    walletAddress,
    {
      mint: shown.contractAddress || null,
      units: toSwapUnits(
        shown.amount,
        shown.contractAddress ? shown.decimal : 9,
      ),
    },
  );
  if (reason) {
    throw new Error(
      `${SWAP_REFUSED_PREFIX} ${reason[0].toLowerCase()}${reason.slice(1)}`,
    );
  }
};

const isHexString = value =>
  /^[0-9a-fA-F]+$/.test(value) && !(value.length % 2);

// Relay instruction data is plain hex (verified live); tolerate an 0x prefix
// and fall back to base64 for any future provider variant.
const decodeInstructionData = data => {
  const raw = String(data || '').replace(/^0x/, '');
  if (raw === '') {
    return Buffer.alloc(0);
  }
  if (isHexString(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return Buffer.from(raw, 'base64');
};

// Builds one leg of a swap and checks it, together with the legs built
// before it (`checked`, by leg index), before anything else is done with it.
// `crossCheck`: read its lookup tables on a second node too
// (getSwapAccountKeys).
const buildCheckedSwapLeg = async ({
  executables,
  legIndex,
  checked,
  fromAddress,
  solanaProvider,
  shown,
  crossCheck = true,
}) => {
  const built = await buildSwapVersionedTransaction(
    executables[legIndex],
    fromAddress,
    solanaProvider,
  );
  checked[legIndex] = {
    transaction: built.transaction,
    accountKeys: await getSwapAccountKeys(
      built.transaction,
      solanaProvider,
      built.lookupTables,
      crossCheck,
    ),
  };
  refuseUnsafeSolanaSwapLegs(
    checked.slice(0, legIndex + 1),
    fromAddress,
    shown,
  );
  return built;
};

// Builds and checks every leg of a swap, together (reads only).
const buildCheckedSwapLegs = async ({
  executables,
  fromAddress,
  solanaProvider,
  shown,
}) => {
  const checked = [];
  const legs = [];
  for (let legIndex = 0; legIndex < executables.length; legIndex++) {
    legs.push(
      await buildCheckedSwapLeg({
        executables,
        legIndex,
        checked,
        fromAddress,
        solanaProvider,
        shown,
      }),
    );
  }
  return legs;
};

// Builds a signable VersionedTransaction from one SVM executable.
// - base64 payloads already contain compute-budget instructions and a
//   blockhash from quote time; when no third-party signature is present the
//   blockhash is refreshed so the transaction can't expire in the sheet →
//   confirm → send window. A partially-signed transaction must be sent
//   byte-identical, so it is left untouched.
// - instruction bundles are compiled against the wallet as payer with a
//   fresh blockhash and the route's address-lookup tables.
// Returns {transaction, lastValidBlockHeight}. lastValidBlockHeight is the
// hard deadline after which the transaction can provably never land — the
// only condition under which a caller may safely rebuild after a broadcast
// attempt. It is null for co-signed payloads whose quote-time blockhash we
// cannot refresh (their deadline is unknown to us).
const buildSwapVersionedTransaction = async (
  executable,
  fromAddress,
  solanaProvider,
) => {
  if (executable?.data) {
    const transaction = VersionedTransaction.deserialize(
      Buffer.from(executable.data, 'base64'),
    );
    const hasForeignSignature = transaction.signatures?.some(signature =>
      signature?.some?.(byte => byte !== 0),
    );
    let lastValidBlockHeight = null;
    if (!hasForeignSignature) {
      const latest = await solanaProvider.getLatestBlockhash();
      transaction.message.recentBlockhash = latest.blockhash;
      lastValidBlockHeight = latest.lastValidBlockHeight;
    }
    return {transaction, lastValidBlockHeight};
  }
  if (Array.isArray(executable?.instructions)) {
    const instructions = executable.instructions.map(
      instruction =>
        new TransactionInstruction({
          programId: new PublicKey(instruction.programId),
          keys: (instruction.keys || []).map(key => ({
            pubkey: new PublicKey(key.pubkey),
            isSigner: !!key.isSigner,
            isWritable: !!key.isWritable,
          })),
          data: decodeInstructionData(instruction.data),
        }),
    );
    const lookupTables = [];
    for (const tableAddress of executable.addressLookupTableAddresses || []) {
      const table = await solanaProvider.getAddressLookupTable(
        new PublicKey(tableAddress),
      );
      if (table?.value) {
        lookupTables.push(table.value);
      }
    }
    const latest = await solanaProvider.getLatestBlockhash();
    const message = new TransactionMessage({
      payerKey: new PublicKey(fromAddress),
      recentBlockhash: latest.blockhash,
      instructions,
    }).compileToV0Message(lookupTables);
    return {
      transaction: new VersionedTransaction(message),
      lastValidBlockHeight: latest.lastValidBlockHeight,
      lookupTables,
    };
  }
  throw new Error('Unsupported Solana swap payload');
};

// Re-send cadence for a broadcast transaction until it lands or its
// blockhash expires (150 blocks, ~30 s since 200 ms slots went live on
// 9 Oct 2026). Solana has no mempool: a copy an RPC failed to forward is
// simply gone, so the wallet keeps offering the same bytes. The round cap
// only matters when the block height can't be read.
const REBROADCAST_INTERVAL_MS = 1000;
const REBROADCAST_MAX_ROUNDS = 40;

// lastValidBlockHeight of every wallet-built transaction we broadcast, keyed
// by signature, so waitForConfirmation can tell "still pending" from
// "provably dropped". Bounded: entries are removed once a verdict is read.
const MAX_TRACKED_BROADCASTS = 50;
const broadcastDeadlines = new Map();

const rememberBroadcastDeadline = (signature, lastValidBlockHeight) => {
  if (!lastValidBlockHeight) {
    return;
  }
  broadcastDeadlines.set(signature, lastValidBlockHeight);
  if (broadcastDeadlines.size > MAX_TRACKED_BROADCASTS) {
    broadcastDeadlines.delete(broadcastDeadlines.keys().next().value);
  }
};

// A JSON-RPC answer refusing the transaction (web3.js SendTransactionError
// carries it in transactionMessage). Anything else (network failure,
// timeout, HTTP error) says nothing about whether the node received it.
const getRpcRejectionMessage = error =>
  typeof error?.transactionMessage === 'string'
    ? error.transactionMessage
    : null;

const isAlreadyProcessedError = error =>
  `${error?.message || ''}`.includes('already been processed');

const isBlockhashNotFoundMessage = message =>
  /blockhash not found/i.test(message || '');

// WalletConnect: a transaction that hands the wallet account, or a token
// account it controls, to someone else is never signed.
const refuseSolanaTakeover = (base64Tx, keypair) => {
  const reason = getSolanaTakeoverReason(
    base64Tx,
    keypair.publicKey.toBase58(),
  );
  if (reason) {
    throw new Error(`${reason} It was not signed.`);
  }
};

// True when the bytes deserialize as a legacy or v0 transaction message whose
// required signers include `publicKey`. Readable text never does: it would
// need this wallet's 32-byte key at a signer position.
const isTransactionMessageSignedBy = (bytes, publicKey) => {
  try {
    const message = VersionedMessage.deserialize(bytes);
    return message.staticAccountKeys
      .slice(0, message.header.numRequiredSignatures)
      .some(key => key.equals(publicKey));
  } catch (e) {
    return false;
  }
};

// simulateTransaction returns at most this many accounts.
const SIMULATE_MAX_ACCOUNTS = 100;

// Raw JSON-RPC over one node (web3.js's typed client rejects the
// `accounts: jsonParsed` option of simulateTransaction). Throws on a JSON-RPC
// error or a missing result.
const createRawSolanaRpc = url => {
  const fetchRpc = withRpcSessionFetch(customFetchWithTimeout);
  return async (method, params) => {
    const response = await fetchRpc(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
    });
    const json = await response.json();
    if (json?.error || json?.result === undefined) {
      throw new Error(json?.error?.message || `${method} failed`);
    }
    return json.result;
  };
};

// The writable accounts of a message, lookup-table accounts included. A
// lookup table that cannot be read throws: a preview without those accounts
// would leave out their changes.
const getWritableAddresses = async (message, rpc) => {
  const lookups = message.addressTableLookups || [];
  const tables = await Promise.all(
    lookups.map(async lookup => {
      const info = await rpc('getAccountInfo', [
        lookup.accountKey.toBase58(),
        {encoding: 'base64', commitment: 'finalized'},
      ]);
      if (!info?.value?.data?.[0]) {
        throw new Error('Address lookup table not found');
      }
      return new AddressLookupTableAccount({
        key: lookup.accountKey,
        state: AddressLookupTableAccount.deserialize(
          Buffer.from(info.value.data[0], 'base64'),
        ),
      });
    }),
  );
  const keys = message.getAccountKeys({addressLookupTableAccounts: tables});
  const addresses = [];
  for (let i = 0; i < keys.length; i++) {
    if (message.isAccountWritable(i)) {
      addresses.push(keys.get(i).toBase58());
    }
  }
  return addresses.slice(0, SIMULATE_MAX_ACCOUNTS);
};

export const SolanaChain = () => {
  const retryFunc = async (cb, defaultResponse) => {
    const rpcs = [
      getPremiumRPCUrl('solana'),
      ...getFreeRPCUrl('solana'),
    ].filter(Boolean);
    for (let i = 0; i < rpcs.length; i++) {
      try {
        const solanaProvider = new Connection(rpcs[i], {
          fetch: withRpcSessionFetch(customFetchWithTimeout),
        });
        return await cb(solanaProvider);
      } catch (e) {
        console.log('Error for solana rpc', rpcs[i], 'Errors:', e);
        if (
          isSwapBlockingError(e?.message) ||
          e?.message?.startsWith(SWAP_REFUSED_PREFIX) ||
          e?.userTitle
        ) {
          // A leg-0 simulation failure, a refused swap or a refusal written
          // for the user (userTitle) is deterministic — retrying on the next
          // RPC repeats it, and a later RPC's transport error would replace
          // the message the screen shows.
          throw e;
        }
        if (i === rpcs.length - 1) {
          if (defaultResponse === undefined) {
            throw e;
          } else {
            return defaultResponse;
          }
        }
      }
    }
  };

  const getTotalEstimateFees = async (
    fromAddress,
    transactionMessage,
    solanaProvider,
    needATA,
    ataSize = ACCOUNT_SIZE,
  ) => {
    const fromAddressPubKey = new PublicKey(fromAddress);
    const {units, gasFee} = await getSimulationUnits(
      solanaProvider,
      transactionMessage.instructions,
      fromAddressPubKey,
    );
    const resp = await solanaProvider.getFeeForMessage(
      transactionMessage.compileToV0Message(),
    );
    const extraFees = Math.ceil((gasFee * units) / 1000000);
    let rentExemptAmount = 0;
    if (needATA) {
      rentExemptAmount = await solanaProvider.getMinimumBalanceForRentExemption(
        ataSize,
      );
    }
    const totalFee = extraFees + resp.value + rentExemptAmount;

    const totalFeeStr = parseBalance(totalFee, 9);
    return {
      totalFee: totalFeeStr,
      unit: units,
      gasFee: gasFee,
    };
  };

  // ---- Broadcast idempotency layer -----------------------------------
  // Solana's nonce-equivalent is the signature over fixed bytes: once a
  // transaction is signed, re-broadcasting the SAME serialized bytes can
  // never land twice (the cluster dedupes the signature while its blockhash
  // is valid, and after lastValidBlockHeight it can never land at all).
  // Everything state-changing below therefore signs exactly once and only
  // ever retries the broadcast of those bytes — never a rebuild, which
  // would refresh the blockhash, change the signature and double-spend.

  // Sends the SAME bytes to every transaction RPC at once. The RPC that
  // receives a Solana transaction is its only route to the leader, so one
  // RPC accepting and then dropping it must not decide the outcome (the
  // premium RPC did exactly that: accepted, never landed). Any acceptance,
  // or "already processed" from a node that saw another copy, is success.
  //
  // When no RPC accepts:
  // - every RPC answered with a rejection → nothing was forwarded; throws
  //   with `preflightRejected` (and `blockhashNotFound` when that was the
  //   only reason, the one case a caller may re-sign);
  // - otherwise some request failed in transport and may have reached its
  //   node → throws with `maybeSent`; the caller must poll, never rebuild.
  const broadcastRawTransaction = async ({
    serializedTx,
    signature,
    skipPreflight = true,
  }) => {
    const rpcs = [
      ...new Set(
        [getPremiumRPCUrl('solana'), ...getFreeRPCUrl('solana')].filter(
          Boolean,
        ),
      ),
    ];
    const results = await Promise.allSettled(
      rpcs.map(rpcUrl =>
        new Connection(rpcUrl, {
          fetch: withRpcSessionFetch(customFetchWithTimeout),
        }).sendRawTransaction(serializedTx, {
          skipPreflight,
          // Same commitment as the blockhash, even when skipping preflight
          // (solana.com "Transaction confirmation & expiration").
          preflightCommitment: 'finalized',
        }),
      ),
    );
    const failures = results
      .map((result, index) => ({...result, rpcUrl: rpcs[index]}))
      .filter(
        result =>
          result.status === 'rejected' &&
          !isAlreadyProcessedError(result.reason),
      );
    failures.forEach(failure =>
      console.log(
        'Error broadcasting solana tx on rpc',
        failure.rpcUrl,
        failure.reason,
      ),
    );
    if (failures.length < results.length) {
      return signature;
    }
    const rejections = [];
    let transportError = null;
    failures.forEach(result => {
      const rejection = getRpcRejectionMessage(result.reason);
      if (rejection) {
        rejections.push(rejection);
      } else {
        transportError = transportError ?? result.reason;
      }
    });
    if (transportError || !rejections.length) {
      const error =
        transportError ?? new Error('Failed to broadcast Solana transaction');
      throw markMaybeSent(error, signature);
    }
    const reason =
      rejections.find(message => !isBlockhashNotFoundMessage(message)) ??
      rejections[0];
    const error = new Error(`${SOLANA_PREFLIGHT_REJECTED_PREFIX}: ${reason}`);
    error.preflightRejected = true;
    error.blockhashNotFound = rejections.every(isBlockhashNotFoundMessage);
    throw error;
  };

  // Read-only status probe; a total RPC outage resolves to undefined so it
  // reads as "unknown" rather than throwing (the caller decides what to do).
  const getSignatureStatus = async signature => {
    try {
      return await retryFunc(async solanaProvider => {
        const resp = await solanaProvider.getSignatureStatuses([signature], {
          searchTransactionHistory: true,
        });
        return resp?.value?.[0] ?? null;
      });
    } catch (e) {
      // Every status RPC failed: unknown, which is not evidence of expiry.
      console.error('Error fetching solana signature status', e);
      return undefined;
    }
  };

  // Polls a signature until it reaches the commitment. Never rebuilds:
  // resolves 'confirmed' when landed, throws when the transaction failed
  // on-chain, resolves 'expired' when the blockhash provably died without
  // the signature landing (the only state in which a rebuild is safe), and
  // resolves 'pending' when the bounded poll ran out without a verdict.
  //
  // The 'expired' verdict authorizes a re-send, so it demands hard evidence:
  // an RPC must have POSITIVELY answered "signature unknown" (null — an
  // undefined status means every status RPC errored and proves nothing),
  // the cluster height must be past lastValidBlockHeight with a margin that
  // absorbs RPC lag, and both must hold on two consecutive polls.
  const EXPIRY_MARGIN_BLOCKS = 15;
  const confirmSignature = async ({
    signature,
    lastValidBlockHeight,
    commitment = 'confirmed',
    interval = 3000,
    maxAttempts = 20,
  }) => {
    const okStatuses =
      commitment === 'finalized' ? ['finalized'] : ['confirmed', 'finalized'];
    let expiredEvidence = 0;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const status = await getSignatureStatus(signature);
      if (status?.err) {
        throw new Error(
          `Solana transaction failed on-chain: ${JSON.stringify(status.err)}`,
        );
      }
      if (status && okStatuses.includes(status.confirmationStatus)) {
        return 'confirmed';
      }
      if (status === null && lastValidBlockHeight) {
        let blockHeight;
        try {
          blockHeight = await retryFunc(async solanaProvider =>
            solanaProvider.getBlockHeight('finalized'),
          );
        } catch (e) {
          // Unknown height proves nothing; the check below stays inconclusive.
          console.error('Error fetching solana block height', e);
        }
        if (
          typeof blockHeight === 'number' &&
          blockHeight > lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS
        ) {
          expiredEvidence += 1;
          if (expiredEvidence >= 2) {
            return 'expired';
          }
        } else {
          expiredEvidence = 0;
        }
      } else {
        // Unknown status (all status RPCs failed) is not evidence of expiry.
        expiredEvidence = 0;
      }
      await new Promise(resolve => setTimeout(resolve, interval));
    }
    return 'pending';
  };

  // Keeps offering the same bytes to every RPC until the signature shows up,
  // its blockhash expires, or the round cap is hit. Fire-and-forget: the
  // caller already has the signature, and a failed round is just retried.
  const rebroadcastUntilSettled = async ({
    serializedTx,
    signature,
    lastValidBlockHeight,
  }) => {
    try {
      for (let round = 1; round <= REBROADCAST_MAX_ROUNDS; round++) {
        await new Promise(resolve =>
          setTimeout(resolve, REBROADCAST_INTERVAL_MS),
        );
        if (await getSignatureStatus(signature)) {
          console.log('solana.rebroadcast settled', {round, reason: 'seen'});
          return;
        }
        if (lastValidBlockHeight) {
          let blockHeight;
          try {
            blockHeight = await retryFunc(async solanaProvider =>
              solanaProvider.getBlockHeight('finalized'),
            );
          } catch (e) {
            // Unknown height: keep re-sending until the round cap.
          }
          if (
            typeof blockHeight === 'number' &&
            blockHeight > lastValidBlockHeight
          ) {
            console.log('solana.rebroadcast settled', {
              round,
              reason: 'expired',
            });
            return;
          }
        }
        try {
          await broadcastRawTransaction({serializedTx, signature});
        } catch (e) {
          // Logged per RPC inside; the next round tries again.
        }
      }
    } catch (e) {
      console.error('Error in solana rebroadcast', e);
    }
  };

  // Sign once, then broadcast idempotently. Replaces the old pattern of
  // signing inside the per-RPC retry callback, where each retry re-signed
  // with a fresh blockhash and could double-send.
  //
  // The blockhash is refreshed right before signing (the one from prepare* is
  // several RPC round-trips older, and a blockhash expires ~30 s after it was
  // issued).
  // It is read at 'finalized': since Alpenglow (21 Oct 2026) that is the same
  // state as 'confirmed', which solana.com says will be removed. The first
  // round runs the RPC's preflight check: a transaction that cannot land is
  // refused with a reason instead of being accepted and silently dropped.
  // Only a round every RPC refused for "Blockhash not found" may be re-signed
  // (once): nothing was forwarded, so the old signature can never land. If
  // the fresh blockhash is refused the same way, the RPCs are lagging behind
  // the node that issued it and cannot judge it, while the leader can: that
  // copy goes out without the check, and 'dropped' reports it if it never
  // lands.
  const signAndBroadcastMessage = async ({transactionMessage, privateKey}) => {
    const secretKey = readSecretKey(privateKey);
    const fromKeypair = Keypair.fromSecretKey(secretKey, {
      skipValidation: true,
    });
    const signWithFreshBlockhash = async () => {
      const latest = await retryFunc(async solanaProvider =>
        solanaProvider.getLatestBlockhash('finalized'),
      );
      transactionMessage.recentBlockhash = latest.blockhash;
      const transaction = new VersionedTransaction(
        transactionMessage.compileToV0Message(),
      );
      transaction.sign([fromKeypair]);
      return {
        serializedTx: transaction.serialize(),
        signature: bs58.encode(transaction.signatures[0]),
        lastValidBlockHeight: latest.lastValidBlockHeight,
      };
    };
    const broadcastSigned = async (signed, skipPreflight) => {
      try {
        await broadcastRawTransaction({...signed, skipPreflight});
      } catch (e) {
        if (!isMaybeSent(e)) {
          if (e?.preflightRejected && !e.blockhashNotFound) {
            console.warn('solana.preflight_failed', e.message);
          }
          throw e;
        }
        // Some RPC may have received it: from here it is only polled and
        // re-sent as these exact bytes, never rebuilt.
      }
    };

    let signed = await signWithFreshBlockhash();
    try {
      await broadcastSigned(signed, false);
    } catch (e) {
      if (!e?.blockhashNotFound) {
        throw e;
      }
      signed = await signWithFreshBlockhash();
      try {
        await broadcastSigned(signed, false);
      } catch (retryError) {
        if (!retryError?.blockhashNotFound) {
          throw retryError;
        }
        console.warn('solana.preflight_blockhash_unknown');
        await broadcastSigned(signed, true);
      }
    }
    rememberBroadcastDeadline(signed.signature, signed.lastValidBlockHeight);
    rebroadcastUntilSettled(signed);
    return signed.signature;
  };

  // 'pending' is only honest while the transaction can still land. For a
  // wallet-built transaction whose deadline we know, ask confirmSignature for
  // a verdict: 'expired' means it provably never landed and nothing moved.
  const resolveUnconfirmedBroadcast = async signature => {
    const lastValidBlockHeight = broadcastDeadlines.get(signature);
    if (!lastValidBlockHeight) {
      return 'pending';
    }
    let outcome;
    try {
      outcome = await confirmSignature({
        signature,
        lastValidBlockHeight,
        maxAttempts: 10,
      });
    } catch (e) {
      broadcastDeadlines.delete(signature);
      return {status: 'failed', err: e?.message};
    }
    if (outcome === 'pending') {
      return 'pending';
    }
    broadcastDeadlines.delete(signature);
    if (outcome === 'expired') {
      console.warn('solana.dropped');
      return {status: 'dropped'};
    }
    return {status: 'confirmed'};
  };

  // True once the cluster is past a tracked send's lastValidBlockHeight, with
  // the margin confirmSignature uses. An unreadable height proves nothing.
  const isPastBroadcastDeadline = async (solanaProvider, signature) => {
    const lastValidBlockHeight = broadcastDeadlines.get(signature);
    if (!lastValidBlockHeight) {
      return false;
    }
    try {
      const blockHeight = await solanaProvider.getBlockHeight('finalized');
      return blockHeight > lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS;
    } catch (e) {
      return false;
    }
  };

  return {
    isValidAddress: ({address}) => {
      try {
        return PublicKey.isOnCurve(address);
      } catch {
        // Not a Solana address at all.
        return false;
      }
    },
    isValidPrivateKey: ({privateKey}) => {
      try {
        const secretKey = bs58.decode(privateKey);
        const fromPair = Keypair.fromSecretKey(secretKey, {
          skipValidation: false,
        });
        return !!fromPair;
      } catch (e) {
        return false;
      }
    },
    createWalletByPrivateKey: ({privateKey}) => {
      const buffer = bs58.decode(privateKey);
      const keyPair = Keypair.fromSecretKey(buffer, {skipValidation: false});
      return {
        address: keyPair.publicKey.toBase58(),
        privateKey: bs58.encode(keyPair.secretKey),
      };
    },
    signRawTransaction: async ({payload, privateKey}) => {
      try {
        const finalPayload = payload?.signTypeData?.transaction;
        const secretKey = readSecretKey(privateKey);
        const keypair = Keypair.fromSecretKey(secretKey, {
          skipValidation: true,
        });
        refuseSolanaTakeover(finalPayload, keypair);

        const txBuffer = Buffer.from(finalPayload, 'base64');
        const versionedTransaction = VersionedTransaction.deserialize(txBuffer);
        versionedTransaction.sign([keypair]);
        // The wallet's own signature. The first one is the fee payer's, and that
        // is the site when it pays the fee: its place is still empty then.
        const own = versionedTransaction.message.staticAccountKeys.findIndex(
          key => key.equals(keypair.publicKey),
        );
        return {signature: bs58.encode(versionedTransaction.signatures[own])};
      } catch (e) {
        console.error('Error in solana signRawTransaction', e);
        throw e;
      }
    },
    // solana_signAllTransactions: sign each base64 VersionedTransaction and
    // return the signed transactions base64-encoded, in the order received.
    signAllTransactions: async ({payload, privateKey}) => {
      try {
        const transactions = payload?.signTypeData?.transactions;
        if (!Array.isArray(transactions) || !transactions.length) {
          throw new Error('No transactions to sign');
        }
        const secretKey = readSecretKey(privateKey);
        const keypair = Keypair.fromSecretKey(secretKey, {
          skipValidation: true,
        });
        transactions.forEach(tx => refuseSolanaTakeover(tx, keypair));
        const signed = transactions.map(tx => {
          const versionedTransaction = VersionedTransaction.deserialize(
            Buffer.from(tx, 'base64'),
          );
          versionedTransaction.sign([keypair]);
          return Buffer.from(versionedTransaction.serialize()).toString(
            'base64',
          );
        });
        return {transactions: signed};
      } catch (e) {
        console.error('Error in solana signAllTransactions', e);
        throw e;
      }
    },
    sendRawTransaction: async ({payload, privateKey}) => {
      refuseSolanaTakeover(
        payload?.signTypeData?.transaction,
        Keypair.fromSecretKey(readSecretKey(privateKey), {
          skipValidation: true,
        }),
      );
      try {
        const finalPayload = payload?.signTypeData?.transaction;
        const secretKey = readSecretKey(privateKey);
        const keypair = Keypair.fromSecretKey(secretKey, {
          skipValidation: true,
        });

        const txBuffer = Buffer.from(finalPayload, 'base64');
        const versionedTransaction = VersionedTransaction.deserialize(txBuffer);
        // Sign in place: rebuilding from `.message` would zero every
        // signature slot and drop any co-signer signature the dApp already
        // applied (partially signed multi-signer transactions).
        versionedTransaction.sign([keypair]);
        const serializedTx = versionedTransaction.serialize();
        const signature = bs58.encode(versionedTransaction.signatures[0]);
        // The same bytes to every RPC, and again until they land, as for the
        // wallet's own sends. The site chose the blockhash, so its deadline
        // is not known here.
        await broadcastRawTransaction({serializedTx, signature});
        rebroadcastUntilSettled({serializedTx, signature});
        return {signature};
      } catch (e) {
        console.error('Error in solana signAndSendTransaction', e);
        throw e;
      }
    },
    signMessage: async ({signTypeData, privateKey}) => {
      try {
        const message = signTypeData;
        const secretKey = readSecretKey(privateKey);
        const from = Keypair.fromSecretKey(secretKey, {
          skipValidation: true,
        });
        const messageBytes = bs58.decode(message);
        // As Phantom and Solflare do: bytes that are a transaction message
        // for this wallet are not signed as a message.
        if (isTransactionMessageSignedBy(messageBytes, from.publicKey)) {
          throw new Error(
            'This message is a Solana transaction, so it was not signed.',
          );
        }
        const signature = nacl.sign.detached(messageBytes, from.secretKey);
        const bs58Signature = bs58.encode(signature);
        return {signature: bs58Signature};
      } catch (e) {
        console.error('Error in solana signMessage', e);
        throw e;
      }
    },
    getStaking: async ({address}) =>
      retryFunc(async solanaProvider => {
        try {
          const allStakeAccounts =
            await solanaProvider.getParsedProgramAccounts(
              StakeProgram.programId,
              {
                filters: [
                  {
                    memcmp: {
                      offset: 12, // number of bytes
                      bytes: address, // base58 encoded string
                    },
                  },
                ],
              },
            );
          if (!allStakeAccounts?.length) {
            return [];
          }
          // Only for the names and pictures.
          const validatorsResp = await StakeWiz.getListOfValidator().catch(
            () => null,
          );
          const allValidators = Array.isArray(validatorsResp?.data)
            ? validatorsResp?.data
            : [];

          if (Array.isArray(allStakeAccounts)) {
            const tempData = allStakeAccounts?.map(item => {
              const validatorAddress =
                item?.account?.data?.parsed?.info?.stake?.delegation?.voter?.toString();
              const foundValidators = allValidators.find(
                subItem => subItem.vote_identity === validatorAddress,
              );
              return {
                staking_address: item?.pubkey?.toString(),
                amount: item?.account?.lamports,
                validator_address: validatorAddress,
                owner_address: address,
                validatorInfo: {
                  name: foundValidators?.name || validatorAddress,
                  website: foundValidators?.website,
                  image: foundValidators?.image,
                },
              };
            });
            const fetchStatusPromise = tempData.map(async item => {
              try {
                const stakePubKey = new PublicKey(item?.staking_address);
                const stakeActivation = await getStakeActivation(
                  solanaProvider,
                  stakePubKey,
                );
                return stakeActivation?.status || null;
              } catch (e) {
                console.error(
                  'Error in get solana staking status with pubkey: ',
                  item?.staking_address,
                  ' Error:',
                  e,
                );
                return null;
              }
            });
            const statusResp = await Promise.all(fetchStatusPromise);
            return tempData?.map((item, i) => ({
              ...item,
              status: statusResp[i],
            }));
          }
          return [];
        } catch (e) {
          console.error('Error in get staking in solana', e);
          throw e;
        }
      }),
    getStakingInfo: async ({staking}) => {
      try {
        const tempStaking = Array.isArray(staking) ? staking : [];
        const {totalValue, tempPendingAmount} = tempStaking.reduce(
          (acc, item) => {
            const amountBN = new BigNumber(item.amount || 0);
            if (item?.status !== 'activating') {
              acc.totalValue = acc.totalValue.plus(amountBN);
            } else {
              acc.tempPendingAmount = acc.tempPendingAmount.plus(amountBN);
            }
            return acc;
          },
          {totalValue: new BigNumber(0), tempPendingAmount: new BigNumber(0)},
        );
        const info = [
          {
            label: 'Stake',
            value: `${totalValue.toString()} SOL`,
          },
          {
            label: 'Pending',
            value: `${tempPendingAmount?.toString()} SOL`,
          },
        ];
        const epochInfo = await SolanaChain().getEpochTime();
        if (epochInfo) {
          info.push({
            label: 'Epoch ends in',
            value: differentInCurrentTime(epochInfo),
          });
        }
        return info;
      } catch (e) {
        console.error('Error in get solana getStakingInfo', e);
        return [];
      }
    },
    getStakingValidators: async ({chain_name}) => {
      try {
        const stakingResponse = await getStakingByChain({chain_name});
        const validatorsResp = await StakeWiz.getListOfValidator();
        const stakingValidators = stakingResponse?.data;
        const allValidators = validatorsResp?.data;
        // Minimum amount the user must stake = network minimum delegation +
        // rent-exempt reserve (the entered amount funds the whole stake account
        // and the delegatable stake = amount - rentExemptReserve must be >=
        // minimum delegation). An RPC failure throws out of retryFunc and the
        // catch below falls back to a 1 SOL minimum.
        let minAmount = null;
        try {
          minAmount = await retryFunc(async solanaProvider => {
            const [minDelegationResp, rentExemptReserve] = await Promise.all([
              solanaProvider.getStakeMinimumDelegation(),
              solanaProvider.getMinimumBalanceForRentExemption(
                StakeProgram.space,
              ),
            ]);
            const minDelegation = minDelegationResp?.value;
            if (minDelegation == null) {
              return null;
            }
            const totalMinAmount = new BigNumber(minDelegation).plus(
              new BigNumber(rentExemptReserve),
            );
            return parseBalance(totalMinAmount.toString(), 9);
          });
        } catch (e) {
          minAmount = '1';
        }
        let finalValidatorDetails = [];
        for (let item of stakingValidators) {
          const foundValidator = allValidators.find(subItem => {
            return item?.vote_pub_key === subItem?.vote_identity;
          });
          if (foundValidator) {
            finalValidatorDetails.push({
              ...foundValidator,
              validatorAddress: foundValidator?.vote_identity,
              image: foundValidator?.image,
              name: foundValidator?.name,
              apy_estimate: foundValidator?.apy_estimate,
              activated_stake: foundValidator?.activated_stake,
              minAmount, // network-wide for Solana; per-validator-ready
            });
          }
        }
        return {validators: finalValidatorDetails};
      } catch (e) {
        console.error('Error in get solana getStakingInfo', e);
        return [];
      }
    },
    // Read-only preview of WalletConnect transactions: each transaction's
    // writable accounts before and after, the fee and the fee payer (the
    // shape parseSolanaSimulation reads). Display only, nothing is signed.
    // Null for a transaction that cannot be read; throws when every node
    // failed.
    simulateWalletConnectTransactions: async ({transactions}) => {
      let decoded;
      try {
        decoded = transactions.map(base64 => ({
          base64,
          tx: VersionedTransaction.deserialize(Buffer.from(base64, 'base64')),
        }));
      } catch (e) {
        return null;
      }
      if (!decoded.length) {
        return null;
      }
      const rpcs = [
        getPremiumRPCUrl('solana'),
        ...getFreeRPCUrl('solana'),
      ].filter(Boolean);
      let lastError = new Error('No Solana node to simulate on');
      for (const url of rpcs) {
        try {
          const rpc = createRawSolanaRpc(url);
          const items = [];
          for (const {base64, tx} of decoded) {
            const addresses = await getWritableAddresses(tx.message, rpc);
            const before = await rpc('getMultipleAccounts', [
              addresses,
              {encoding: 'jsonParsed', commitment: 'finalized'},
            ]);
            const simulation = await rpc('simulateTransaction', [
              base64,
              {
                encoding: 'base64',
                sigVerify: false,
                replaceRecentBlockhash: true,
                commitment: 'finalized',
                accounts: {encoding: 'jsonParsed', addresses},
              },
            ]);
            const fee = await rpc('getFeeForMessage', [
              Buffer.from(tx.message.serialize()).toString('base64'),
              {commitment: 'finalized'},
            ]).catch(() => null);
            items.push({
              addresses,
              pre: before?.value ?? [],
              post: simulation?.value?.accounts ?? [],
              err: simulation?.value?.err ?? null,
              feeLamports: fee?.value == null ? null : String(fee.value),
              feePayer: tx.message.staticAccountKeys?.[0]?.toBase58() ?? null,
            });
          }
          return items;
        } catch (e) {
          console.log('Error for solana simulation rpc', url, 'Errors:', e);
          lastError = e;
        }
      }
      throw lastError;
    },
    // The network fee of WalletConnect transactions for the request screen
    // (helper/solanaNetworkFee): the node's fee for each message, else the
    // one worked out from the transaction (the node has none for a blockhash
    // it has not finalized), and the wallet's balance. Read-only. Null for a
    // transaction that cannot be read; throws when every node failed.
    estimateWalletConnectFee: async ({transactions, account}) => {
      const facts = (Array.isArray(transactions) ? transactions : []).map(
        base64 => ({base64, facts: getSolanaFeeFacts(base64, account)}),
      );
      if (!facts.length || facts.some(item => !item.facts)) {
        return null;
      }
      const rpcs = [
        getPremiumRPCUrl('solana'),
        ...getFreeRPCUrl('solana'),
      ].filter(Boolean);
      let lastError = new Error('No Solana node to read the fee from');
      for (const url of rpcs) {
        try {
          const rpc = createRawSolanaRpc(url);
          const balance = await rpc('getBalance', [
            account,
            {commitment: 'finalized'},
          ]);
          const items = [];
          for (const item of facts) {
            const message = VersionedTransaction.deserialize(
              Buffer.from(item.base64, 'base64'),
            ).message;
            const fee = await rpc('getFeeForMessage', [
              Buffer.from(message.serialize()).toString('base64'),
              {commitment: 'finalized'},
            ]).catch(() => null);
            items.push({
              ...item.facts,
              feeLamports:
                fee?.value == null ? item.facts.feeLamports : String(fee.value),
            });
          }
          return computeSolanaNetworkFee({
            wallet: account,
            balanceLamports:
              balance?.value == null ? null : String(balance.value),
            transactions: items,
          });
        } catch (e) {
          console.log('Error for solana fee rpc', url, 'Errors:', e);
          lastError = e;
        }
      }
      throw lastError;
    },
    getContract: async ({contractAddress}) => {
      try {
        const contractData = await getSolanaContract(contractAddress);
        const contract = Array.isArray(contractData?.data)
          ? contractData?.data[0]
          : null;
        if (
          contract &&
          contract?.chainId === config?.SOLANA_RPC_CONTRACT_CHAIN_ID
        ) {
          return {
            name: contract?.name,
            symbol: contract?.symbol,
            decimals: contract?.decimals,
            icon: contract?.logoURI,
          };
        }
        return {};
      } catch (e) {
        console.error(`error getting contract for solana ${e}`);
        return {};
      }
    },
    getBalance: async ({address}) =>
      retryFunc(async solanaProvider => {
        try {
          const publicKey = new PublicKey(address);
          const balance = await solanaProvider.getBalance(publicKey);
          return balance.toString();
        } catch (e) {
          console.error('error in get balance from solana', e);
          throw e;
        }
      }, '0'),
    getStakingBalance: async ({address}) =>
      retryFunc(
        async solanaProvider => {
          try {
            const publicKey = new PublicKey(address);
            const stakeAccounts = await solanaProvider.getParsedProgramAccounts(
              StakeProgram.programId,
              {
                filters: [
                  {
                    dataSize: 200,
                  },
                  {
                    memcmp: {
                      offset: 12,
                      bytes: publicKey.toBase58(),
                    },
                  },
                ],
              },
            );
            let totalStakedBalance = new BigNumber(0);
            for (let stakeAccount of stakeAccounts) {
              let accountInfo = stakeAccount.account.data.parsed.info;
              const lamports = new BigNumber(
                accountInfo?.stake?.delegation?.stake,
              ).plus(new BigNumber(accountInfo?.meta?.rentExemptReserve));
              totalStakedBalance = totalStakedBalance.plus(lamports);
            }
            return {stakingBalance: totalStakedBalance.toString() || '0'};
          } catch (e) {
            console.error('error in get getStakingBalance from solana', e);
            throw e;
          }
        },
        {
          stakingBalance: '0',
        },
      ),
    getEstimateFeeForToken: async ({
      fromAddress,
      toAddress,
      contractAddress,
      amount,
      decimals,
      privateKey,
      memo,
    }) =>
      retryFunc(async solanaProvider => {
        try {
          const {transactionMessage, needATA, ataSize} =
            await prepareTokenTransferMessage({
              toAddress,
              contractAddress,
              amount,
              decimals,
              memo,
              privateKey,
              solanaProvider: solanaProvider,
            });
          const fromAddressPublicKey = new PublicKey(fromAddress);
          const {totalFee, gasFee, unit} = await getTotalEstimateFees(
            fromAddressPublicKey,
            transactionMessage,
            solanaProvider,
            needATA,
            ataSize,
          );
          return {
            fee: totalFee,
            gasFee: gasFee,
            estimateGas: unit,
          };
        } catch (e) {
          console.error('error in get token fees for solana', e);
          throw e;
        }
      }),
    getEstimateFee: async ({fromAddress, toAddress, amount, memo}) =>
      retryFunc(async solanaProvider => {
        try {
          const transactionMessage = await prepareTransferMessage({
            fromAddress,
            toAddress,
            amount,
            memo,
            solanaProvider,
            isEstimate: true,
          });
          const {totalFee, gasFee, unit} = await getTotalEstimateFees(
            fromAddress,
            transactionMessage,
            solanaProvider,
          );
          return {
            fee: totalFee,
            gasFee,
            estimateGas: unit,
          };
        } catch (e) {
          console.error('Error in solana gas fee', e);
          throw e;
        }
      }),
    getEstimateFeeForStaking: async ({fromAddress, amount, validatorPubKey}) =>
      retryFunc(async solanaProvider => {
        try {
          const fromAddressPublicKey = new PublicKey(fromAddress);
          const transactionMessage = await prepareCreateStaking({
            from: fromAddress,
            validatorPubKey,
            amount,
            solanaProvider,
            isEstimate: true,
          });
          const {totalFee, gasFee, unit} = await getTotalEstimateFees(
            fromAddressPublicKey,
            transactionMessage,
            solanaProvider,
          );
          return {
            fee: totalFee,
            gasFee: gasFee,
            estimateGas: unit,
          };
        } catch (e) {
          console.error('Error in solana getEstimateFeeForStaking', e);
          throw e;
        }
      }),
    getEstimateFeeForDeactivateStaking: async ({fromAddress, stakingAddress}) =>
      retryFunc(async solanaProvider => {
        try {
          const fromAddressPublicKey = new PublicKey(fromAddress);
          const tx = await buildStakingDeactivateTransaction(
            solanaProvider,
            stakingAddress,
            fromAddress,
          );
          const {totalFee, gasFee, unit} = await getTotalEstimateFees(
            fromAddressPublicKey,
            tx,
            solanaProvider,
          );
          return {
            fee: totalFee,
            gasFee: gasFee,
            estimateGas: unit,
          };
        } catch (e) {
          console.error(
            'Error in solana getEstimateFeeForDeactivateStaking',
            e,
          );
          throw e;
        }
      }),
    getEstimateFeeForWithdrawStaking: async ({
      fromAddress,
      amount,
      stakingAddress,
    }) =>
      retryFunc(async solanaProvider => {
        const fromAddressPublicKey = new PublicKey(fromAddress);
        try {
          const tx = await buildStakingWithdrawTransaction(
            solanaProvider,
            stakingAddress,
            fromAddress,
            amount,
            undefined,
            undefined,
            true,
          );
          const {totalFee, gasFee, unit} = await getTotalEstimateFees(
            fromAddressPublicKey,
            tx,
            solanaProvider,
          );
          return {
            fee: totalFee,
            gasFee: gasFee,
            estimateGas: unit,
          };
        } catch (e) {
          console.error('Error in solana getEstimateFeeForWithdrawStaking', e);
          throw e;
        }
      }),
    getTokenBalance: async ({address, contractAddress}) =>
      retryFunc(async solanaProvider => {
        try {
          const publicKey = new PublicKey(address);
          const contractAddressKey = new PublicKey(contractAddress);
          const data = await solanaProvider.getParsedTokenAccountsByOwner(
            publicKey,
            {
              mint: contractAddressKey,
            },
          );
          return sumTokenAccounts(data?.value);
        } catch (e) {
          console.error(`error getting token balance for solana ${e}`);
          throw e;
        }
      }, '0'),
    getTransactions: async ({address}) =>
      retryFunc(async solanaProvider => {
        try {
          const pubKey = new PublicKey(address);
          let transactionList = await solanaProvider.getSignaturesForAddress(
            pubKey,
            {limit: 20},
          );
          let signatureList = transactionList.map(
            transaction => transaction.signature,
          );
          let transactionData = await solanaProvider.getParsedTransactions(
            signatureList,
            {
              maxSupportedTransactionVersion: 0,
            },
          );
          if (Array.isArray(transactionData)) {
            let finalData = [];
            transactionData.forEach(item => {
              const instructions =
                item?.transaction?.message?.instructions || [];
              const txHash = item?.transaction?.signatures[0];

              const stakeInstruction = instructions.find(
                ix =>
                  ix?.program === 'stake' ||
                  ix?.programId?.toString() ===
                    'Stake11111111111111111111111111111111111111112',
              );

              if (stakeInstruction) {
                const stakeType = stakeInstruction?.parsed?.type;
                const info = stakeInstruction?.parsed?.info || {};
                let transactionType = 'stake';
                let amount = '0';
                let from = address;
                let to = address;

                if (stakeType === 'delegate' || stakeType === 'initialize') {
                  transactionType = 'stake';
                  from = info?.stakeAuthority || address;
                  to = info?.voteAccount || info?.stakeAccount || address;
                  const fundIx = instructions.find(
                    ix =>
                      ix?.parsed?.info?.lamports != null &&
                      ix?.program !== 'stake',
                  );
                  amount = fundIx?.parsed?.info?.lamports?.toString() || '0';
                } else if (stakeType === 'deactivate') {
                  transactionType = 'unstake';
                  from = info?.stakeAuthority || address;
                  to = info?.stakeAccount || address;
                  const accountKeys =
                    item?.transaction?.message?.accountKeys || [];
                  const stakeAccountIndex = accountKeys.findIndex(
                    key => key?.pubkey?.toString() === info?.stakeAccount,
                  );
                  if (stakeAccountIndex !== -1) {
                    amount =
                      item?.meta?.preBalances?.[
                        stakeAccountIndex
                      ]?.toString() || '0';
                  }
                } else if (stakeType === 'withdraw') {
                  transactionType = 'withdraw';
                  from = info?.stakeAccount || address;
                  to = info?.destination || address;
                  amount = info?.lamports?.toString() || '0';
                }

                finalData.push({
                  amount,
                  link: txHash,
                  url: getExplorerTxUrl('solana', txHash),
                  status: item?.meta?.err == null ? 'SUCCESS' : 'FAILED',
                  date: item?.blockTime * 1000,
                  from,
                  to,
                  totalCourse: '0$',
                  transactionType,
                  blockNumber: item?.slot,
                });
                return;
              }

              const transactionDetails = instructions.find(
                ix => ix?.parsed?.info?.lamports != null,
              )?.parsed?.info;
              if (transactionDetails?.lamports?.toString()) {
                const bnValue = transactionDetails?.lamports?.toString() || 0;
                finalData.push({
                  amount: bnValue?.toString(),
                  link: txHash,
                  url: getExplorerTxUrl('solana', txHash),
                  status: item?.meta?.err == null ? 'SUCCESS' : 'FAILED',
                  date: item?.blockTime * 1000,
                  from: transactionDetails?.source,
                  to: transactionDetails?.destination,
                  totalCourse: '0$',
                  transactionType: 'regular',
                });
              }
            });
            return finalData;
          }
          return [];
        } catch (e) {
          console.error(`error getting transactions for solana ${e}`);
          throw e;
        }
      }, []),
    getTransaction: async ({txHash, contractAddress}) =>
      retryFunc(
        async solanaProvider => {
          try {
            if (!txHash) return null;
            const item = await solanaProvider.getParsedTransaction(txHash, {
              maxSupportedTransactionVersion: 0,
            });
            if (!item) return {data: null};
            const instructions = item?.transaction?.message?.instructions || [];
            const blockNumber = item?.slot ?? null;

            const stakeInstruction = instructions.find(
              ix =>
                ix?.program === 'stake' ||
                ix?.programId?.toString() ===
                  'Stake11111111111111111111111111111111111111112',
            );

            // A token's page reads only token transfers (below); staking is
            // shown on the SOL page.
            if (stakeInstruction && !contractAddress) {
              const stakeType = stakeInstruction?.parsed?.type;
              const info = stakeInstruction?.parsed?.info || {};
              let amount = '0';
              let from = null;
              let to = null;

              if (stakeType === 'delegate' || stakeType === 'initialize') {
                from = info?.stakeAuthority || null;
                to = info?.voteAccount || info?.stakeAccount || null;
                const fundIx = instructions.find(
                  ix =>
                    ix?.parsed?.info?.lamports != null &&
                    ix?.program !== 'stake',
                );
                amount = fundIx?.parsed?.info?.lamports?.toString() || '0';
              } else if (stakeType === 'deactivate') {
                from = info?.stakeAuthority || null;
                to = info?.stakeAccount || null;
                const accountKeys =
                  item?.transaction?.message?.accountKeys || [];
                const stakeAccountIndex = accountKeys.findIndex(
                  key => key?.pubkey?.toString() === info?.stakeAccount,
                );
                if (stakeAccountIndex !== -1) {
                  amount =
                    item?.meta?.preBalances?.[stakeAccountIndex]?.toString() ||
                    '0';
                }
              } else if (stakeType === 'withdraw') {
                from = info?.stakeAccount || null;
                to = info?.destination || null;
                amount = info?.lamports?.toString() || '0';
              }

              return {
                data: {
                  amount,
                  link: txHash,
                  url: getExplorerTxUrl('solana', txHash),
                  status: item?.meta?.err == null ? 'SUCCESS' : 'FAILED',
                  date: item?.blockTime * 1000,
                  from,
                  to,
                  totalCourse: '0',
                  blockNumber,
                },
              };
            }

            const transactionDetails = instructions.find(
              ix => ix?.parsed?.info?.lamports != null,
            )?.parsed?.info;
            // SPL token transfers carry no lamports. A token's page reads only
            // a transfer of its own mint; the SOL page never reads token
            // amounts.
            const tokenTransfer = contractAddress
              ? readTokenTransfer(item, contractAddress)
              : null;
            if (contractAddress && !tokenTransfer) {
              return {data: null};
            }

            if (tokenTransfer) {
              return {
                data: {
                  amount: tokenTransfer.amount,
                  link: txHash,
                  url: getExplorerTxUrl('solana', txHash),
                  status: item?.meta?.err == null ? 'SUCCESS' : 'FAILED',
                  date: item?.blockTime * 1000,
                  from: tokenTransfer.authority || tokenTransfer.source,
                  to: tokenTransfer.receiver,
                  totalCourse: '0',
                  blockNumber,
                },
              };
            }

            if (!transactionDetails?.lamports?.toString()) return null;
            const bnValue = transactionDetails?.lamports?.toString() || 0;
            return {
              data: {
                amount: bnValue?.toString(),
                link: txHash,
                url: getExplorerTxUrl('solana', txHash),
                status: item?.meta?.err == null ? 'SUCCESS' : 'FAILED',
                date: item?.blockTime * 1000,
                from: transactionDetails?.source,
                to: transactionDetails?.destination,
                totalCourse: '0',
                blockNumber,
              },
            };
          } catch (e) {
            console.error(`error getting transaction for solana ${e}`);
            throw e;
          }
        },
        {data: null},
      ),

    getTokenTransactions: ({address, contractAddress}) =>
      retryFunc(async solanaProvider => {
        try {
          const pubKey = new PublicKey(address);
          const tokenMintAddress = new PublicKey(contractAddress);
          const signatureList = await getTokenSignatures(
            solanaProvider,
            pubKey,
            tokenMintAddress,
          );
          if (!signatureList.length) {
            return [];
          }
          let transactionData = await solanaProvider.getParsedTransactions(
            signatureList,
            {
              maxSupportedTransactionVersion: 0,
            },
          );
          if (Array.isArray(transactionData)) {
            let finalData = [];
            transactionData.forEach(item => {
              const transfer = readTokenTransfer(item, contractAddress);
              if (transfer) {
                const txHash = item?.transaction?.signatures[0];
                finalData.push({
                  amount: transfer.amount,
                  link: txHash,
                  url: getExplorerTxUrl('solana', txHash),
                  status: item?.meta?.err == null ? 'SUCCESS' : 'FAILED',
                  date: item?.blockTime * 1000, //new Date(transaction.raw_data.timestamp),
                  from:
                    transfer.authority === address ? address : transfer.source,
                  to: transfer.receiver,
                  totalCourse: '0$',
                });
              }
            });
            return finalData;
          }
          return [];
        } catch (e) {
          console.error(`error getting token transactions for solana ${e}`);
          throw e;
        }
      }, []),
    send: async ({to, from, amount, privateKey, memo, gasFee, estimateGas}) => {
      try {
        // Prepare (reads only) may retry across RPCs; sign+broadcast happens
        // exactly once outside the retry so no replay can re-sign.
        const transactionMessage = await retryFunc(async solanaProvider =>
          prepareTransferMessage({
            fromAddress: from,
            toAddress: to,
            amount,
            memo,
            solanaProvider,
            gasFee,
            estimateGas,
          }),
        );
        return await signAndBroadcastMessage({transactionMessage, privateKey});
      } catch (e) {
        console.error('Error in send solana transaction', e);
        throw e;
      }
    },
    createStaking: async ({
      validatorPubKey,
      from,
      amount,
      privateKey,
      gasFee,
      estimateGas,
    }) => {
      try {
        const transactionMessage = await retryFunc(async solanaProvider =>
          prepareCreateStaking({
            from,
            validatorPubKey,
            amount,
            solanaProvider,
            gasFee,
            estimateGas,
          }),
        );
        return await signAndBroadcastMessage({transactionMessage, privateKey});
      } catch (e) {
        console.error('Error in create solana staking', e);
        throw e;
      }
    },
    deactivateStaking: async ({
      from,
      stakingAddress,
      privateKey,
      gasFee,
      estimateGas,
    }) => {
      try {
        const transactionMessage = await retryFunc(async solanaProvider =>
          buildStakingDeactivateTransaction(
            solanaProvider,
            stakingAddress,
            from,
            gasFee,
            estimateGas,
          ),
        );
        return await signAndBroadcastMessage({transactionMessage, privateKey});
      } catch (e) {
        console.error('Error in solana deactivateStaking', e);
        throw e;
      }
    },
    withdrawStaking: async ({
      from,
      amount,
      stakingAddress,
      privateKey,
      gasFee,
      estimateGas,
    }) => {
      try {
        const transactionMessage = await retryFunc(async solanaProvider =>
          buildStakingWithdrawTransaction(
            solanaProvider,
            stakingAddress,
            from,
            amount,
            gasFee,
            estimateGas,
          ),
        );
        return await signAndBroadcastMessage({transactionMessage, privateKey});
      } catch (e) {
        console.error('Error in solana withdrawStaking', e);
        throw e;
      }
    },
    sendToken: async ({
      to,
      amount,
      privateKey,
      contractAddress,
      decimal,
      memo,
      gasFee,
      estimateGas,
    }) => {
      try {
        const {transactionMessage} = await retryFunc(async solanaProvider =>
          prepareTokenTransferMessage({
            toAddress: to,
            contractAddress,
            amount,
            decimals: decimal,
            memo,
            solanaProvider: solanaProvider,
            privateKey,
            estimateGas,
            gasFee,
          }),
        );
        return await signAndBroadcastMessage({transactionMessage, privateKey});
      } catch (e) {
        console.error('Error in send solana token transaction', e);
        throw e;
      }
    },

    waitForConfirmation: async ({transaction, interval = 3000, retries = 5}) =>
      retryFunc(async solanaProvider => {
        const transactionID = transaction;
        if (!transactionID) {
          console.error('No transaction id found for solana');
          return null;
        }
        return new Promise((resolve, reject) => {
          let numberOfRetries = 0;
          let timer = setInterval(async () => {
            try {
              numberOfRetries += 1;
              const response = await solanaProvider.getParsedTransaction(
                transactionID,
                {
                  maxSupportedTransactionVersion: 0,
                  commitment: 'finalized',
                },
              );
              if (response) {
                clearInterval(timer);
                broadcastDeadlines.delete(transactionID);
                if (
                  response?.meta?.status === 'Ok' ||
                  response?.meta?.err === null
                ) {
                  resolve(response);
                } else {
                  console.error(
                    'Error in get confirm tranaction',
                    response?.meta?.err,
                  );
                  resolve({
                    status: 'failed',
                    err: response?.meta?.err,
                  });
                }
              } else if (
                numberOfRetries === retries ||
                (await isPastBroadcastDeadline(solanaProvider, transactionID))
              ) {
                // A wallet-built send whose blockhash has expired gets its
                // verdict now (~35 s) instead of after the whole poll.
                clearInterval(timer);
                resolve(await resolveUnconfirmedBroadcast(transactionID));
              }
            } catch (e) {
              clearInterval(timer);
              console.error('Error in get confirm tranaction', e);
              reject(e);
            }
          }, interval);
        });
      }),
    // Executes a provider-built DEX swap (LI.FI / Relay). Solana needs no
    // allowance step — the whole route is instruction-bundled into the
    // transaction(s) signed here. Returns the last signature string (the
    // wrapper's getHashString expects the raw signature for solana).
    //
    // Idempotency contract: each leg is built and signed exactly once; only
    // the broadcast of those bytes retries across RPCs. A leg may be rebuilt
    // only when confirmSignature proves the original can never land
    // ('expired'), and then exactly once — the old shape (the whole loop
    // inside retryFunc) re-signed with a fresh blockhash on every transient
    // error and could execute a landed leg twice.
    swap: async ({
      swapData,
      from,
      privateKey,
      amount,
      contractAddress,
      decimal,
      payout,
    }) => {
      const executables = getSwapExecutables(swapData);
      const shown = {amount, contractAddress, decimal};
      const checked = [];
      const secretKey = readSecretKey(privateKey);
      const keypair = Keypair.fromSecretKey(secretKey, {
        skipValidation: true,
      });

      // What the swap pays out can come with any of its transactions, so the
      // accounts are read before the first one is sent.
      const payoutAccounts = payout ? await getPayoutAccounts(payout) : null;
      let payoutBefore = null;

      const executeSwapLeg = async (legIndex, allowRebuild) => {
        // Prepare (reads only): build + simulate may retry across RPCs —
        // nothing has been broadcast yet, so replays here are harmless.
        const {transaction, lastValidBlockHeight} = await retryFunc(
          async solanaProvider => {
            const built = await buildCheckedSwapLeg({
              executables,
              legIndex,
              checked,
              fromAddress: from,
              solanaProvider,
              shown,
              // Every leg's tables were read on a second node before the
              // first leg was sent; a refusal after it landed would leave
              // the route half done.
              crossCheck: legIndex === 0,
            });
            // The send below skips preflight, so simulate here or an expired
            // route (stale minOut, or a co-signed transaction whose
            // quote-time blockhash can't be refreshed) burns the fee
            // on-chain. Only the first leg is a hard gate: once leg 0
            // landed, a later leg's simulation can fail spuriously against
            // RPC state that hasn't converged on the prior leg, and
            // throwing mid-route would strand the user's intermediate
            // tokens.
            if (payoutAccounts && legIndex === 0) {
              payoutBefore = readPayoutUnits(
                await solanaProvider.getMultipleAccountsInfo(
                  payoutAccounts,
                  'confirmed',
                ),
                payout,
              );
            }
            const isPayoutLeg =
              payoutAccounts && legIndex === executables.length - 1;
            const simulation = await solanaProvider.simulateTransaction(
              built.transaction,
              {
                commitment: 'confirmed',
                ...(isPayoutLeg && {
                  accounts: {
                    encoding: 'base64',
                    addresses: payoutAccounts.map(key => key.toBase58()),
                  },
                }),
              },
            );
            const after = simulation?.value?.accounts;
            if (isPayoutLeg && after && !simulation.value.err) {
              refuseMissingPayout({
                payout,
                units:
                  readPayoutUnits(after, payout) -
                  payoutBefore +
                  // The wallet's own SOL also pays the fee and new accounts.
                  (!payout.contractAddress && payout.address === from
                    ? getPayoutAllowance(payout)
                    : 0n),
              });
            }
            if (simulation?.value?.err) {
              console.error(
                'Solana swap simulation failed',
                JSON.stringify(simulation.value.err),
                simulation.value.logs?.slice(-5),
              );
              if (legIndex === 0) {
                await refuseSpreadTokenSwap(solanaProvider, from, shown);
                throw new Error(SWAP_QUOTE_EXPIRED_ERROR);
              }
            }
            return built;
          },
        );
        // Sign ONCE. From here the signature is this leg's fixed identity —
        // no code below may rebuild or re-sign this transaction.
        transaction.sign([keypair]);
        const signature = bs58.encode(transaction.signatures[0]);
        const serializedTx = transaction.serialize();
        await broadcastRawTransaction({serializedTx, signature});
        if (lastValidBlockHeight) {
          rebroadcastUntilSettled({
            serializedTx,
            signature,
            lastValidBlockHeight,
          });
        }
        // Sequential routes must land in order — verify by signature status
        // before broadcasting the next transaction (never by rebuilding).
        if (legIndex < executables.length - 1) {
          const outcome = await confirmSignature({
            signature,
            lastValidBlockHeight,
          });
          if (outcome === 'expired' && allowRebuild) {
            // Provably never landed (blockhash died with no trace of the
            // signature) — the one case a rebuild cannot double-send.
            return await executeSwapLeg(legIndex, false);
          }
          if (outcome !== 'confirmed') {
            const error = new Error(
              'Solana swap transaction was broadcast but its confirmation could not be verified. Check the transaction status before retrying.',
            );
            throw outcome === 'pending'
              ? markMaybeSent(error, signature)
              : error;
          }
        }
        return signature;
      };

      // All legs are checked before the first is signed: once it is sent, a
      // refused later leg would leave the route half done.
      if (executables.length > 1) {
        await retryFunc(solanaProvider =>
          buildCheckedSwapLegs({
            executables,
            fromAddress: from,
            solanaProvider,
            shown,
          }),
        );
      }
      let lastSignature = null;
      for (let i = 0; i < executables.length; i++) {
        try {
          lastSignature = await executeSwapLeg(i, true);
        } catch (e) {
          // The parts before this one are done: "not sent" would be wrong,
          // whatever stopped this one.
          throw i > 0 && !isMaybeSent(e) ? markMaybeSent(e, lastSignature) : e;
        }
      }
      return lastSignature;
    },
    // Fee for a provider-built swap: base signature fee via getFeeForMessage
    // plus the priority fee the provider baked into its compute-budget
    // instructions. No user-adjustable knobs on Solana → null gas fields
    // (same contract as Tron transfers, which the transfer UI already
    // tolerates).
    getEstimateSwapFee: async ({
      swapData,
      fromAddress,
      amount,
      contractAddress,
      decimal,
    }) => {
      const executables = getSwapExecutables(swapData);
      const shown = {amount, contractAddress, decimal};
      return await retryFunc(async solanaProvider => {
        let totalLamports = 0;
        const legs = await buildCheckedSwapLegs({
          executables,
          fromAddress,
          solanaProvider,
          shown,
        });
        for (const {transaction} of legs) {
          // The node's fee already holds the priority fee; without one (a
          // co-signed transaction keeps its quote-time blockhash), the most
          // the transaction can cost.
          const nodeFee = await solanaProvider.getFeeForMessage(
            transaction.message,
          );
          if (typeof nodeFee?.value === 'number') {
            totalLamports += nodeFee.value;
            continue;
          }
          const feeLamports = getSolanaFeeFacts(
            Buffer.from(transaction.serialize()).toString('base64'),
            fromAddress,
          )?.feeLamports;
          if (feeLamports == null) {
            throw new Error(
              'The swap was stopped: its network fee could not be worked out. Try again.',
            );
          }
          totalLamports += Number(feeLamports);
        }
        return {
          fee: parseBalance(totalLamports, 9),
          gasFee: null,
          estimateGas: null,
          nonce: null,
        };
      });
    },
    getEpochTime: async () =>
      retryFunc(async solanaProvider => {
        try {
          // Get the current slot

          // Get the epoch schedule
          let epochInfo = await solanaProvider.getEpochInfo();
          const startSlot = epochInfo?.absoluteSlot - epochInfo?.slotIndex;
          const startTime = await solanaProvider.getBlockTime(startSlot);
          if (!startTime) {
            return null;
          }
          const percentage =
            (epochInfo.slotIndex / epochInfo?.slotsInEpoch) * 100;
          const currentTime = Math.round(Date.now() / 1000);
          const startFrom = currentTime - startTime;
          const endTime = (startFrom * 100) / percentage;
          return Math.round(startTime + endTime) * 1000;
        } catch (e) {
          console.error('Error in getEpochTime', e);
          throw e;
        }
      }),
  };
};

// The payment of `mint` in a parsed transaction, or null: {amount, authority,
// source, receiver}. One payment can take the tokens from several accounts of
// the sender, so all transfers with the same sender and receiver count.
const readTokenTransfer = (item, mint) => {
  const {accountKeys = [], instructions = []} =
    item?.transaction?.message || {};
  const {preTokenBalances, postTokenBalances} = item?.meta || {};
  const balanceOf = (balances, account) =>
    account &&
    balances?.find(
      balance =>
        accountKeys[balance?.accountIndex]?.pubkey?.toString() === account,
    );
  // A plain transfer does not name its mint; the token balances the node lists
  // for the transaction do.
  const mintOf = account =>
    (
      balanceOf(preTokenBalances, account) ||
      balanceOf(postTokenBalances, account)
    )?.mint;
  const transfers = instructions
    .filter(({parsed} = {}) =>
      ['transfer', 'transferChecked'].includes(parsed?.type),
    )
    .map(({parsed: {info}}) => ({
      amount: info?.amount ?? info?.tokenAmount?.amount,
      authority: info?.authority || info?.multisigAuthority,
      source: info?.source,
      destination: info?.destination,
      mint: info?.mint || mintOf(info?.source) || mintOf(info?.destination),
    }))
    .filter(transfer => transfer.amount != null && transfer.mint === mint);
  if (!transfers.length) {
    return null;
  }
  const [{authority, source, destination}] = transfers;
  return {
    amount: transfers
      .filter(
        transfer =>
          transfer.authority === authority &&
          transfer.destination === destination,
      )
      .reduce((sum, {amount}) => sum + BigInt(amount), 0n)
      .toString(),
    authority,
    source,
    // The destination is a token account: its owner is the receiver.
    receiver: balanceOf(postTokenBalances, destination)?.owner || destination,
  };
};

// {address, amount, isFrozen} of an entry of getParsedTokenAccountsByOwner.
const readTokenAccount = ({pubkey, account}) => {
  const info = account?.data?.parsed?.info;
  return {
    address: pubkey,
    amount: BigInt(info?.tokenAmount?.amount ?? 0),
    isFrozen: info?.state === 'frozen',
  };
};

async function getTokenAccount(
  solanaProvider,
  mintAddress,
  walletAddress,
  checkATA,
  programId = TOKEN_PROGRAM_ID,
) {
  const tokenAddress = await getAssociatedTokenAddress(
    mintAddress,
    walletAddress,
    false,
    programId,
  );
  if (checkATA) {
    const accountInfo = await solanaProvider.getAccountInfo(tokenAddress);
    return {tokenAddress, needATA: accountInfo === null};
  }
  return {tokenAddress, needATA: false};
}

const buildStakingWithdrawTransaction = async (
  solanaProvider,
  stakeAccount,
  fromAccount,
  amount,
  gasFee,
  estimateGas,
  isEstimate = false,
) => {
  const stakeAccountPubKey = new PublicKey(stakeAccount);
  const fromAccountPubKey = new PublicKey(fromAccount);
  const finalAmount = getDeductedAmountForFees(amount, isEstimate);
  const withdrawTx = StakeProgram.withdraw({
    stakePubkey: stakeAccountPubKey,
    authorizedPubkey: fromAccountPubKey,
    toPubkey: fromAccountPubKey,
    lamports: Number(finalAmount), // Withdraw the full balance at the time of the transaction
  });
  const instructions = [];
  if (estimateGas) {
    instructions.push(getComputeUnit(estimateGas));
  }
  if (gasFee) {
    instructions.push(getComputePrice(gasFee));
  }
  const recentBlockhash = (await solanaProvider.getLatestBlockhash('finalized'))
    .blockhash;
  return new TransactionMessage({
    payerKey: fromAccountPubKey,
    recentBlockhash: recentBlockhash,
    instructions: [...instructions, ...withdrawTx.instructions],
  });
};

const buildStakingDeactivateTransaction = async (
  solanaProvider,
  stakeAccount,
  fromAccount,
  gasFee,
  estimateGas,
) => {
  const stakeAccountPubKey = new PublicKey(stakeAccount);
  const fromAccountPubKey = new PublicKey(fromAccount);
  const deactivateTx = StakeProgram.deactivate({
    stakePubkey: stakeAccountPubKey,
    authorizedPubkey: fromAccountPubKey,
  });
  const instructions = [];
  if (estimateGas) {
    instructions.push(getComputeUnit(estimateGas));
  }
  if (gasFee) {
    instructions.push(getComputePrice(gasFee));
  }

  const recentBlockhash = (await solanaProvider.getLatestBlockhash('finalized'))
    .blockhash;
  return new TransactionMessage({
    payerKey: fromAccountPubKey,
    recentBlockhash: recentBlockhash,
    instructions: [...instructions, ...deactivateTx.instructions],
  });
};

const getMemo = (fromAddressPubKey, memo) => {
  return new TransactionInstruction({
    keys: [{pubkey: fromAddressPubKey, isSigner: true, isWritable: true}],

    data: Buffer.from(memo, 'utf-8'),
    programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
  });
};

const getComputeUnit = units => {
  return ComputeBudgetProgram.setComputeUnitLimit({
    units: units, // Adjust this value as needed
  });
};

const getComputePrice = price => {
  return ComputeBudgetProgram.setComputeUnitPrice({
    microLamports: price, // Adjust this value as needed
  });
};

// The token programs a mint may belong to.
const TOKEN_PROGRAM_IDS = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];

// Data length of the extensions the Token-2022 program adds to every new
// account of a mint, by the mint extension that requires them:
// TransferFeeConfig (1) → TransferFeeAmount, TransferHook (14) →
// TransferHookAccount, Pausable (26) → PausableAccount. The associated token
// account program also adds ImmutableOwner (no data). Each extension has a
// 4-byte type and length header; they follow the 165-byte account and its
// 1-byte account type.
const TOKEN_2022_ACCOUNT_EXTENSION_LENGTHS = {1: 8, 14: 1, 26: 0};
const EXTENSION_HEADER_LENGTH = 4;

const getToken2022AccountSize = mint =>
  [
    0,
    ...getExtensionTypes(mint.tlvData).map(
      type => TOKEN_2022_ACCOUNT_EXTENSION_LENGTHS[type],
    ),
  ]
    .filter(length => length !== undefined)
    .reduce(
      (size, length) => size + EXTENSION_HEADER_LENGTH + length,
      ACCOUNT_SIZE + 1,
    );

// A fee the token takes on every transfer. The send screen does not show
// it, so such tokens are not sent for now.
const hasTransferFee = mint => {
  const feeConfig = getTransferFeeConfig(mint);
  return [feeConfig?.olderTransferFee, feeConfig?.newerTransferFee].some(
    fee =>
      fee &&
      Number(fee.transferFeeBasisPoints) > 0 &&
      BigInt(fee.maximumFee) > 0n,
  );
};

// The ScaledUiAmount extension of a Token-2022 mint: authority (32 bytes),
// multiplier, when the new multiplier starts, new multiplier. Read by hand:
// the token library of the web app does not know this extension.
const SCALED_UI_AMOUNT_EXTENSION = 25;
const SCALED_UI_AMOUNT_SIZE = 56;

// Whether the network counts the token in other units than its raw amount
// divided by its decimals: a multiplier (now, or one that starts later), or
// interest that grows. The wallet shows and sends the raw amount, so what
// the user types would not be what the receiver sees.
const hasScaledAmount = mint => {
  const scaled = getExtensionData(SCALED_UI_AMOUNT_EXTENSION, mint.tlvData);
  if (scaled) {
    if (scaled.length < SCALED_UI_AMOUNT_SIZE) {
      return true;
    }
    const view = Buffer.from(scaled);
    const multiplier = view.readDoubleLE(32);
    const startsAt = Number(view.readBigInt64LE(40));
    const newMultiplier = view.readDoubleLE(48);
    const isStarted = startsAt <= Date.now() / 1000;
    if (newMultiplier !== 1 || (!isStarted && multiplier !== 1)) {
      return true;
    }
  }
  const interest = getInterestBearingMintConfigState(mint);
  return !!interest?.currentRate || !!interest?.preUpdateAverageRate;
};

const tokenNotSent = message =>
  Object.assign(new Error(message), {userTitle: 'Transaction not sent'});

// The mint as its own token program reads it (classic SPL or Token-2022),
// refused when a payment of it could not be sent as shown.
const readTokenMint = async (solanaProvider, mintAddress, decimals) => {
  const info = await solanaProvider.getAccountInfo(mintAddress);
  if (!info) {
    throw new Error('The token was not found on the Solana network.');
  }
  const programId = TOKEN_PROGRAM_IDS.find(id => id.equals(info.owner));
  if (!programId) {
    throw tokenNotSent(
      'The token does not belong to a Solana token program, so it cannot be sent.',
    );
  }
  const mint = unpackMint(mintAddress, info, programId);
  if (mint.decimals !== Number(decimals)) {
    throw tokenNotSent(
      `The token has ${mint.decimals} decimals on the network, not ${decimals} as this wallet has it, so it cannot be sent.`,
    );
  }
  if (getNonTransferable(mint)) {
    throw tokenNotSent('The token cannot be transferred.');
  }
  if (hasTransferFee(mint)) {
    throw tokenNotSent(
      'The token takes a fee on every transfer, which this wallet cannot show yet, so it cannot be sent here.',
    );
  }
  if (hasScaledAmount(mint)) {
    throw tokenNotSent(
      'The token shows its amounts with a multiplier, which this wallet does not support yet, so it cannot be sent here.',
    );
  }
  return {mint, programId};
};

const sumTokenAccounts = accounts =>
  (accounts ?? [])
    .reduce((sum, item) => sum + readTokenAccount(item).amount, 0n)
    .toString();

// One payment takes the token from at most this many of the wallet's accounts:
// more would not fit into one transaction.
const MAX_TOKEN_SOURCES = 6;

// The wallet's accounts of a token, its usual one first (null when it has none),
// then those with the most: anybody can make others for the wallet, and some
// apps do.
const getWalletTokenAccounts = async (
  solanaProvider,
  owner,
  mint,
  knownUsualAddress,
) => {
  const {value} = await solanaProvider.getParsedTokenAccountsByOwner(owner, {
    mint,
  });
  const programId = value[0]?.account?.owner;
  const usualAddress =
    knownUsualAddress ??
    (programId &&
      (await getAssociatedTokenAddress(mint, owner, true, programId)));
  const accounts = value.map(readTokenAccount);
  const usual =
    accounts.find(item => usualAddress && item.address.equals(usualAddress)) ||
    null;
  return {
    usual,
    others: accounts
      .filter(item => item !== usual)
      .sort((a, b) => (a.amount < b.amount ? 1 : -1)),
  };
};

// The newest 20 signatures of a token's accounts.
const getTokenSignatures = async (solanaProvider, owner, mint) => {
  const {usual, others} = await getWalletTokenAccounts(
    solanaProvider,
    owner,
    mint,
  );
  const lists = await Promise.all(
    [usual, ...others]
      .filter(Boolean)
      .slice(0, MAX_TOKEN_SOURCES)
      .map(({address}) =>
        solanaProvider.getSignaturesForAddress(address, {limit: 20}),
      ),
  );
  const newestFirst = lists
    .flat()
    .sort((a, b) => (b.blockTime ?? 0) - (a.blockTime ?? 0));
  return [...new Set(newestFirst.map(({signature}) => signature))].slice(0, 20);
};

// Where a swap can pay out: the address itself (SOL) and its usual accounts
// for the token, or for wrapped SOL.
const getPayoutAccounts = async ({address, contractAddress}) => {
  const owner = new PublicKey(address);
  const mint = contractAddress ? new PublicKey(contractAddress) : NATIVE_MINT;
  const tokenAccounts = await Promise.all(
    TOKEN_PROGRAM_IDS.map(programId =>
      getAssociatedTokenAddress(mint, owner, true, programId),
    ),
  );
  return [owner, ...tokenAccounts];
};

// The amount of a token account is the 8 bytes after its mint and owner.
const TOKEN_AMOUNT_OFFSET = 64;
const readTokenUnits = account => {
  const data = Array.isArray(account?.data) ? account.data[0] : account?.data;
  const bytes = Buffer.from(data ?? '', 'base64');
  return bytes.length >= TOKEN_AMOUNT_OFFSET + 8
    ? bytes.readBigUInt64LE(TOKEN_AMOUNT_OFFSET)
    : 0n;
};

// What the accounts of getPayoutAccounts hold, from getMultipleAccountsInfo
// (bytes) or a test run (base64 text).
const readPayoutUnits = ([owner, ...tokenAccounts], {contractAddress}) =>
  tokenAccounts.reduce(
    (sum, account) => sum + readTokenUnits(account),
    contractAddress ? 0n : BigInt(owner?.lamports ?? 0),
  );

// How much less SOL than shown may arrive because the wallet pays the fee and
// new accounts itself: never so much that a swap that pays nothing passes.
const getPayoutAllowance = ({amount}) => {
  const half = new BigNumber(amount ?? NaN).dividedBy(2).multipliedBy(1e9);
  return half.lt(SWAP_SOL_ALLOWANCE_LAMPORTS.toString())
    ? BigInt(half.toFixed(0))
    : SWAP_SOL_ALLOWANCE_LAMPORTS;
};

// A provider's swap takes the tokens from the usual account only. When its test
// run failed and that account holds less than the amount, this is the reason,
// and a new quote would fail the same way.
const refuseSpreadTokenSwap = async (
  solanaProvider,
  owner,
  {amount, contractAddress, decimal},
) => {
  if (!contractAddress) {
    return;
  }
  const {usual, others} = await getWalletTokenAccounts(
    solanaProvider,
    new PublicKey(owner),
    new PublicKey(contractAddress),
  );
  const inUsual = usual?.amount ?? 0n;
  if (others.length && inUsual < toSwapUnits(amount, decimal)) {
    throw tokenNotSent(
      `${SWAP_REFUSED_PREFIX} only ${parseBalance(
        inUsual.toString(),
        decimal,
      )} of this token can be swapped at once, because the rest is in other accounts of your wallet. Enter a smaller amount.`,
    );
  }
};

// The accounts a token payment takes the amount from: normally the usual one
// alone.
const pickTokenSources = async ({
  solanaProvider,
  owner,
  mint,
  usualAddress,
  amount,
}) => {
  const {usual, others} = await getWalletTokenAccounts(
    solanaProvider,
    owner,
    mint.address,
    usualAddress,
  );
  const accounts = [usual, ...others].filter(item => item?.amount > 0n);
  const usable = accounts.filter(item => !item.isFrozen);
  const single = usable.find(item => item.amount >= amount);
  if (single) {
    return [{address: single.address, amount}];
  }
  const sources = [];
  let left = amount;
  for (const item of usable.slice(0, MAX_TOKEN_SOURCES)) {
    const taken = item.amount < left ? item.amount : left;
    if (taken > 0n) {
      sources.push({address: item.address, amount: taken});
      left -= taken;
    }
  }
  if (left === 0n) {
    return sources;
  }
  const upTo = parseBalance((amount - left).toString(), mint.decimals);
  if (usable.length > MAX_TOKEN_SOURCES) {
    throw tokenNotSent(
      `The tokens are spread over ${usable.length} accounts of your wallet, and one payment can take them from ${MAX_TOKEN_SOURCES}. You can send up to ${upTo} now.`,
    );
  }
  if (usable.length < accounts.length) {
    throw tokenNotSent(
      `The issuer has frozen a part of this token in your wallet. You can send up to ${upTo}.`,
    );
  }
  // Fewer tokens than the amount: the test run says so, as before.
  return [{address: usualAddress, amount}];
};

const MAX_TRANSACTION_BYTES = 1232;
const fitsOneTransaction = transactionMessage => {
  try {
    return (
      new VersionedTransaction(
        transactionMessage.compileToV0Message(),
      ).serialize().length <= MAX_TRANSACTION_BYTES
    );
  } catch (e) {
    // The library cannot write more bytes than that.
    return false;
  }
};

export const prepareTokenTransferMessage = async ({
  toAddress,
  solanaProvider,
  contractAddress,
  amount,
  memo,
  decimals,
  privateKey,
  estimateGas,
  gasFee,
}) => {
  const secretKey = readSecretKey(privateKey);
  const fromKeypair = Keypair.fromSecretKey(secretKey, {
    skipValidation: true,
  });
  const recipient = new PublicKey(toAddress);
  const {mint, programId} = await readTokenMint(
    solanaProvider,
    new PublicKey(contractAddress),
    decimals,
  );
  const isToken2022 = programId.equals(TOKEN_2022_PROGRAM_ID);
  // Get the token account of the from address, and if it does not exist, create it
  const {tokenAddress: fromTokenAccount} = await getTokenAccount(
    solanaProvider,
    mint.address,
    fromKeypair.publicKey,
    false,
    programId,
  );
  // Get the token account of the recipient address, and if it does not exist, create it
  const {tokenAddress: recipientTokenAccount, needATA} = await getTokenAccount(
    solanaProvider,
    mint.address,
    recipient,
    true,
    programId,
  );
  const finalAmount = convertToSmallAmount(amount, decimals);
  const instructions = [];
  if (needATA) {
    instructions.push(
      createAssociatedTokenAccountIdempotentInstruction(
        fromKeypair.publicKey, // payer
        recipientTokenAccount,
        recipient,
        mint.address,
        programId,
      ),
    );
  }
  const sources = await pickTokenSources({
    solanaProvider,
    owner: fromKeypair.publicKey,
    mint,
    usualAddress: fromTokenAccount,
    amount: BigInt(finalAmount),
  });
  // Token-2022 transfers are checked transfers with the accounts of the
  // mint's transfer hook, when it has one.
  for (const source of sources) {
    // Right before the transfer: a Token-2022 account that requires a memo on
    // incoming transfers reads it from the instruction before each transfer.
    if (
      isValidStringWithValue(memo) &&
      (isToken2022 || source === sources[0])
    ) {
      instructions.push(getMemo(fromKeypair.publicKey, memo));
    }
    instructions.push(
      isToken2022
        ? await createTransferCheckedWithTransferHookInstruction(
            solanaProvider,
            source.address,
            mint.address,
            recipientTokenAccount,
            fromKeypair.publicKey,
            source.amount,
            mint.decimals,
            [],
            undefined,
            programId,
          )
        : createTransferInstruction(
            source.address,
            recipientTokenAccount,
            fromKeypair.publicKey,
            source.amount,
          ),
    );
  }
  if (estimateGas) {
    instructions.push(getComputeUnit(estimateGas));
  }
  if (gasFee) {
    instructions.push(getComputePrice(gasFee));
  }
  const recentBlockHash = await solanaProvider.getLatestBlockhash('finalized');
  const transactionMessage = new TransactionMessage({
    payerKey: fromKeypair.publicKey,
    recentBlockhash: recentBlockHash.blockhash,
    instructions,
  });
  if (sources.length > 1 && !fitsOneTransaction(transactionMessage)) {
    throw tokenNotSent(
      `The tokens are spread over ${sources.length} accounts of your wallet, and with this memo the payment is too long. Use a shorter memo or send a smaller amount.`,
    );
  }
  // Size of the recipient's new token account, for its rent.
  const ataSize = isToken2022 ? getToken2022AccountSize(mint) : ACCOUNT_SIZE;
  return {transactionMessage, needATA, ataSize};
};

const prepareTransferMessage = async ({
  toAddress,
  fromAddress,
  amount,
  solanaProvider,
  memo,
  gasFee,
  estimateGas,
  isEstimate = false,
}) => {
  const recipient = new PublicKey(toAddress);
  const fromAddressPubKey = new PublicKey(fromAddress);
  const instructions = [];
  if (gasFee) {
    instructions.push(getComputePrice(gasFee));
  }
  if (estimateGas) {
    instructions.push(getComputeUnit(estimateGas));
  }
  if (isValidStringWithValue(memo)) {
    instructions.push(getMemo(fromAddressPubKey, memo));
  }
  const finalAmount = getDeductedAmountForFees(amount, isEstimate);
  instructions.push(
    SystemProgram.transfer({
      fromPubkey: fromAddressPubKey,
      toPubkey: recipient,
      lamports: finalAmount,
    }),
  );
  const recentBlockHash = await solanaProvider.getLatestBlockhash('finalized');
  return new TransactionMessage({
    payerKey: fromAddressPubKey,
    recentBlockhash: recentBlockHash.blockhash,
    instructions,
  });
};

const prepareCreateStaking = async ({
  from,
  validatorPubKey,
  amount,
  solanaProvider,
  gasFee,
  estimateGas,
  isEstimate = false,
}) => {
  const fromAddressPubKey = new PublicKey(from);
  const voterPublicKey = new PublicKey(validatorPubKey);
  const programPublicKey = new PublicKey(
    'Stake11111111111111111111111111111111111111',
  );
  const seed = nanoid();
  const stakeAccountPubKey = await PublicKey.createWithSeed(
    fromAddressPubKey,
    seed,
    programPublicKey,
  );
  const finalAmount = getDeductedAmountForFees(amount, isEstimate);
  const transactions = new Transaction();
  const createStakeAccountTx = StakeProgram.createAccountWithSeed({
    authorized: new Authorized(fromAddressPubKey, fromAddressPubKey), // Here we set two authorities: Stake Authority and Withdrawal Authority. Both are set to our wallet.
    fromPubkey: fromAddressPubKey,
    lamports: Number(finalAmount),
    stakePubkey: stakeAccountPubKey,
    basePubkey: fromAddressPubKey,
    seed: seed,
  });
  createStakeAccountTx.feePayer = fromAddressPubKey;
  transactions.add(createStakeAccountTx);

  const delegateTx = StakeProgram.delegate({
    stakePubkey: stakeAccountPubKey,
    authorizedPubkey: fromAddressPubKey,
    votePubkey: voterPublicKey,
  });
  transactions.add(delegateTx);
  const instructions = [];
  if (gasFee) {
    instructions.push(getComputePrice(gasFee));
  }
  if (estimateGas) {
    instructions.push(getComputeUnit(estimateGas));
  }

  const recentBlockHash = (await solanaProvider.getLatestBlockhash('finalized'))
    .blockhash;
  return new TransactionMessage({
    payerKey: fromAddressPubKey,
    recentBlockhash: recentBlockHash,
    instructions: [...instructions, ...transactions.instructions],
  });
};

// Compute unit price in micro-lamports. QuickNode forwards a transaction
// through its staked connection (SWQoS) only when it pays at least the
// `recommended` fee of qn_estimatePriorityFees; below that it takes the
// unstaked path, where leaders drop it under load. getRecentPrioritizationFees
// can't replace it: it returns each slot's MINIMUM landed fee, which is 0 on
// mainnet, so the old average always fell back to 5,000 (~2 lamports on a
// SOL transfer). The method needs the Priority Fee API add-on on the premium
// endpoint; free RPCs don't serve it.
export const PRIORITY_FEE_FALLBACK_MICRO_LAMPORTS = 100_000;
export const PRIORITY_FEE_MAX_MICRO_LAMPORTS = 2_000_000;
// Headroom for the market moving between the estimate and the send.
const PRIORITY_FEE_BUFFER_PERCENT = 110;

const fetchRecommendedPriorityFee = async () => {
  const rpcUrl = getPremiumRPCUrl('solana');
  if (!rpcUrl) {
    throw new Error('no premium solana rpc');
  }
  const response = await withRpcSessionFetch(customFetchWithTimeout)(rpcUrl, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'qn_estimatePriorityFees',
      params: {last_n_blocks: 100, api_version: 2},
    }),
  });
  const json = await response.json();
  const recommended = Number(json?.result?.recommended);
  if (!Number.isFinite(recommended) || recommended <= 0) {
    throw new Error(
      json?.error?.message || `unexpected response (HTTP ${response.status})`,
    );
  }
  return recommended;
};

export const getPriorityFee = async () => {
  let recommended;
  try {
    recommended = await fetchRecommendedPriorityFee();
  } catch (e) {
    console.warn('solana.priority_fee_fallback', e?.message);
    return PRIORITY_FEE_FALLBACK_MICRO_LAMPORTS;
  }
  // Capping below `recommended` would put the send back on the unstaked path
  // that drops it, so refuse instead. The message starts with "The" so the
  // estimate thunk shows it on the Transfer screen.
  if (recommended > PRIORITY_FEE_MAX_MICRO_LAMPORTS) {
    console.warn('solana.priority_fee_above_cap', recommended);
    throw new Error(
      `The Solana network is congested: a reliable send needs a priority fee of ${Math.ceil(
        recommended,
      )} micro-lamports per compute unit, above this wallet's limit of ${PRIORITY_FEE_MAX_MICRO_LAMPORTS}. Please try again in a few minutes.`,
    );
  }
  const fee = Math.ceil((recommended * PRIORITY_FEE_BUFFER_PERCENT) / 100);
  if (fee > PRIORITY_FEE_MAX_MICRO_LAMPORTS) {
    // Only the buffer is trimmed; the fee still meets `recommended`.
    console.warn('solana.priority_fee_capped', fee);
    return PRIORITY_FEE_MAX_MICRO_LAMPORTS;
  }
  return fee;
};

// For the test run of an estimate only: with the whole balance as the amount
// nothing would be left for its fee. A payment that is signed is never cut.
const getDeductedAmountForFees = (amount, isEstimate) => {
  const bnAmount = BigInt(convertToSmallAmount(amount?.toString(), 9));
  let finalAmount = bnAmount;
  if (isEstimate) {
    finalAmount = finalAmount - defaultDeductionAmount;
    if (finalAmount < 0) {
      finalAmount = bnAmount;
    }
  }
  return finalAmount;
};
