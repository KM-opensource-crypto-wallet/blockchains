import {getRevealFee, RpcInjector, TezosToolkit} from '@taquito/taquito';
import {validateAddress, ValidationResult} from '@taquito/utils';
import {InMemorySigner} from '@taquito/signer';
import BigNumber from 'bignumber.js';
import {
  TEZOS_LIST_ROWS,
  Tzkt,
} from 'dok-wallet-blockchain-networks/service/tzkt';
import {getRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {groupOwnTransfers} from 'dok-wallet-blockchain-networks/helper/ownTransfers';
import {
  fetchRequest,
  getExplorerTxUrl,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {
  broadcastStep,
  isMaybeSent,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {
  refuseFeeAboveShown,
  SITE_FEE_ABOVE_SHOWN_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/shownFee';
import {
  getTezosRefusalReason,
  getTezosSendOperations,
} from 'dok-wallet-blockchain-networks/helper/tezosTxReview';
import {requireHistory} from 'dok-wallet-blockchain-networks/helper/requireHistory';

const firstOf = data => (Array.isArray(data) ? data[0] : data);

// The first payload byte is Tezos' watermark. tezos_sign only signs messages:
// operation (03) and block / consensus (01, 02, 11-13) watermarks are refused.
// Sign-in messages use 05.
const NON_MESSAGE_WATERMARKS = ['01', '02', '03', '11', '12', '13'];
const hasNonMessageWatermark = payload =>
  typeof payload === 'string' &&
  NON_MESSAGE_WATERMARKS.includes(
    payload.replace(/^0x/i, '').slice(0, 2).toLowerCase(),
  );

// Taquito puts a reveal operation in front of the first send of an account
// whose key is not on chain yet, at its own fixed fee (getRevealFee), and
// estimate.transfer leaves it out. Read the way Taquito reads it: an account
// without a manager key needs one.
const getRevealFeeMutez = async (toolkit, signer) => {
  const pkh = await signer.publicKeyHash();
  const manager = await toolkit.rpc.getManagerKey(pkh);
  const revealed =
    manager && typeof manager === 'object' ? !!manager.key : !!manager;
  return revealed ? 0 : getRevealFee(pkh);
};

// A send is estimated again when it is signed, and signed with exactly those
// limits only when it costs at most the fee the user confirmed plus a small
// margin (10 %, at least 100 mutez). What it can cost is its fee, the storage
// it may burn (a new account) and any reveal; the fee shown was worked out
// the same way (getEstimateFee).
const TEZOS_FEE_MARGIN = 0.1;
const TEZOS_MIN_FEE_MARGIN_MUTEZ = 100;
const getTezosCost = (estimate, revealFee) =>
  new BigNumber(estimate?.suggestedFeeMutez)
    .plus(estimate?.burnFeeMutez ?? 0)
    .plus(revealFee);
const refuseTezosCostAboveShown = (cost, shown, message) =>
  refuseFeeAboveShown({
    fee: cost,
    shown,
    message,
    margin: BigNumber.max(
      shown.multipliedBy(TEZOS_FEE_MARGIN),
      TEZOS_MIN_FEE_MARGIN_MUTEZ,
    ),
  });
const refuseTezosFeeAboveShown = (estimate, transactionFee, revealFee) =>
  refuseTezosCostAboveShown(
    getTezosCost(estimate, revealFee),
    new BigNumber(transactionFee).shiftedBy(6),
  );

// The fee that is signed. Max leaves exactly the fee shown, and the estimate
// of the signed amount can be a mutez or two dearer (a longer number), so
// what was shown is signed as long as the network takes it.
const getSignedFeeMutez = (estimate, transactionFee, revealFee) => {
  const above = getTezosCost(estimate, revealFee).minus(
    new BigNumber(transactionFee).shiftedBy(6),
  );
  const shownFee = new BigNumber(estimate.suggestedFeeMutez).minus(above);
  return above.gt(0) && shownFee.gte(estimate.minimalFeeMutez)
    ? shownFee.toNumber()
    : estimate.suggestedFeeMutez;
};

// With Max nothing would be left for the fee in the node's test run, and it
// would fail: then the fee is asked for less than the amount.
const getTestAmount = amount => {
  const amountBN = new BigNumber(amount);
  return (
    amountBN.gt(1)
      ? amountBN.minus(1)
      : amountBN.dividedBy(2).decimalPlaces(6, BigNumber.ROUND_UP)
  ).toFixed();
};

// The injection is the broadcast. A node that answers with an error turned
// the operation down; a lost answer (no answer, timeout, gateway error) may
// still have reached the network.
const isTezosNodeRefusal = e => typeof e?.status === 'number' && e.status < 502;
const createBroadcastInjector = toolkit => {
  const injector = new RpcInjector({rpc: toolkit.rpc});
  return {
    inject: bytes =>
      broadcastStep(() => injector.inject(bytes), isTezosNodeRefusal),
  };
};

// An operation in a block that did nothing.
const TEZOS_FAILED_STATUSES = new Set(['failed', 'backtracked', 'skipped']);

// Lets the library estimate for an account whose key is on chain. It signs
// nothing.
const createReadOnlySigner = (address, publicKey) => ({
  publicKeyHash: async () => address,
  publicKey: async () => publicKey,
  secretKey: async () => undefined,
  sign: async () => {
    throw new Error('This signer only estimates');
  },
});

const buildTransferParams = op => ({
  to: op.destination,
  amount: Number(op.amount),
  mutez: true,
});
const estimateTransfers = async (toolkit, transfers) =>
  transfers.length === 1
    ? [await toolkit.estimate.transfer(transfers[0])]
    : toolkit.estimate.batch(
        transfers.map(transfer => ({kind: 'transaction', ...transfer})),
      );
const sumTezosCosts = estimates =>
  BigNumber.sum(...estimates.map(estimate => getTezosCost(estimate, 0)));

// One row per transaction: one hash can hold many payments, also of other
// people. The explorer lists only operations that are in a block, so one that
// was not applied has failed.
const readOwnOperations = (operations, address, cutAt) =>
  // Oldest first: of equal amounts the first one counts, on list and page.
  groupOwnTransfers(
    [...(operations ?? [])].sort((a, b) => a.id - b.id),
    {
      address,
      cutAt,
      keyOf: ({hash}) => hash,
      isDone: ({status}) => status === 'applied',
      partsOf: ({sender, target, amount}) => [
        {
          from: sender?.address,
          to: target?.address,
          amount: String(amount ?? 0),
        },
      ],
    },
  ).sort((a, b) => b.item.id - a.item.id);

export const TezosChain = () => {
  // Created on first SDK use so balance-only sessions never load taquito.
  let tezosProviderInstance;
  const tezosProvider = () =>
    (tezosProviderInstance ??= new TezosToolkit(getRPCUrl('tezos')));
  return {
    isValidAddress: ({address}) => {
      try {
        return validateAddress(address) === ValidationResult.VALID;
      } catch (e) {
        console.error('Error in isValidPrivateKey', e);
        return false;
      }
    },
    isValidPrivateKey: ({privateKey}) => {
      return /^edsk[1-9A-HJ-NP-Za-km-z]{50}/.test(privateKey);
    },
    getAccounts: async ({privateKey}) => {
      try {
        const signer = await getSignerConfigure(privateKey);
        const address = await signer.publicKeyHash();
        const pubkey = await signer.publicKey();
        return [{algo: 'ed25519', address, pubkey}];
      } catch (e) {
        console.error('Error in tezos getAccounts', e);
        throw e;
      }
    },
    signMessage: async ({signTypeData, privateKey}) => {
      try {
        const data = firstOf(signTypeData);
        const payload = data?.payload ?? data;
        if (hasNonMessageWatermark(payload)) {
          throw new Error(
            'This is a Tezos operation, not a message, so it was not signed.',
          );
        }
        const signer = await getSignerConfigure(privateKey);
        const {prefixSig} = await signer.sign(payload);
        return {signature: prefixSig};
      } catch (e) {
        console.error('Error in tezos signMessage', e);
        throw e;
      }
    },
    // What a tezos_send request costs in mutez, as {feeUnits}: the fees of its
    // operations and the storage they burn. Null when the wallet refuses the
    // request, and for an account whose key is not on chain yet: its first
    // operation can be estimated only with the key. No keys here.
    estimateWalletConnectFee: async ({signTypeData, account}) => {
      if (getTezosRefusalReason(signTypeData, account)) {
        return null;
      }
      const operations = getTezosSendOperations(signTypeData);
      const manager = await tezosProvider().rpc.getManagerKey(account);
      const publicKey = manager?.key ?? manager;
      if (typeof publicKey !== 'string' || !publicKey) {
        return null;
      }
      tezosProvider().setProvider({
        signer: createReadOnlySigner(account, publicKey),
      });
      const estimates = await estimateTransfers(
        tezosProvider(),
        operations.map(buildTransferParams),
      );
      return {feeUnits: sumTezosCosts(estimates).toFixed(0)};
    },
    // `shownFeeUnits`: the fee of the request screen in mutez, if it had one.
    sendRawTransaction: async ({signTypeData, privateKey, shownFeeUnits}) => {
      try {
        const signer = await getSignerConfigure(privateKey);
        tezosProvider().setProvider({
          signer,
          injectorProvider: createBroadcastInjector(tezosProvider()),
        });
        const refusal = getTezosRefusalReason(
          signTypeData,
          await signer.publicKeyHash(),
        );
        if (refusal) {
          throw new Error(refusal);
        }
        let transfers =
          getTezosSendOperations(signTypeData).map(buildTransferParams);
        if (shownFeeUnits != null) {
          // The receiver can be a contract that needs more by now.
          const estimates = await estimateTransfers(tezosProvider(), transfers);
          refuseTezosCostAboveShown(
            sumTezosCosts(estimates),
            new BigNumber(shownFeeUnits),
            SITE_FEE_ABOVE_SHOWN_MESSAGE,
          );
          transfers = transfers.map((transfer, index) => ({
            ...transfer,
            fee: estimates[index].suggestedFeeMutez,
            gasLimit: estimates[index].gasLimit,
            storageLimit: estimates[index].storageLimit,
          }));
        }
        let result;
        if (transfers.length === 1) {
          result = await tezosProvider().contract.transfer(transfers[0]);
        } else {
          let batch = tezosProvider().contract.batch();
          transfers.forEach(transfer => {
            batch = batch.withTransfer(transfer);
          });
          result = await batch.send();
        }
        return {operationHash: result?.hash};
      } catch (e) {
        console.error('Error in tezos sendRawTransaction', e);
        throw e;
      }
    },
    getBalance: async ({address}) => {
      try {
        const resp = await fetchRequest(
          `${getRPCUrl(
            'tezos',
          )}/chains/main/blocks/head/context/contracts/${address}/balance`,
        );
        // The node answers with the bare amount, 0 for an unused address.
        if (resp == null || !Number.isFinite(Number(resp))) {
          throw new Error('The Tezos balance could not be read');
        }
        return resp.toString();
      } catch (e) {
        console.error('error in get balance from tezos', e);
        throw e;
      }
    },
    getEstimateFee: async ({toAddress, amount, privateKey}) => {
      try {
        const signer = await getSignerConfigure(privateKey);
        tezosProvider().setProvider({signer: signer});
        const estimateFor = testAmount =>
          tezosProvider().estimate.transfer({
            to: toAddress,
            amount: testAmount,
          });
        // The amount itself first: a contract can take only an exact one.
        const estimate = await estimateFor(amount).catch(() =>
          estimateFor(getTestAmount(amount)),
        );
        const finalFee = getTezosCost(
          estimate,
          await getRevealFeeMutez(tezosProvider(), signer),
        );
        const fees = parseBalance(finalFee.toFixed(), 6) || '0';

        return {
          fee: fees,
        };
      } catch (e) {
        console.error('Error in tezos gas fee', e);
        throw e;
      }
    },
    send: async ({to, amount, privateKey, transactionFee}) => {
      try {
        const signer = await getSignerConfigure(privateKey);
        tezosProvider().setProvider({
          signer: signer,
          injectorProvider: createBroadcastInjector(tezosProvider()),
        });
        const estimate = await tezosProvider().estimate.transfer({
          to,
          amount,
        });
        const revealFee = await getRevealFeeMutez(tezosProvider(), signer);
        refuseTezosFeeAboveShown(estimate, transactionFee, revealFee);
        return await tezosProvider()
          .wallet.transfer({
            to: to,
            amount,
            fee: getSignedFeeMutez(estimate, transactionFee, revealFee),
            gasLimit: estimate.gasLimit,
            storageLimit: estimate.storageLimit,
          })
          .send();
      } catch (e) {
        console.error('Error in send on Tezos chain', e);
        // A refusal written for the user reaches them, and so does a
        // broadcast that may have been sent; anything else still ends as
        // "not sent".
        if (e?.userTitle || isMaybeSent(e)) {
          throw e;
        }
      }
    },

    getTransactions: async ({address}) => {
      try {
        const resp = await Tzkt.getTezosTransactions(address);
        const operations = requireHistory(resp?.data);
        const cutAt = operations[TEZOS_LIST_ROWS - 1];
        return readOwnOperations(operations, address, cutAt)
          .slice(0, 20)
          .map(({item, isDone, from, to, amount}) => ({
            amount,
            link: item.hash,
            url: getExplorerTxUrl('tezos', item.hash),
            status: isDone ? 'SUCCESS' : 'FAILED',
            date: item.timestamp,
            from,
            to,
            totalCourse: '0$',
            transactionType: 'regular',
            blockNumber: item.level,
          }));
      } catch (e) {
        console.error('error getting transactions for tezos', e);
        throw e;
      }
    },

    getTransaction: async ({txHash, address}) => {
      try {
        const [transaction, newestLevel] = await Promise.all([
          Tzkt.getTezosTransaction(txHash),
          Tzkt.getLevel(),
        ]);
        const operations = transaction?.data;
        const first = operations?.[0];
        if (!first) {
          return {data: null};
        }
        const [own] = readOwnOperations(operations, address);
        const isDone =
          own?.isDone ?? operations.some(({status}) => status === 'applied');
        return {
          data: {
            ...(own
              ? {amount: own.amount, from: own.from, to: own.to}
              : {isStatusOnly: true}),
            link: txHash,
            url: getExplorerTxUrl('tezos', txHash),
            status: isDone ? 'SUCCESS' : 'FAILED',
            date: first.timestamp,
            totalCourse: '0$',
            blockNumber: first.level,
            confirmations:
              newestLevel == null
                ? null
                : Math.max(newestLevel - first.level, 0),
          },
        };
      } catch (e) {
        console.error('error getting transactions for tezos', e);
        return {data: null};
      }
    },
    createWalletByPrivateKey: async ({privateKey}) => {
      const signer = await getSignerConfigure(privateKey);
      return {
        address: await signer.publicKeyHash(),
        privateKey: await signer.secretKey(),
      };
    },

    waitForConfirmation: async ({
      transaction,
      interval = 5000,
      retries = 15,
    }) => {
      try {
        if (!transaction?.status) {
          console.error('No transaction id found for tezoschain');
          return null;
        }
        return new Promise(resolve => {
          let numberOfRetries = 0;
          let timer = setInterval(async () => {
            try {
              numberOfRetries += 1;
              const status = await transaction?.status();
              if (status?.toString() === 'applied') {
                clearInterval(timer);
                resolve(true);
              } else if (TEZOS_FAILED_STATUSES.has(status?.toString())) {
                clearInterval(timer);
                resolve({status: 'failed'});
              } else if (numberOfRetries >= retries) {
                clearInterval(timer);
                resolve('pending');
              }
            } catch (e) {
              // The payment is out: one lost answer is asked for again.
              console.error('Error in get transaction status', e);
              if (numberOfRetries >= retries) {
                clearInterval(timer);
                resolve('pending');
              }
            }
          }, interval);
        });
      } catch (e) {
        return true;
      }
    },
  };
};

const getSignerConfigure = privateKey => {
  return InMemorySigner.fromSecretKey(privateKey);
};
