import 'tweetnacl';
import * as StellarSdk from '@stellar/stellar-sdk';
import {Memo, StrKey} from '@stellar/stellar-sdk';
import {config} from 'dok-wallet-blockchain-networks/config/config';
import BigNumber from 'bignumber.js';
import StellarHDWallet from 'stellar-hd-wallet';
import axios from 'axios';
import qs from 'qs';
import {sha256} from 'js-sha256';
import {getRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {
  getExplorerTxUrl,
  isValidStringWithValue,
} from 'dok-wallet-blockchain-networks/helper';
import {getStellarTakeoverReason} from 'dok-wallet-blockchain-networks/helper/stellarTxReview';
import {getAmountAfterFee} from 'dok-wallet-blockchain-networks/helper/availableAmount';
import {
  groupOwnTransfers,
  sumOwnTransfers,
} from 'dok-wallet-blockchain-networks/helper/ownTransfers';
import {feeAboveShownError} from 'dok-wallet-blockchain-networks/helper/shownFee';
import {createSignedSendCache} from 'dok-wallet-blockchain-networks/helper/signedSendCache';
import {
  alreadySentError,
  broadcastStep,
  isMaybeSent,
  markMaybeSent,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {isAllZero} from 'dok-wallet-blockchain-networks/helper/zeroAddress';

// A payment is valid for this long after it is built (its time bound).
const SEND_TIMEOUT_SECONDS = 30;
// After the time bound has passed, Horizon may still be a few ledgers behind
// in reporting a transaction that made it in at the last moment. Only after
// this margin is "not found" taken to mean "never landed".
const SEND_LOOKUP_MARGIN_SECONDS = 30;
// Payments signed but not yet known to have landed or expired, by what they
// send. See helper/signedSendCache.
const pendingPayments = createSignedSendCache();

// The Horizon record of a transaction, or null when Horizon has none. Any
// other failure is thrown: without an answer nothing new may be signed.
const findSubmittedTransaction = async hash => {
  try {
    const resp = await axios.get(
      `${getRPCUrl('stellar')}/transactions/${hash}`,
    );
    return resp?.data ?? null;
  } catch (e) {
    if (e?.response?.status === 404) {
      return null;
    }
    throw e;
  }
};

// Horizon answers 400 when the ledger did not take the payment. A used
// sequence number is the exception: this payment's own earlier copy may have
// used it.
const isHorizonRefusal = e =>
  e?.response?.status === 400 &&
  e.response.data?.extras?.result_codes?.transaction !== 'tx_bad_seq';

// The most a payment offers for its operation, in stroops. The network takes
// only what the ledger needs, so an offer above that costs nothing, and one
// below it is refused while the network is busy. What 95 % of the payments of
// the last ledgers were charged is enough; never more than 0.1 XLM.
const MAX_FEE_OFFER_STROOPS = 1000000;
const readFeeOffer = async server => {
  const stats = await server.feeStats();
  const base = Number(stats?.last_ledger_base_fee) || 100;
  const charged = Number(stats?.fee_charged?.p95) || 0;
  return Math.max(base, Math.min(charged, MAX_FEE_OFFER_STROOPS));
};

// The account, or null when Horizon itself says that there is none.
const isNoSuchAccount = e =>
  e?.name === 'NotFoundError' || e?.response?.status === 404;
const loadAccountOrNull = async (server, address) => {
  try {
    return await server.loadAccount(address);
  } catch (e) {
    if (isNoSuchAccount(e)) {
      return null;
    }
    throw e;
  }
};

// SEP-29: an account that needs a memo on every payment (an exchange's shared
// deposit account, for example) says so in its data entry
// config.memo_required = "1" (base64 "MQ=="). A payment without a memo to it
// would arrive without saying whose deposit it is, so it is refused. An
// account Horizon does not know yet has no such entry; any other failure to
// read the account is thrown.
const MEMO_REQUIRED_VALUE = 'MQ==';
const refuseMissingMemo = (account, memo) => {
  if (isValidStringWithValue(memo)) {
    return;
  }
  if (account?.data_attr?.['config.memo_required'] === MEMO_REQUIRED_VALUE) {
    throw Object.assign(
      new Error(
        'The receiving address needs a memo. Add the memo the receiver gave you, then try again.',
      ),
      {userTitle: 'This address needs a memo'},
    );
  }
};

// An account must keep two base reserves, and one more for each object it owns
// or pays for (a trust line, an offer, a signer, …). What its open offers sell
// cannot be sent either. In XLM.
const USUAL_BASE_RESERVE = 0.5;
const readBaseReserve = async server => {
  const ledgers = await server
    .ledgers()
    .order('desc')
    .limit(1)
    .call()
    .catch(() => null);
  const stroops = Number(ledgers?.records?.[0]?.base_reserve_in_stroops);
  return stroops > 0 ? stroops / 10000000 : USUAL_BASE_RESERVE;
};
const getNativeBalance = account =>
  account?.balances?.find(item => item.asset_type === 'native');
const getAccountMinimum = (account, baseReserve) =>
  new BigNumber(2)
    .plus(account?.subentry_count || 0)
    .plus(account?.num_sponsoring || 0)
    .minus(account?.num_sponsored || 0)
    .multipliedBy(baseReserve)
    .plus(getNativeBalance(account)?.selling_liabilities || 0);

// The fee of a payment is a bid: the network takes at most this. So the one
// the user confirmed is signed, never one that is asked again. In stroops.
const readShownFee = transactionFee => {
  const fee = new BigNumber(transactionFee).multipliedBy(10000000);
  if (!fee.isInteger() || !fee.gt(0)) {
    throw feeAboveShownError();
  }
  return fee.toFixed();
};

// WalletConnect: a transaction that changes who can sign for the account is
// never signed.
const refuseStellarTakeover = transaction => {
  const reason = getStellarTakeoverReason(transaction);
  if (reason) {
    throw new Error(`${reason} It was not signed.`);
  }
};

const toStroops = amount =>
  new BigNumber(amount).multipliedBy(10000000).toFixed();

// The most operations Horizon gives at once; a transaction has at most 100.
const LIST_ROWS = 200;

// These do not say their amount: it is in what they did to the account.
const isWithoutAmount = ({type, transaction_successful}) =>
  transaction_successful &&
  (type === 'account_merge' || type === 'claim_claimable_balance');

const EFFECT_PAGES = 5;

const operationIdOf = effect => `${BigInt(effect.id.split('-')[0])}`;

// Horizon's effects as {id of the operation: XLM it moved for this address}.
const readXlmEffects = (effects, address) =>
  Object.fromEntries(
    effects
      .filter(
        ({type, account, asset_type}) =>
          ['account_credited', 'account_debited'].includes(type) &&
          account === address &&
          asset_type === 'native',
      )
      .map(effect => [operationIdOf(effect), effect.amount]),
  );

// The XLM an operation moves for this address, as [{from, to, amount}]; other
// assets of Stellar are left out. A payment that is changed on the way can cost
// XLM and pay out something else, or the other way round.
const readXlmPayment = (operation, address, xlmEffects) => {
  const {from, to} = operation;
  switch (operation.type) {
    case 'account_merge':
    case 'claim_claimable_balance': {
      const amount = xlmEffects[operation.id];
      return amount
        ? [
            {
              from: operation.into ? operation.source_account : null,
              to: operation.into ?? operation.claimant,
              amount,
            },
          ]
        : [];
    }
    // Put aside for others; it is theirs only once they claim it.
    case 'create_claimable_balance':
      return operation.asset === 'native' &&
        operation.source_account === address
        ? [
            {
              from: address,
              to:
                operation.claimants?.find(
                  ({destination}) => destination !== address,
                )?.destination ?? null,
              amount: operation.amount,
            },
          ]
        : [];
    case 'create_account':
      return [
        {
          from: operation.funder || operation.source_account,
          to: operation.account,
          amount: operation.starting_balance,
        },
      ];
    case 'payment':
      return operation.asset_type === 'native'
        ? [{from, to, amount: operation.amount}]
        : [];
    case 'path_payment_strict_send':
    case 'path_payment_strict_receive':
      return [
        operation.asset_type === 'native' &&
          to === address && {
            from: from === address ? null : from,
            to,
            amount: operation.amount,
          },
        operation.source_asset_type === 'native' &&
          from === address && {
            from,
            to: to === address ? null : to,
            amount: operation.source_amount,
          },
      ].filter(Boolean);
    case 'invoke_host_function':
      return (operation.asset_balance_changes ?? []).filter(
        change => change.asset_type === 'native',
      );
    default:
      return [];
  }
};

const isZeroAddress = ({address}) =>
  isAllZero(StrKey.decodeEd25519PublicKey(address));

export const StellarChain = () => {
  let stellarProvider;
  try {
    stellarProvider = new StellarSdk.Horizon.Server(getRPCUrl('stellar'));
  } catch (e) {
    console.error(`error creating StellarChain ${e}`);
    throw e;
  }
  // An operation has several effects, so one answer can end before the last of
  // `operations`. Without an answer only these payments are missing.
  const loadXlmEffects = async (operations, address, narrow) => {
    const missing = new Set(
      operations.filter(isWithoutAmount).map(({id}) => id),
    );
    const effects = [];
    let next = () => narrow(stellarProvider.effects()).limit(LIST_ROWS).call();
    try {
      for (let page = 0; missing.size && page < EFFECT_PAGES; page++) {
        const answer = await next();
        const ids = answer.records.map(operationIdOf);
        effects.push(...answer.records);
        if (ids.length < LIST_ROWS) {
          break;
        }
        // The last one can go on in the next answer.
        const last = ids[ids.length - 1];
        ids.filter(id => id !== last).forEach(id => missing.delete(id));
        next = answer.next;
      }
    } catch (e) {
      console.warn('Could not read the Stellar effects', e?.message);
    }
    return readXlmEffects(effects, address);
  };
  return {
    isValidAddress: ({address}) => {
      return (
        StrKey.isValidEd25519PublicKey(address) && !isZeroAddress({address})
      );
    },
    isZeroAddress,
    isValidPrivateKey: ({privateKey}) => {
      try {
        return StrKey.isValidEd25519SecretSeed(privateKey);
      } catch (e) {
        return false;
      }
    },
    createStellarWallet: ({mnemonic}) => {
      const wallet = StellarHDWallet.fromMnemonic(mnemonic);
      return {
        address: wallet.getPublicKey(0),
        privateKey: wallet.getSecret(0),
      };
    },
    createWalletByPrivateKey: ({privateKey}) => {
      const wallet = StellarSdk.Keypair.fromSecret(privateKey);
      return {
        address: wallet.publicKey(),
        privateKey: privateKey,
      };
    },
    personalSign: ({signTypeData, privateKey}) => {
      try {
        const xdr = signTypeData;
        if (!xdr || typeof xdr !== 'string') {
          throw new Error('Invalid or missing Stellar XDR in signing request');
        }
        const keypair = StellarSdk.Keypair.fromSecret(privateKey);
        const transaction = StellarSdk.TransactionBuilder.fromXDR(
          xdr,
          config.STELLAR_NETWORK,
        );
        refuseStellarTakeover(transaction);
        transaction.sign(keypair);
        return {signedXDR: transaction.toEnvelope().toXDR('base64')};
      } catch (e) {
        console.error('Error in stellar signXDR', e);
        throw e;
      }
    },
    // SEP-0053: signature = ed25519_sign(SHA256("Stellar Signed Message:\n" + message))
    signMessage: ({signTypeData, privateKey}) => {
      try {
        const message = signTypeData;
        if (!message || typeof message !== 'string') {
          throw new Error(
            'Invalid or missing message in Stellar signing request',
          );
        }
        const keypair = StellarSdk.Keypair.fromSecret(privateKey);
        const prefix = 'Stellar Signed Message:\n';
        // eslint-disable-next-line no-undef
        const prefixBuffer = Buffer.from(prefix, 'utf8');
        // eslint-disable-next-line no-undef
        const messageBuffer = Buffer.from(message, 'utf8');
        // eslint-disable-next-line no-undef
        const payload = Buffer.concat([prefixBuffer, messageBuffer]);
        // eslint-disable-next-line no-undef
        const hash = Buffer.from(sha256.array(payload));
        const signature = keypair.sign(hash);
        return {
          signature: signature.toString('base64'),
          signerAddress: keypair.publicKey(),
        };
      } catch (e) {
        console.error('Error in stellar signMessage', e);
        throw e;
      }
    },
    sendRawTransaction: async ({signTypeData, privateKey}) => {
      try {
        const payload = signTypeData;
        if (!payload || typeof payload !== 'string') {
          throw new Error('Invalid or missing Stellar XDR in signing request');
        }
        const keypair = StellarSdk.Keypair.fromSecret(privateKey);
        const transaction = StellarSdk.TransactionBuilder.fromXDR(
          payload,
          config.STELLAR_NETWORK,
        );
        refuseStellarTakeover(transaction);
        transaction.sign(keypair);
        // It looks the receivers up, so it comes before the broadcast step: a
        // failure here means that nothing was sent.
        await stellarProvider.checkMemoRequired(transaction);
        // Submitted once: a 400 always means that the ledger did not take it.
        await broadcastStep(
          () =>
            stellarProvider.submitTransaction(transaction, {
              skipMemoRequiredCheck: true,
            }),
          e => e?.response?.status === 400,
          transaction.hash().toString('hex'),
        );
        return {status: 'success'};
      } catch (e) {
        const resultCodes = e?.response?.data?.extras?.result_codes;
        console.error('Error in stellar signAndSubmitXDR', resultCodes ?? e);
        if (resultCodes && !isMaybeSent(e)) {
          throw new Error(
            `Stellar transaction rejected: ${JSON.stringify(resultCodes)}`,
          );
        }
        throw e;
      }
    },
    getBalance: async ({address}) => {
      try {
        const account = await loadAccountOrNull(stellarProvider, address);
        const nativeBalance = account?.balances.find(
          item => item.asset_type === 'native',
        )?.balance;
        if (!nativeBalance) {
          return '0';
        }
        return new BigNumber(nativeBalance)
          .multipliedBy(new BigNumber(10000000))
          .toString();
      } catch (e) {
        console.error('error in get balance from stellar', e);
        throw e;
      }
    },
    getEstimateFeeForToken: async ({toAddress, contractAddress, symbol}) => {
      try {
        const receiver = await stellarProvider.loadAccount(toAddress);
        const fee = await readFeeOffer(stellarProvider);
        const balances = receiver.balances;
        const assetData = balances.find(
          item =>
            item.asset_issuer === contractAddress && item.asset_code === symbol,
        );
        if (assetData && assetData?.is_authorized === false) {
          throw Error('You are not authorized');
        }
        const finalFee = assetData
          ? new BigNumber(fee).dividedBy(10000000).toString()
          : new BigNumber(fee).multipliedBy(2).dividedBy(10000000).toString();
        return {
          fee: finalFee,
        };
      } catch (e) {
        console.error('error in get token fees for stellar', e);
        throw e;
      }
    },
    // The part of the balance the account cannot send, in XLM.
    getMinimumBalance: async ({address}) => {
      const [account, baseReserve] = await Promise.all([
        loadAccountOrNull(stellarProvider, address),
        readBaseReserve(stellarProvider),
      ]);
      return account ? getAccountMinimum(account, baseReserve).toString() : '0';
    },
    getEstimateFee: async ({fromAddress, toAddress, amount, memo} = {}) => {
      try {
        const [fee, baseReserve, sender, receiver] = await Promise.all([
          readFeeOffer(stellarProvider),
          readBaseReserve(stellarProvider),
          fromAddress ? loadAccountOrNull(stellarProvider, fromAddress) : null,
          toAddress ? loadAccountOrNull(stellarProvider, toAddress) : null,
        ]);
        refuseMissingMemo(receiver, memo);
        const feeInXlm = new BigNumber(fee).dividedBy(10000000);
        const minimumBalance = getAccountMinimum(sender, baseReserve);
        const spendable = sender
          ? BigNumber.max(
              new BigNumber(getNativeBalance(sender)?.balance || 0).minus(
                minimumBalance,
              ),
              0,
            )
          : null;
        const newAccountMinimum = new BigNumber(baseReserve).multipliedBy(2);
        const sent = getAmountAfterFee({amount, spendable, fee: feeInXlm});
        if (toAddress && !receiver && sent.lt(newAccountMinimum)) {
          throw new Error(
            `The receiving address is not active yet: the first payment to it must be at least ${newAccountMinimum} XLM.${
              sent.lt(amount)
                ? ` This account can send ${sent.toFixed()} XLM.`
                : ''
            }`,
          );
        }
        return {
          fee: feeInXlm.toString(),
          ...(sender && {
            minimumBalance: minimumBalance.toString(),
            spendableBalance: spendable.toFixed(),
          }),
        };
      } catch (e) {
        console.error('Error in gas fee for stellar', e);
        throw e;
      }
    },
    getTransactions: async ({address}) => {
      try {
        // Only what concerns this account, however many others the same
        // transaction pays, with the transaction each belongs to.
        const {records} = await stellarProvider
          .operations()
          .forAccount(address)
          .includeFailed(true)
          .join('transactions')
          .order('desc')
          .limit(LIST_ROWS)
          .call();
        const xlmEffects = await loadXlmEffects(records, address, effects =>
          effects.forAccount(address).order('desc'),
        );
        return groupOwnTransfers(records, {
          address,
          keyOf: operation => operation.transaction_hash,
          partsOf: operation => readXlmPayment(operation, address, xlmEffects),
          cutAt: records[LIST_ROWS - 1],
        })
          .slice(0, 20)
          .map(({item, from, to, amount}) => ({
            amount: toStroops(amount),
            link: item.transaction_hash,
            url: getExplorerTxUrl('stellar', item.transaction_hash),
            status: item.transaction_successful ? 'SUCCESS' : 'FAIL',
            date: item.created_at,
            from,
            to,
            totalCourse: '0$',
            transactionType: 'regular',
            blockNumber: item.transaction_attr?.ledger_attr,
          }));
      } catch (e) {
        if (isNoSuchAccount(e)) {
          return [];
        }
        console.error(`error getting transactions for stellar ${e}`);
        throw e;
      }
    },
    getTransaction: async ({txHash, address}) => {
      try {
        const [item, latestLedgerResp] = await Promise.all([
          stellarProvider.transactions().transaction(txHash).call(),
          stellarProvider
            .ledgers()
            .order('desc')
            .limit(1)
            .call()
            .catch(() => null),
        ]);
        const {records} = await stellarProvider
          .operations()
          .forTransaction(item.id)
          // The most a transaction can have; without it only ten come.
          .limit(100)
          .call();
        const xlmEffects = await loadXlmEffects(records, address, effects =>
          effects.forTransaction(item.id),
        );
        const payment = sumOwnTransfers(
          records.flatMap(operation =>
            readXlmPayment(operation, address, xlmEffects),
          ),
          address,
        );
        const blockNumber = item?.ledger_attr ?? null;
        const latestLedger = latestLedgerResp?.records?.[0]?.sequence ?? null;
        const confirmations =
          blockNumber !== null && latestLedger !== null
            ? latestLedger - blockNumber
            : null;
        return {
          data: {
            isStatusOnly: !payment,
            amount: toStroops(payment?.amount ?? '0'),
            link: txHash,
            url: getExplorerTxUrl('stellar', txHash),
            status: item?.successful ? 'SUCCESS' : 'FAIL',
            date: item?.created_at,
            from: payment?.from ?? null,
            to: payment?.to ?? null,
            totalCourse: '0$',
            blockNumber,
            confirmations,
          },
        };
      } catch (e) {
        console.error(`error getting transaction for stellar ${e}`);
        return {data: null};
      }
    },
    send: async ({to, from, amount, privateKey, memo, transactionFee}) => {
      const key = pendingPayments.keyOf([from, to, amount, memo]);
      // An earlier attempt at this payment that ended without an answer:
      // it may have landed, may still land, or can no longer land.
      let pending = pendingPayments.get(key);
      try {
        if (pending) {
          const now = Math.floor(Date.now() / 1000);
          const landed = await findSubmittedTransaction(pending.hash);
          if (landed?.successful) {
            pendingPayments.delete(key, pending);
            throw alreadySentError(pending.hash);
          }
          if (landed || now > pending.maxTime + SEND_LOOKUP_MARGIN_SECONDS) {
            // It failed on the ledger, or its time bound is well past and the
            // ledger never saw it: either way it is over.
            pendingPayments.delete(key, pending);
            pending = undefined;
          }
        }
        if (!pending) {
          // Checked for each payment that is signed; an earlier attempt is
          // looked up first, because it may have landed.
          const receiver = await loadAccountOrNull(stellarProvider, to);
          refuseMissingMemo(receiver, memo);
          const fee = readShownFee(transactionFee);
          const sourceKeypair = StellarSdk.Keypair.fromSecret(privateKey);
          const sourceAccount = await stellarProvider.loadAccount(from);
          const transaction = new StellarSdk.TransactionBuilder(sourceAccount, {
            fee,
            networkPassphrase: config.STELLAR_NETWORK,
          })
            // Add a payment operation to the transaction
            .addOperation(
              receiver
                ? StellarSdk.Operation.payment({
                    destination: to,
                    asset: StellarSdk.Asset.native(),
                    amount: amount?.toString(),
                  })
                : StellarSdk.Operation.createAccount({
                    destination: to,
                    startingBalance: amount?.toString(),
                  }),
            )
            .addMemo(
              isValidStringWithValue(memo) ? Memo.text(memo) : Memo.none(),
            )
            .setTimeout(SEND_TIMEOUT_SECONDS)
            .build();
          transaction.sign(sourceKeypair);
          const bufferArray = transaction.toEnvelope().v1().toXDR('raw');
          // here it was not return proper buffer it is return array
          const uint8Array = new Uint8Array(bufferArray);
          // eslint-disable-next-line no-undef
          const finalBuffer = Buffer.from(uint8Array);
          // Signed once. Every attempt from here on submits these bytes.
          pending = pendingPayments.keep(key, {
            xdr: finalBuffer.toString('base64'),
            hash: transaction.hash().toString('hex'),
            maxTime: Number(transaction.timeBounds?.maxTime) || 0,
            sends: 0,
          });
        }
        pending.sends += 1;
        const transactionResult = await axios
          .post(
            `${getRPCUrl('stellar')}/transactions`,
            qs.stringify({tx: pending.xdr}),
            {
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
              },
            },
          )
          .catch(e => {
            // Refused the only time it was submitted: it is over, and the
            // next press signs a new payment. A payment submitted before may
            // have landed then, so it stays to be looked up.
            if (isHorizonRefusal(e) && pending.sends === 1) {
              pendingPayments.delete(key, pending);
            }
            throw e;
          });
        pendingPayments.delete(key, pending);
        return transactionResult?.data?.id;
      } catch (e) {
        console.error('Error in send stellar transaction', e);
        console.error('Error in send stellar transactions', e.stack);
        console.error('Error in send stellar transactions', JSON.stringify(e));
        // A message written for the user reaches them.
        if (e?.userTitle) {
          throw e;
        }
        // Signed, now or by an earlier press, and not refused: Stellar may
        // have the payment.
        if (pending && !isHorizonRefusal(e)) {
          throw markMaybeSent(e, pending.hash);
        }
      }
    },

    waitForConfirmation: async ({transaction}) => {
      return true;
    },
  };
};
