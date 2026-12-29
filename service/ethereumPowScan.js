import {EthereumPowScanAPI} from '../config/EthereumPowScan';
import {convertToSmallAmount} from '../helper';
import {requireHistory} from 'dok-wallet-blockchain-networks/helper/requireHistory';

export const EthereumPowScan = {
  getTransactions: async ({
    address,
    contractAddress = null,
    decimals = null,
  }) => {
    try {
      const resp = await EthereumPowScanAPI.get(
        `/api/v5/explorer/address/${
          contractAddress ? 'token-transaction-list' : 'normal-transaction-list'
        }`,
        {
          params: {
            limit: 20,
            address,
            chainShortName: 'ETHW',
            tokenContractAddress: contractAddress,
          },
        },
      );
      const items = requireHistory(
        resp?.data?.data?.[0]?.transactionList ??
          (String(resp?.data?.code) === '0' ? [] : null),
      );
      // One that waits for its block is not failed.
      const mined = items.filter(subItem => subItem?.state !== 'pending');
      const mapItems = mined.map(subItem => ({
        ...subItem,
        hash: subItem.txId,
        txreceipt_status: subItem.state === 'success' ? 1 : 0,
        timeStamp: Math.floor(Number(subItem?.transactionTime) / 1000),
        from: subItem?.from,
        to: subItem?.to,
        value: convertToSmallAmount(
          subItem?.amount,
          decimals ?? 18,
        )?.toString(),
        contractAddress: subItem?.tokenContractAddress,
      }));
      return {status: resp?.status, data: mapItems};
    } catch (e) {
      console.error('Error in get transaction Ethereum PoW scan', e);
    }
  },
};
