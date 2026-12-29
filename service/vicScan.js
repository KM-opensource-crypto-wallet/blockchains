import BigNumber from 'bignumber.js';
import {VicScanAPI} from 'dok-wallet-blockchain-networks/config/vicScan';
import {requireHistory} from 'dok-wallet-blockchain-networks/helper/requireHistory';

export const VicScan = {
  getTransactions: async ({address, contractAddress = null}) => {
    try {
      const resp = await VicScanAPI.get(
        `/api/${contractAddress ? 'tokentx' : 'transaction'}/list`,
        {
          params: {
            sort: 'desc',
            limit: 20,
            account: address,
            tokenAddress: contractAddress,
          },
        },
      );
      // Without a time it is in no block yet: not failed, only not known here.
      // It writes large amounts as "1.09e+24", which BigInt cannot read.
      const items = requireHistory(resp?.data?.data)
        .filter(subItem => subItem?.timestamp)
        .map(subItem => ({
          ...subItem,
          value: new BigNumber(subItem.value).toFixed(0),
        }));
      const mapItems = contractAddress
        ? items.map(subItem => ({
            ...subItem,
            hash: subItem?.transactionHash,
            confirmations: 20,
            timeStamp: subItem?.timestamp,
            contractAddress: contractAddress,
          }))
        : items.map(subItem => ({
            ...subItem,
            txreceipt_status: subItem.status === 'success' ? 1 : 0,
            timeStamp: subItem?.timestamp,
          }));
      return {status: resp?.status, data: mapItems};
    } catch (e) {
      console.error('Error in get transaction VicScan scan', e);
    }
  },
};
