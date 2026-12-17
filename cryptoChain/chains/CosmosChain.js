import BigNumber from 'bignumber.js';
import {
  convertToSmallAmount,
  fetchRequest,
  getExplorerTxUrl,
  isValidStringWithValue,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {
  coins,
  SigningStargateClient,
  assertIsDeliverTxSuccess,
} from '@cosmjs/stargate';
import {DirectSecp256k1Wallet} from '@cosmjs/proto-signing';
import {fromBech32} from '@cosmjs/encoding';
import {CosmosScan} from 'dok-wallet-blockchain-networks/service/mintscan';
import {getRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';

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
        const data = await fetchRequest(
          `${getRPCUrl('cosmos_rest')}/cosmos/bank/v1beta1/balances/${address}`,
        );
        const atomObj = data?.balances?.find(item => item.denom === 'uatom');
        return atomObj?.amount || '0';
      } catch (e) {
        console.error('error in get balance from cosmos', e);
        return '0';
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
        return [];
      } catch (e) {
        console.error(`error getting transactions for cosmos ${e}`);
        return [];
      }
    },
    getTransaction: async ({txHash}) => {
      try {
        const transaction = await CosmosScan.getTransaction({txHash});
        if (transaction) {
          return {
            data: {
              amount: transaction?.data?.amount ?? '0',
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
    send: async ({
      to,
      from,
      amount,
      privateKey,
      transactionFee,
      gasFee,
      memo,
    }) => {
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
        const parseAmont = {
          denom: 'uatom',
          amount: convertToSmallAmount(amount, 6),
        };
        const result = await client.sendTokens(
          firstAccount.address,
          to,
          [parseAmont],
          gasFee,
          isValidStringWithValue(memo) ? memo : null,
        );
        assertIsDeliverTxSuccess(result);
        return result?.transactionHash;
      } catch (e) {
        console.error('Error in send cosmos transaction', e);
      }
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
