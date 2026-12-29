import BigNumber from 'bignumber.js';
import {Client, hashes} from 'xrpl';
import {sign, deriveAddress} from 'ripple-keypairs';
import {encodeForSigning} from 'ripple-binary-codec';
import {ec as EC, eddsa as EDDSA} from 'elliptic';
import {getRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {
  convertToSmallAmount,
  getExplorerTxUrl,
  validateNumber,
} from 'dok-wallet-blockchain-networks/helper';
import {getAmountAfterFee} from 'dok-wallet-blockchain-networks/helper/availableAmount';
import {createSignedSendCache} from 'dok-wallet-blockchain-networks/helper/signedSendCache';
import {
  alreadySentError,
  broadcastStep,
  markMaybeSent,
  NOT_SENT_TITLE,
  notSentError,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {
  parseXrpDestinationTag,
  XRP_TAG_ERROR,
} from 'dok-wallet-blockchain-networks/helper/xrpTag';
import {
  getXrplNetworkIdReason,
  getXrplOtherAccountReason,
  getXrplOtherKeyReason,
  getXrplInexactValueReason,
  getXrplTakeoverReason,
  getXrplUnreadableTypeReason,
  readXrplRequest,
  withoutUnknownFields,
  XRPL_NO_TRANSACTION_REASON,
} from 'dok-wallet-blockchain-networks/helper/xrplTxReview';

// WalletConnect: a transaction for another account or another network, one
// that hands over or switches off the account's key, or one whose type or
// values cannot be read, is never signed. Returns the tx JSON to sign (its type as a name,
// exactly as the review screen read it, and the wallet's own account).
const checkedTxJson = (request, walletAddress) => {
  const txJson = request.tx;
  if (!txJson?.TransactionType) {
    throw new Error(XRPL_NO_TRANSACTION_REASON);
  }
  const reason =
    getXrplUnreadableTypeReason(txJson) ||
    request.refusal ||
    getXrplOtherKeyReason(request, walletAddress) ||
    getXrplOtherAccountReason(txJson, walletAddress) ||
    getXrplNetworkIdReason(txJson) ||
    getXrplTakeoverReason(txJson) ||
    getXrplInexactValueReason(txJson);
  if (reason) {
    throw new Error(`${reason} It was not signed.`);
  }
  return {...withoutUnknownFields(txJson), Account: walletAddress};
};

// xrpl.js autofill adds a NetworkID when the node reports a network above
// 1024. The XRP Ledger never has one, so such a transaction is not signed.
const refuseOtherNetwork = prepared => {
  const reason = getXrplNetworkIdReason(prepared);
  if (reason) {
    throw notSentError(`${reason} It was not signed.`);
  }
  return prepared;
};

const signTx = (tx, publicKey, privateKey) => {
  const prepared = {...tx, SigningPubKey: publicKey};
  prepared.TxnSignature = sign(encodeForSigning(prepared), privateKey);
  return prepared;
};

// What a transaction became that the ledger included: an error when it failed.
const refuseFailed = result => {
  const code = xrplResultCode(result);
  if (typeof code === 'string' && code !== XRPL_SUCCESS) {
    throw new Error(
      `The XRP Ledger included this transaction but it failed (${code}).`,
    );
  }
};

// How long a site waits for the result of a transaction the wallet sent: a bit
// more than the 20 ledgers the library gives one. The last ledger a site sets
// itself can be hours away.
const SITE_WAIT_MS = 90000;
const LOOK_EVERY_MS = 2000;
// How many more ledgers are looked at after the network said that a
// transaction can no longer land: it can also be there already.
const LEDGERS_AFTER_REFUSAL = 5;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// A payment the wallet signs may land only within this many ledgers after
// the ledger it was signed at (its LastLedgerSequence).
const XRPL_LEDGER_WINDOW = 20;
// Ledgers close every 3 to 5 seconds. A stored payment counts as over only
// once the local clock, too, says its last ledger must have closed: 5 s per
// ledger plus a minute. A node cannot make it look over sooner.
const XRPL_SLOWEST_LEDGER_MS = 5000;
const XRPL_EXPIRY_MARGIN_MS = 60000;
const isLedgerWindowOverByClock = pending =>
  Date.now() >=
  pending.signedAt +
    (pending.tx.LastLedgerSequence - pending.ledgerAtSign + 1) *
      XRPL_SLOWEST_LEDGER_MS +
    XRPL_EXPIRY_MARGIN_MS;

const XRPL_SUCCESS = 'tesSUCCESS';

// The ledger's verdict on a transaction it included: only tesSUCCESS did
// what it says; a tec code means it was included, charged the fee and failed.
// A record without a result code is read as before (validated = done).
const xrplResultCode = record => record?.meta?.TransactionResult;
const isXrplSuccess = record =>
  !!record?.validated &&
  (xrplResultCode(record) ?? XRPL_SUCCESS) === XRPL_SUCCESS;

// The amount of a history row in drops: what arrived at its receiver. A
// partial payment succeeds with any part of its `DeliverMax`, so only the
// ledger's `delivered_amount` says what that was. Without the partial payment
// flag `DeliverMax` is exact. An amount in another token (an object) is no
// XRP. A failed payment shows what it tried to send.
const PARTIAL_PAYMENT_FLAG = 0x00020000;
const toDrops = amount =>
  typeof amount === 'string' && /^\d+$/.test(amount) ? amount : '0';
const xrplHistoryAmount = record => {
  const {DeliverMax, Destination, Flags} = record?.tx_json ?? {};
  if (!isXrplSuccess(record)) {
    return toDrops(DeliverMax);
  }
  if (!Destination) {
    return '0';
  }
  // eslint-disable-next-line no-bitwise
  const isPartial = (Number(Flags) & PARTIAL_PAYMENT_FLAG) !== 0;
  return toDrops(
    record?.meta?.delivered_amount ?? (isPartial ? null : DeliverMax),
  );
};

// What submitAndWait throws when the node turned the transaction down for
// good (a tem code), and when its last ledger closed without it.
const isXrplRefusal = e => /^Transaction failed, tem/.test(e?.message ?? '');
const xrplRefusalMessage = e =>
  `The XRP network refused this payment (${e.message
    .replace(/^Transaction failed, /, '')
    .replace(/\.$/, '')}). Nothing was sent.`;
const isXrplExpiry = e =>
  /greater than the transaction's LastLedgerSequence/.test(e?.message ?? '');

// What every account must keep, and more for each object it owns (a trust
// line, an offer, …), in XRP. The node reports both; these are used when an
// answer leaves them out.
const XRPL_BASE_RESERVE = 1;
const XRPL_OWNER_RESERVE = 0.2;
const getBaseReserve = info =>
  new BigNumber(info?.validated_ledger?.reserve_base_xrp ?? XRPL_BASE_RESERVE);
const getAccountReserve = (info, account) =>
  getBaseReserve(info).plus(
    new BigNumber(
      info?.validated_ledger?.reserve_inc_xrp ?? XRPL_OWNER_RESERVE,
    ).multipliedBy(Number(account?.OwnerCount) || 0),
  );

// The receiver set "a destination tag is needed": the ledger refuses a
// payment without one, and still charges the fee.
const REQUIRE_TAG_FLAG = 0x00020000;
const refuseMissingTag = (receiver, tag) => {
  // eslint-disable-next-line no-bitwise
  if (tag === null && (Number(receiver?.Flags) & REQUIRE_TAG_FLAG) !== 0) {
    throw Object.assign(
      new Error(
        'The receiving address needs a destination tag. Add the tag the receiver gave you, then try again.',
      ),
      {userTitle: 'This address needs a destination tag'},
    );
  }
};

// What the ledger puts in front of the bytes of a transaction, a payment
// channel claim, … before it checks a signature: three letters and a zero
// byte. A message that starts like that could be used as one of them.
const LEDGER_PREFIX = /^[A-Za-z]{3}\0/;

// Payments signed but not yet known to have landed or expired, by what they
// send. See helper/signedSendCache.
const pendingPayments = createSignedSendCache();

function hexToBytes(hex) {
  const bytes = [];
  for (let i = 0; i < hex.length; i += 2) {
    bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  return bytes;
}

function bytesToHex(bytes) {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

function derivePublicKey(privateKey) {
  const keyUpper = privateKey.toUpperCase();
  // Only 33 bytes that start with ED are an ed25519 key, as ripple-keypairs
  // reads it. The phone's keys are the plain 32 bytes, and 1 of 256 of those
  // starts with ED too.
  if (keyUpper.length === 66 && keyUpper.startsWith('ED')) {
    const ed = new EDDSA('ed25519');
    return (
      'ED' +
      bytesToHex(ed.keyFromSecret(hexToBytes(keyUpper.slice(2))).pubBytes())
    );
  }
  const secp = new EC('secp256k1');
  const rawPrivKey = keyUpper.startsWith('00') ? keyUpper.slice(2) : keyUpper;
  return bytesToHex(
    secp.keyFromPrivate(rawPrivKey, 'hex').getPublic().encodeCompressed(),
  );
}

let sharedClient = null; // {url, client}

// RippleChain() runs for every balance/history/fee/send call. One xrpl Client
// (one websocket, one heartbeat) per RPC URL is shared by all of them; a new
// URL (RPC list refresh, sandbox flip) replaces it and closes the old one.
const getRippleClient = () => {
  const url = getRPCUrl('ripple');
  if (sharedClient?.url === url) {
    return sharedClient.client;
  }
  const previous = sharedClient?.client;
  const client = new Client(url);
  // xrpl re-emits websocket failures as 'error' events; with no listener the
  // EventEmitter throws "Unhandled error". Requests still reject on their own.
  client.on('error', (errorCode, errorMessage) => {
    console.warn(`ripple client error: ${errorCode} ${errorMessage}`);
  });
  sharedClient = {url, client};
  previous?.disconnect().catch(() => {});
  return client;
};

// The form of the answer the history reads (tx_json, hash, close_time_iso).
// Named in each request, because web's xrpl library asks for the old one.
const HISTORY_API_VERSION = 2;

export const RippleChain = () => {
  let rippleProvider;
  try {
    rippleProvider = getRippleClient();
  } catch (e) {
    console.error(`error creating RippleChain ${e}`);
    throw e;
  }
  // The account as the last closed ledger has it, or null when the ledger
  // itself says that there is none. Without an answer it throws: the form
  // would ask for the amount a new account needs.
  const isNoSuchAccount = e =>
    e?.data?.error === 'actNotFound' ||
    /account not found/i.test(e?.message ?? '');
  const getAccount = async address => {
    try {
      const resp = await rippleProvider.request({
        command: 'account_info',
        account: address,
        ledger_index: 'validated',
      });
      const account = resp?.result?.account_data;
      if (!account) {
        throw new Error('The answer of the node has no account data');
      }
      return account;
    } catch (e) {
      if (isNoSuchAccount(e)) {
        return null;
      }
      throw e;
    }
  };
  const getServerInfo = async () =>
    (await rippleProvider.request({command: 'server_info'}))?.result?.info;
  // The transaction with this hash if the ledger has included it, else null.
  // Any other failure (the node cannot be asked) is thrown: without an
  // answer nothing new may be signed.
  const findValidatedTransaction = async hash => {
    try {
      const found = await rippleProvider.request({
        command: 'tx',
        transaction: hash,
        binary: false,
      });
      return found?.result?.validated ? found : null;
    } catch (e) {
      if (
        e?.data?.error === 'txnNotFound' ||
        /txnNotFound|not found/i.test(e?.message || '')
      ) {
        return null;
      }
      throw e;
    }
  };
  // submitAndWait gives up once the last ledger has closed, without looking
  // for the payment in it: look once more before that counts as not sent.
  const submitPayment = async ({tx, hash}) => {
    try {
      return await rippleProvider.submitAndWait(tx);
    } catch (e) {
      const landed = isXrplExpiry(e) && (await findValidatedTransaction(hash));
      if (landed) {
        return landed;
      }
      throw e;
    }
  };
  // Fills in what is missing, never what is there. With a ticket the network
  // wants the sequence 0: the library would take the number of the account.
  const fillIn = async tx =>
    refuseOtherNetwork(
      await rippleProvider.autofill(
        (tx.TicketSequence ?? null) !== null && (tx.Sequence ?? null) === null
          ? {...tx, Sequence: 0}
          : tx,
      ),
    );
  // The ledger first: a transaction that lands in between is found. {} when
  // the node has no answer: it is asked again.
  const lookFor = async hash => {
    try {
      const ledger = await rippleProvider.getLedgerIndex();
      return {ledger, found: await findValidatedTransaction(hash)};
    } catch (e) {
      console.warn('XRP: no answer about a transaction:', e?.message);
      return {};
    }
  };
  // Sends a transaction of a site and looks for it, at most SITE_WAIT_MS.
  // Returns its record, or null when nobody could say what became of it.
  const submitAndLook = async ({tx, hash}) => {
    const {result} = await rippleProvider.submit(tx);
    const code = result?.engine_result;
    const refusal = xrplRefusalMessage({
      message: `${code}: ${result?.engine_result_message}`,
    });
    if (/^tem/.test(code)) {
      throw notSentError(refusal);
    }
    const isTooLate = /^tef/.test(code);
    const lastLedger = Math.min(
      Number(tx.LastLedgerSequence),
      isTooLate && result.validated_ledger_index
        ? result.validated_ledger_index + LEDGERS_AFTER_REFUSAL
        : Infinity,
    );
    const end = Date.now() + SITE_WAIT_MS;
    while (Date.now() < end) {
      await sleep(LOOK_EVERY_MS);
      const {ledger, found} = await lookFor(hash);
      if (found) {
        return found;
      }
      if (ledger > lastLedger) {
        throw notSentError(
          isTooLate
            ? refusal
            : 'The XRP network did not take this transaction in time. Nothing was sent.',
        );
      }
    }
    return null;
  };
  // Signs a request in the standard form and, when it says so, sends it. The
  // site compares the answer with what it asked for, so nothing it set is
  // changed, its last ledger included.
  const answerStandardRequest = async ({
    request,
    tx,
    publicKey,
    privateKey,
    onPending,
  }) => {
    const lastLedger = tx.LastLedgerSequence ?? null;
    if (
      lastLedger !== null &&
      (await rippleProvider.getLedgerIndex()) >= Number(lastLedger)
    ) {
      throw notSentError(
        'The time the site gave this transaction is over. Ask the site to send it again. It was not signed.',
      );
    }
    const signed = signTx(
      request.autofill ? await fillIn(tx) : tx,
      publicKey,
      privateKey,
    );
    const hash = hashes.hashSignedTx(signed);
    if (request.isSent) {
      const found = await broadcastStep(
        () => submitAndLook({tx: signed, hash}),
        e => e?.userTitle === NOT_SENT_TITLE,
        hash,
      );
      if (found) {
        refuseFailed(found.result);
      } else {
        onPending?.();
      }
    }
    return {tx_json: {...signed, hash}};
  };
  return {
    isValidAddress: ({address}) => {
      return !(
        /^r[rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz]{27,35}$/.test(
          address,
        ) === false
      );
    },
    getBalance: async ({address}) => {
      try {
        await rippleProvider.connect();
        // In drops. No account: nobody has paid to this address yet.
        return (await getAccount(address))?.Balance ?? '0';
      } catch (e) {
        console.error('error in get balance from ripple', e);
        throw e;
      }
    },
    // The part of the balance the account cannot send, in XRP.
    getMinimumBalance: async ({address}) => {
      await rippleProvider.connect();
      const [info, account] = await Promise.all([
        getServerInfo(),
        getAccount(address),
      ]);
      return account ? getAccountReserve(info, account).toString() : '0';
    },
    getEstimateFee: async ({fromAddress, toAddress, amount, memo}) => {
      try {
        await rippleProvider.connect();
        const [info, sender, receiver] = await Promise.all([
          getServerInfo(),
          fromAddress ? getAccount(fromAddress) : null,
          getAccount(toAddress),
        ]);
        const loadFactor = info?.load_factor || 1;
        const baseFee = info?.validated_ledger?.base_fee_xrp || 0.00001;
        const finalAmount = new BigNumber(baseFee).multipliedBy(loadFactor);
        const reserve = getAccountReserve(info, sender);
        const spendable = sender
          ? BigNumber.max(
              new BigNumber(sender.Balance).shiftedBy(-6).minus(reserve),
              0,
            )
          : null;
        const newAccountMinimum = getBaseReserve(info);
        const sent = getAmountAfterFee({amount, spendable, fee: finalAmount});
        if (!receiver && sent.lt(newAccountMinimum)) {
          throw Error(
            `The account does not exist on the ripple so transaction must be greater than or equal to ${newAccountMinimum} XRP${
              sent.lt(amount)
                ? `. This account can send ${sent.toFixed()} XRP.`
                : ''
            }`,
          );
        }
        refuseMissingTag(receiver, parseXrpDestinationTag(memo));
        return {
          fee: finalAmount?.toString(),
          gasFee: finalAmount?.toString(),
          ...(sender && {
            minimumBalance: reserve.toString(),
            spendableBalance: spendable.toFixed(),
          }),
        };
      } catch (e) {
        console.error('Error in gas fee for ripple', e);
        throw e;
      }
    },
    getTransactions: async ({address}) => {
      try {
        await rippleProvider.connect();
        const data = await rippleProvider.request({
          command: 'account_tx',
          api_version: HISTORY_API_VERSION,
          account: address,
          ledger_index_min: -1,
          ledger_index_max: -1,
          binary: false,
          limit: 20,
          forward: false,
        });
        if (Array.isArray(data?.result?.transactions)) {
          return data?.result?.transactions.map(item => {
            const tx = item;
            const txHash = tx?.hash;
            return {
              amount: xrplHistoryAmount(tx),
              link: txHash,
              url: getExplorerTxUrl('ripple', txHash),
              status: isXrplSuccess(item) ? 'SUCCESS' : 'FAIL',
              date: new Date(tx?.close_time_iso), //new Date(transaction.raw_data.timestamp),
              from: tx?.tx_json?.Account,
              to: tx?.tx_json?.Destination,
              totalCourse: '0$',
              transactionType: 'regular',
              blockNumber: item?.ledger_index,
            };
          });
        }
        throw new Error('The history could not be read');
      } catch (e) {
        if (isNoSuchAccount(e)) {
          return [];
        }
        console.error(`error getting transactions for ripple ${e}`);
        throw e;
      }
    },
    getTransaction: async ({txHash}) => {
      try {
        await rippleProvider.connect();
        const [data, ledgerData] = await Promise.all([
          rippleProvider.request({
            command: 'tx',
            api_version: HISTORY_API_VERSION,
            transaction: txHash,
            binary: false,
          }),
          rippleProvider.request({command: 'ledger_current'}).catch(() => null),
        ]);
        const tx = data?.result;
        // A node also answers for a payment that still waits for its ledger.
        // Not in one yet is not failed.
        if (!tx?.validated) {
          return {data: null};
        }
        const blockNumber = tx.ledger_index ?? null;
        const currentLedger = ledgerData?.result?.ledger_current_index ?? null;
        const confirmations =
          blockNumber !== null && currentLedger !== null
            ? currentLedger - blockNumber
            : null;
        return {
          data: {
            amount: xrplHistoryAmount(tx),
            link: txHash,
            url: getExplorerTxUrl('ripple', txHash),
            status: isXrplSuccess(tx) ? 'SUCCESS' : 'FAIL',
            date: new Date(tx?.close_time_iso),
            from: tx?.tx_json?.Account,
            to: tx?.tx_json?.Destination,
            totalCourse: '0$',
            blockNumber,
            confirmations,
          },
        };
      } catch (e) {
        console.error(`error getting transaction for ripple ${e}`);
        return {data: null};
      }
    },
    // `onPending`: a request in the standard form was sent, and nobody could
    // say yet what became of it.
    signRawTransaction: async ({payload, privateKey, onPending}) => {
      try {
        const request = readXrplRequest(payload?.signTypeData);
        const publicKey = derivePublicKey(privateKey);
        const tx = checkedTxJson(request, deriveAddress(publicKey));
        await rippleProvider.connect();
        if (request.isStandard) {
          return await answerStandardRequest({
            request,
            tx,
            publicKey,
            privateKey,
            onPending,
          });
        }
        // Drop any LastLedgerSequence the dApp pre-computed — by the time
        // the user reviews and approves in the WC modal it may already
        // have expired, so let autofill recompute it fresh relative to now.
        delete tx.LastLedgerSequence;
        return signTx(await fillIn(tx), publicKey, privateKey);
      } catch (e) {
        console.error('Error in ripple signTransaction', e);
        throw e;
      }
    },
    sendRawTransaction: async ({payload, privateKey}) => {
      try {
        const request = readXrplRequest(
          payload?.signTypeData,
          'xrpl_submitTransaction',
        );
        const publicKey = derivePublicKey(privateKey);
        const tx = checkedTxJson(request, deriveAddress(publicKey));
        await rippleProvider.connect();
        delete tx.LastLedgerSequence;
        const prepared = signTx(await fillIn(tx), publicKey, privateKey);
        const hash = hashes.hashSignedTx(prepared);
        const result = await broadcastStep(
          () => submitPayment({tx: prepared, hash}),
          e => isXrplRefusal(e) || isXrplExpiry(e),
          hash,
        );
        refuseFailed(result?.result);
        return {hash: result?.result?.hash ?? result?.hash};
      } catch (e) {
        console.error('Error in ripple signAndSubmitTransaction', e);
        throw e;
      }
    },
    signMessage: ({signTypeData: message, privateKey}) => {
      try {
        if (typeof message !== 'string' || !message) {
          throw new Error('Invalid or missing message in XRPL signing request');
        }
        if (LEDGER_PREFIX.test(message)) {
          throw new Error(
            'This message could be used as a transaction. It was not signed.',
          );
        }
        // eslint-disable-next-line no-undef
        const messageHex = Buffer.from(message, 'utf8')
          .toString('hex')
          .toUpperCase();
        return sign(messageHex, privateKey);
      } catch (e) {
        console.error('Error in ripple signMessage', e);
        throw e;
      }
    },
    send: async ({to, from, amount, privateKey, publicKey, gasFee, memo}) => {
      // A memo that is not a destination tag is refused, never dropped: the
      // payment would reach the address without saying whose deposit it is.
      const tag = parseXrpDestinationTag(memo);
      if (tag === undefined) {
        throw Object.assign(new Error(XRP_TAG_ERROR), {
          userTitle: 'Invalid destination tag',
        });
      }
      const key = pendingPayments.keyOf([from, to, amount, tag]);
      // An earlier attempt at this payment that ended without an answer:
      // it may have landed, may still land, or can no longer land.
      let pending = pendingPayments.get(key);
      try {
        await rippleProvider.connect();
        if (pending) {
          // Read before the lookup: a payment that gets into its last ledger
          // in between is then found, never signed a second time. A ledger
          // that cannot be read matters only when it is not found either.
          let isPastLastLedger = false;
          let ledgerError = null;
          if (isLedgerWindowOverByClock(pending)) {
            try {
              isPastLastLedger =
                (await rippleProvider.getLedgerIndex()) >
                pending.tx.LastLedgerSequence;
            } catch (e) {
              ledgerError = e;
            }
          }
          const landed = await findValidatedTransaction(pending.hash);
          if (landed && xrplResultCode(landed.result) === XRPL_SUCCESS) {
            pendingPayments.delete(key, pending);
            throw alreadySentError(pending.hash);
          }
          // It failed on the ledger, or it is past its last ledger by the
          // node and by the clock: it can never be included any more.
          if (landed || isPastLastLedger) {
            pendingPayments.delete(key, pending);
            pending = undefined;
          } else if (ledgerError) {
            throw ledgerError;
          }
        }
        if (!pending) {
          if (tag === null) {
            refuseMissingTag(await getAccount(to), tag);
          }
          const ledgerAtSign = await rippleProvider.getLedgerIndex();
          const transaction = {
            TransactionType: 'Payment',
            Account: from,
            Fee: convertToSmallAmount(gasFee, 6).toString(),
            Amount: convertToSmallAmount(amount, 6).toString(),
            Destination: to,
            LastLedgerSequence: ledgerAtSign + XRPL_LEDGER_WINDOW,
          };
          if (tag !== null) {
            transaction.DestinationTag = tag;
          }
          const preparedTransaction = refuseOtherNetwork(
            await rippleProvider.autofill(transaction),
          );
          preparedTransaction.SigningPubKey = publicKey;
          preparedTransaction.TxnSignature = sign(
            encodeForSigning(preparedTransaction),
            privateKey,
          );
          // Signed once. Every attempt from here on submits these bytes.
          pending = pendingPayments.keep(key, {
            tx: preparedTransaction,
            hash: hashes.hashSignedTx(preparedTransaction),
            signedAt: Date.now(),
            ledgerAtSign,
          });
        }
        const result = await submitPayment(pending);
        pendingPayments.delete(key, pending);
        return result;
      } catch (e) {
        console.error('Error in send ripple transaction', e);
        // A refusal written for the user (nothing was signed) reaches them.
        if (e?.userTitle) {
          throw e;
        }
        // Turned down for good: the user reads why, and the next press signs a
        // new payment.
        if (isXrplRefusal(e)) {
          pendingPayments.delete(key, pending);
          throw notSentError(xrplRefusalMessage(e));
        }
        // Signed, now or by an earlier press, and not known to be out: the
        // ledger may have the payment.
        if (pending && !isXrplExpiry(e)) {
          throw markMaybeSent(e, pending.hash);
        }
      }
    },
    // The send above waits until the ledger has included the transaction, so
    // what is left to say is whether it succeeded there.
    waitForConfirmation: async ({transaction} = {}) => {
      const code = xrplResultCode(transaction?.result);
      if (typeof code === 'string' && code !== XRPL_SUCCESS) {
        return {status: 'failed', hash: transaction?.result?.hash};
      }
      return true;
    },
  };
};
