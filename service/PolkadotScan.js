import {PolkadotScanApi} from 'dok-wallet-blockchain-networks/config/polkadotScan';
import {POLKADOT_LIST_ROWS} from 'dok-wallet-blockchain-networks/helper/polkadotHistory';

// Subscan for Polkadot Asset Hub, reached through the `polkadot` scan proxy
// (the worker holds the API key and the upstream host). Asset Hub's v2
// `transfers`, `extrinsic` and `metadata` responses have the same shape as the
// relay chain's, so PolkadotChain parses them unchanged; only Asset Hub
// extrinsics exist here (pre-migration relay history is not served).

export const PolkadotScan = {
  getTransactions: async (address, contractaddress = null) => {
    const resp = await PolkadotScanApi.post('/api/v2/scan/transfers', {
      address: address,
      // More than the history shows: other tokens are taken out of it.
      row: POLKADOT_LIST_ROWS,
    });
    const answer = resp?.data?.data;
    if (!answer) {
      throw new Error('The Polkadot history could not be read');
    }
    // An address without any transfer has no list.
    return {status: resp?.status, data: answer.transfers ?? []};
  },
  getTransaction: async txHash => {
    try {
      const resp = await PolkadotScanApi.post('/api/scan/extrinsic', {
        hash: txHash,
      });
      return {status: resp?.status, data: resp?.data?.data};
    } catch (e) {
      console.error('Error in getTransaction PolkadotScan', e);
      return {data: null};
    }
  },
  getLatestBlockNumber: async () => {
    try {
      const resp = await PolkadotScanApi.post('/api/scan/metadata', {});
      return resp?.data?.data?.blockNum ?? null;
    } catch (e) {
      console.error('Error in getLatestBlockNumber PolkadotScan', e);
      return null;
    }
  },
};
