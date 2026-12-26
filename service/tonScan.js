import {TonScanAPI} from '../config/tonScan';

export const TonScan = {
  getTokenTransactions: async ({address, contractAddress}) => {
    try {
      const resp = await TonScanAPI.get('/api/v3/jetton/transfers', {
        params: {
          address: address,
          jetton_master: contractAddress,
        },
      });
      return {status: resp?.status, data: resp?.data?.jetton_transfers};
    } catch (e) {
      console.error('Error in getAllValidators for tron', e);
    }
  },
  // The decimals of a token: written in its contract, or in the file the
  // contract links to, which the index has read. 9 is the TEP-64 default.
  // Null when the index does not know the token or gives no answer.
  getTokenDecimals: async ({contractAddress}) => {
    try {
      const resp = await TonScanAPI.get('/api/v3/jetton/masters', {
        params: {address: contractAddress, limit: 1},
        timeout: 8000,
      });
      const master = resp?.data?.jetton_masters?.[0];
      if (!master) {
        return null;
      }
      const content = master.jetton_content || {};
      const info = resp.data.metadata?.[master.address]?.token_info?.[0];
      const file = info?.valid ? info : null;
      const written = [content.decimals, file?.extra?.decimals].find(
        value => value != null && value !== '',
      );
      if (written !== undefined) {
        return /^\d+$/.test(written) ? Number(written) : null;
      }
      // Left out counts only where the index has read the token: a linked file
      // it could not read, or an empty answer, says nothing.
      return file || (!content.uri && Object.keys(content).length) ? 9 : null;
    } catch (e) {
      console.error('Error in getTokenDecimals for ton', e);
      return null;
    }
  },
  getTransactionByHash: async ({txHash}) => {
    try {
      // TON API v3 expects base64url-encoded hash; convert from hex if needed
      // eslint-disable-next-line no-undef
      const hashBase64 = Buffer.from(txHash, 'hex').toString('base64');
      const resp = await TonScanAPI.get('/api/v3/transactions', {
        params: {hash: hashBase64},
      });
      return {status: resp?.status, data: resp?.data?.transactions};
    } catch (e) {
      console.error('Error in getTransactionByHash for ton', e);
    }
  },
  // Resolves the transaction that consumed an external-in message by its
  // normalized message hash (TEP-467) — the identifier the app holds from
  // the moment of broadcast, before the tx hash exists.
  getTransactionsByMessage: async ({msgHash}) => {
    try {
      // eslint-disable-next-line no-undef
      const hashBase64 = Buffer.from(msgHash, 'hex').toString('base64');
      const resp = await TonScanAPI.get('/api/v3/transactionsByMessage', {
        params: {msg_hash: hashBase64, direction: 'in'},
      });
      return {status: resp?.status, data: resp?.data?.transactions};
    } catch (e) {
      console.error('Error in getTransactionsByMessage for ton', e);
    }
  },
  getMasterchainInfo: async () => {
    try {
      const resp = await TonScanAPI.get('/api/v3/masterchainInfo');
      return resp?.data?.last?.seqno ?? null;
    } catch (e) {
      console.error('Error in getMasterchainInfo for ton', e);
      return null;
    }
  },
};
