import BigNumber from 'bignumber.js';
import {BlockChairAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/blockChair';
import {readWalletTransfer} from 'dok-wallet-blockchain-networks/service/bitcoinFork/walletTransfer';

const sidesOf = list =>
  (list ?? []).map(item => ({
    address: item?.ctaAddress,
    value: item?.ctaAmount?.getCoin,
  }));

// When nothing went to others, the wallet paid itself: a payment to the own
// address, or a staking reward, which comes in without an input of its own.
// With one output only, nothing tells the amount from what was there before.
const readTransfer = (ins, outs, address) => {
  const [inputs, outputs] = [sidesOf(ins), sidesOf(outs)];
  const isOwn = side => side.address === address;
  if (![inputs, outputs].every(list => list.length && list.every(isOwn))) {
    return readWalletTransfer({inputs, outputs, walletAddresses: [address]});
  }
  const sum = sides =>
    sides.reduce((total, {value}) => total.plus(value || 0), new BigNumber(0));
  const reward = sum(outputs).minus(sum(inputs));
  return reward.gt(0)
    ? {from: null, to: address, amount: reward.toFixed()}
    : {
        from: address,
        to: address,
        amount: outputs.length > 1 ? `${outputs[0].value}` : '0',
      };
};

export const CardanoChainService = {
  getCardanoBalance: async address => {
    try {
      const resp = await BlockChairAPI.get(`/cardano/raw/address/${address}`);
      const balance = resp.data?.data?.[address]?.address?.caBalance?.getCoin;
      return {status: resp?.status, data: balance};
    } catch (e) {
      console.error('error in getCardanoBalance', e);
    }
  },
  getCardanoTransactions: async address => {
    try {
      const resp = await BlockChairAPI.get(`/cardano/raw/address/${address}`);
      const transactions = resp.data?.data?.[address]?.address?.caTxList;
      const last20Transactions = transactions.slice(0, 20);
      if (Array.isArray(last20Transactions)) {
        return last20Transactions.map(item => {
          return {
            txHash: item?.ctbId,
            timestamp: item?.ctbTimeIssued * 1000,
            ...readTransfer(item?.ctbInputs, item?.ctbOutputs, address),
          };
        });
      }
      return [];
    } catch (e) {
      console.error('Error in getCardanoTransactions', e);
      return [];
    }
  },
  getCardanoTransaction: async ({txHash, address}) => {
    try {
      const [resp, statsResp] = await Promise.all([
        BlockChairAPI.get(`/cardano/raw/transaction/${txHash}`),
        BlockChairAPI.get('/cardano/stats'),
      ]);

      const item = resp.data?.data?.[txHash]?.transaction;
      if (!item) return null;

      const blockNumber = item?.ctsBlockHeight ?? null;
      const latestBlock = statsResp.data?.data?.best_block_height ?? null;
      const confirmations =
        blockNumber !== null && latestBlock !== null
          ? latestBlock - blockNumber
          : null;

      return {
        txHash: item?.ctsId,
        timestamp: item?.ctsBlockTimeIssued * 1000,
        ...readTransfer(item?.ctsInputs, item?.ctsOutputs, address),
        fees: item?.ctsFees,
        blockNumber,
        confirmations,
      };
    } catch (e) {
      console.error('Error in getCardanoTransactionByHash', e);
      return null;
    }
  },
};
