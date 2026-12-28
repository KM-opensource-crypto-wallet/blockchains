import BigNumber from 'bignumber.js';
import {
  convertToSmallAmount,
  fetchRequest,
  getExplorerTxUrl,
  isValidStringWithValue,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {coins, SigningStargateClient} from '@cosmjs/stargate';
import {DirectSecp256k1Wallet} from '@cosmjs/proto-signing';
import {fromBech32} from '@cosmjs/encoding';
import {TxRaw} from 'cosmjs-types/cosmos/tx/v1beta1/tx';
import {sha256} from 'ethers';
import {CosmosScan} from 'dok-wallet-blockchain-networks/service/mintscan';
import {getRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {createSignedSendCache} from 'dok-wallet-blockchain-networks/helper/signedSendCache';
import {
  alreadySentError,
  markMaybeSent,
  notSentError,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';

// Price of one unit of gas in uatom, used when the node does not say its own.
const DEFAULT_GAS_PRICE = '0.005';
const GAS_MARGIN = 1.4;
// On top of the live price, which can go up a little before the payment is in.
const LIVE_PRICE_MARGIN = 1.1;

// The lowest gas price the node accepts ("0.005000000000000000uatom").
const getMinimumGasPrice = async () => {
  try {
    const config = await fetchRequest(
      `${getRPCUrl('cosmos_rest')}/cosmos/base/node/v1beta1/config`,
    );
    const price = String(config?.minimum_gas_price ?? '')
      .split(',')
      .map(item => /^(\d+(?:\.\d+)?)uatom$/.exec(item.trim())?.[1])
      .find(Boolean);
    return Number(price) > 0 ? price : DEFAULT_GAS_PRICE;
  } catch (e) {
    console.error('error in get cosmos gas price', e);
    return DEFAULT_GAS_PRICE;
  }
};

// The price the network asks right now; it goes up while blocks are full. Null
// when the node does not say.
const getLiveGasPrice = async () => {
  try {
    const {prices} =
      (await fetchRequest(
        `${getRPCUrl('cosmos_rest')}/feemarket/v1/gas_prices`,
      )) || {};
    const price = Array.isArray(prices)
      ? prices.find(item => item?.denom === 'uatom')?.amount
      : null;
    return Number(price) > 0 ? price : null;
  } catch (e) {
    console.error('error in get live cosmos gas price', e);
    return null;
  }
};

// A payment can be included only up to this many blocks after it is signed
// (a few minutes); after that the chain refuses it for good.
const SEND_TIMEOUT_BLOCKS = 60;
// The time those blocks take at about 6 s each. A payment counts as over only
// once this has passed on the local clock and the node agrees its last block
// is behind: a node's block number alone is never enough.
const SEND_TIMEOUT_MS = SEND_TIMEOUT_BLOCKS * 6000;
// Blocks past its last one before a payment nobody finds counts as over: the
// node that looks it up may be a little behind the one that gave the height.
const SEND_LOOKUP_MARGIN_BLOCKS = 5;
// Cosmos SDK answers: this exact transaction is already waiting to be
// included (19), and the account's sequence has moved on (32).
const TX_IN_MEMPOOL_CODE = 19;
const WRONG_SEQUENCE_CODE = 32;

// A payment whose broadcast ended without a clear answer keeps its signed
// bytes here, so pressing Send again re-sends them instead of signing a
// second payment. See helper/signedSendCache.
const pendingPayments = createSignedSendCache();

// The hash a Cosmos node gives a transaction: SHA-256 of its bytes.
const hashOfTx = bytes => sha256(bytes).slice(2).toUpperCase();

// The node's record of a transaction, or null when it has none. Any other
// failure is thrown: without an answer nothing new may be signed.
const findSubmittedTransaction = async hash => {
  try {
    const data = await fetchRequest(
      `${getRPCUrl('cosmos_rest')}/cosmos/tx/v1beta1/txs/${hash}`,
    );
    return data?.tx_response ?? null;
  } catch (e) {
    if (e?.response?.status === 404) {
      return null;
    }
    throw e;
  }
};

// What became of an earlier attempt at this payment: 'landed', 'over' (it
// failed in a block, or its last block has passed without it), or 'open'
// (it may still be included, so only its own bytes may be sent). The height
// is read before the payment is looked up: one that got into its last block
// in between is then found, never signed a second time. A height that cannot
// be read matters only when the payment is not found either.
const checkEarlierAttempt = async (client, pending) => {
  let height = 0;
  let heightError = null;
  if (Date.now() >= pending.signedAt + SEND_TIMEOUT_MS) {
    try {
      height = await client.getHeight();
    } catch (e) {
      heightError = e;
    }
  }
  const found = await findSubmittedTransaction(pending.hash);
  if (found) {
    return found.code === 0 ? 'landed' : 'over';
  }
  if (heightError) {
    throw heightError;
  }
  return height > pending.timeoutHeight + SEND_LOOKUP_MARGIN_BLOCKS
    ? 'over'
    : 'open';
};

const isAlreadyInMempool = e =>
  e?.code === TX_IN_MEMPOOL_CODE ||
  /tx already exists in cache/i.test(e?.message ?? '');

// A refusal from the node's check: the payment was not taken.
const isNodeRefusal = e => typeof e?.code === 'number' && e?.code !== 0;

const getGasPrice = async () => {
  const [minimum, live] = await Promise.all([
    getMinimumGasPrice(),
    getLiveGasPrice(),
  ]);
  return live && new BigNumber(live).gt(minimum)
    ? new BigNumber(live).multipliedBy(LIVE_PRICE_MARGIN)
    : minimum;
};

export const CosmosChain = () => {
  return {
    isValidAddress: ({address}) => {
      try {
        const {prefix, data} = fromBech32(address);
        if (prefix !== 'cosmos') {
          return false;
        }
        return data.length === 20;
      } catch {
        return false;
      }
    },
    isValidPrivateKey: async ({privateKey}) => {
      try {
        const wallet = await DirectSecp256k1Wallet.fromKey(
          // eslint-disable-next-line no-undef
          Buffer.from(privateKey, 'hex'),
        );
        const [account] = await wallet.getAccounts();
        return !!account?.address;
      } catch (e) {
        return false;
      }
    },
    createWalletByPrivateKey: async ({privateKey}) => {
      const wallet = await DirectSecp256k1Wallet.fromKey(
        // eslint-disable-next-line no-undef
        Buffer.from(privateKey, 'hex'),
      );
      const [account] = await wallet.getAccounts();
      return {
        address: account.address,
        privateKey: privateKey,
      };
    },
    getBalance: async ({address}) => {
      try {
        // ATOM alone: the list of all balances comes in pages, and anybody can
        // fill the first one by sending worthless tokens.
        const data = await fetchRequest(
          `${getRPCUrl(
            'cosmos_rest',
          )}/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=uatom`,
        );
        if (data?.balance?.amount == null) {
          throw new Error('The Cosmos balance could not be read');
        }
        return data.balance.amount;
      } catch (e) {
        console.error('error in get balance from cosmos', e);
        throw e;
      }
    },
    // Only measures: the payment is simulated, never signed or sent.
    getEstimateFee: async ({toAddress, privateKey}) => {
      try {
        const wallet = await DirectSecp256k1Wallet.fromKey(
          // eslint-disable-next-line no-undef
          Buffer.from(privateKey, 'hex'),
        );
        const [firstAccount] = await wallet.getAccounts();
        const rpcEndpoint = getRPCUrl('cosmos');
        const client = await SigningStargateClient.connectWithSigner(
          rpcEndpoint,
          wallet,
        );
        const parseAmount = convertToSmallAmount('0.0001', 6);
        const msgSend = {
          fromAddress: firstAccount.address,
          toAddress,
          amount: coins(parseAmount, 'uatom'),
        };
        const msgAny = {
          typeUrl: '/cosmos.bank.v1beta1.MsgSend',
          value: msgSend,
        };
        const [estimateGas, gasPrice] = await Promise.all([
          client.simulate(firstAccount.address, [msgAny], null),
          getGasPrice(),
        ]);
        const gas = new BigNumber(estimateGas)
          .multipliedBy(GAS_MARGIN)
          .toFixed(0, BigNumber.ROUND_CEIL);
        const fee = new BigNumber(gas)
          .multipliedBy(gasPrice)
          .toFixed(0, BigNumber.ROUND_CEIL);
        return {
          fee: parseBalance(fee, 6) || '0',
          estimateGas: gas,
          gasFee: {amount: [{amount: fee, denom: 'uatom'}], gas},
        };
      } catch (e) {
        console.error('Error in cosmos gas fee', e.stack);
        throw e;
      }
    },
    getTransactions: async ({address}) => {
      try {
        const transactions = await CosmosScan.getTransactions(address);
        if (Array.isArray(transactions?.data)) {
          return transactions.data.map(item => ({
            amount: item.amount,
            link: item.txHash,
            url: getExplorerTxUrl('cosmos', item.txHash),
            status: item.success ? 'SUCCESS' : 'FAILED',
            date: new Date(item.timestamp),
            from: item.from,
            to: item.to,
            totalCourse: '0$',
            transactionType: 'regular',
          }));
        }
        throw new Error('The history could not be read');
      } catch (e) {
        console.error(`error getting transactions for cosmos ${e}`);
        throw e;
      }
    },
    getTransaction: async ({txHash, address}) => {
      try {
        const transaction = await CosmosScan.getTransaction({txHash, address});
        if (transaction) {
          return {
            data: {
              // Nothing of it is a payment of this address: the page keeps
              // what it was opened with.
              isStatusOnly: !transaction.data.isOwn,
              amount: transaction.data.amount,
              link: txHash,
              url: getExplorerTxUrl('cosmos', txHash),
              status: transaction.data.success ? 'SUCCESS' : 'FAILED',
              date: new Date(transaction?.data?.timestamp),
              from: transaction?.data?.from ?? null,
              to: transaction?.data?.to ?? null,
              totalCourse: '0$',
              blockNumber: transaction?.data?.blockNumber ?? null,
              confirmations: transaction?.data?.confirmations ?? null,
            },
          };
        }

        return {data: null};
      } catch (e) {
        console.error(`error getting transactions for cosmos ${e}`);
        return {data: null};
      }
    },
    // Signs a payment once, with a last block it can be included in, and
    // knows its hash before sending it. A send whose answer was lost is
    // reported as maybe sent; sending the same payment again re-sends the
    // same bytes, or reports the earlier one when it is already in a block.
    send: async ({to, amount, privateKey, gasFee, memo}) => {
      const wallet = await DirectSecp256k1Wallet.fromKey(
        // eslint-disable-next-line no-undef
        Buffer.from(privateKey, 'hex'),
      );
      const [firstAccount] = await wallet.getAccounts();
      const client = await SigningStargateClient.connectWithSigner(
        getRPCUrl('cosmos'),
        wallet,
      );
      const finalMemo = isValidStringWithValue(memo) ? memo : '';
      const key = pendingPayments.keyOf([
        firstAccount.address,
        to,
        amount,
        finalMemo,
      ]);
      let pending = pendingPayments.get(key);
      if (pending) {
        let outcome;
        try {
          outcome = await checkEarlierAttempt(client, pending);
        } catch (e) {
          throw markMaybeSent(e, pending.hash);
        }
        if (outcome === 'landed') {
          pendingPayments.delete(key, pending);
          throw alreadySentError(pending.hash);
        }
        if (outcome === 'over') {
          pendingPayments.delete(key, pending);
          pending = undefined;
        }
      }
      if (!pending) {
        const timeoutHeight = (await client.getHeight()) + SEND_TIMEOUT_BLOCKS;
        const txRaw = await client.sign(
          firstAccount.address,
          [
            {
              typeUrl: '/cosmos.bank.v1beta1.MsgSend',
              value: {
                fromAddress: firstAccount.address,
                toAddress: to,
                amount: coins(convertToSmallAmount(amount, 6), 'uatom'),
              },
            },
          ],
          gasFee,
          finalMemo,
          undefined,
          BigInt(timeoutHeight),
        );
        const bytes = TxRaw.encode(txRaw).finish();
        // Signed once. Every attempt from here on sends these bytes.
        pending = pendingPayments.keep(key, {
          bytes,
          hash: hashOfTx(bytes),
          timeoutHeight,
          signedAt: Date.now(),
          sends: 0,
        });
      }
      pending.sends += 1;
      try {
        await client.broadcastTxSync(pending.bytes);
      } catch (e) {
        console.error('Error in send cosmos transaction', e);
        if (isAlreadyInMempool(e)) {
          pendingPayments.delete(key, pending);
          return pending.hash;
        }
        // A payment sent more than once (a retry, or another press at the
        // same time) and refused for its sequence may be the one that used
        // it: only its own record can tell.
        if (
          isNodeRefusal(e) &&
          !(pending.sends > 1 && e.code === WRONG_SEQUENCE_CODE)
        ) {
          pendingPayments.delete(key, pending);
          throw notSentError(
            `The network did not accept this payment (${
              e.log || `code ${e.code}`
            }). Nothing was sent.`,
          );
        }
        throw markMaybeSent(e, pending.hash);
      }
      pendingPayments.delete(key, pending);
      return pending.hash;
    },
    waitForConfirmation: async ({
      transaction,
      interval = 5000,
      retries = 15,
    }) => {
      if (!transaction) {
        console.error('No transaction hash found for cosmos');
        return null;
      }
      // Poll the same REST host getBalance reads from, so a resolved
      // confirmation guarantees the follow-up balance refresh sees the send.
      return new Promise(resolve => {
        let numberOfRetries = 0;
        const timer = setInterval(async () => {
          try {
            numberOfRetries += 1;
            const data = await fetchRequest(
              `${getRPCUrl(
                'cosmos_rest',
              )}/cosmos/tx/v1beta1/txs/${transaction}`,
            );
            if (data?.tx_response) {
              clearInterval(timer);
              resolve(data.tx_response.code === 0 ? true : {status: 'failed'});
            } else if (numberOfRetries >= retries) {
              clearInterval(timer);
              resolve('pending');
            }
          } catch (e) {
            if (numberOfRetries >= retries) {
              clearInterval(timer);
              resolve('pending');
            }
          }
        }, interval);
      });
    },
  };
};
