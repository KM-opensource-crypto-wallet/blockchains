import {TonScanAPI} from '../config/tonScan';

export const TonScan = {
  getTokenTransactions: async ({address, contractAddress}) => {
    const resp = await TonScanAPI.get('/api/v3/jetton/transfers', {
      params: {
        address: address,
        jetton_master: contractAddress,
      },
    });
    return {status: resp?.status, data: resp?.data?.jetton_transfers};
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
  // Whether the money of this payment came back: the same account got a
  // bounced message in the same trace from its receiver. A request of a site
  // can pay several; the page shows all the money, so each must have.
  hasReturned: async ({transaction}) => {
    try {
      const resp = await TonScanAPI.get('/api/v3/transactions', {
        params: {
          account: transaction.account,
          start_lt: transaction.lt,
          sort: 'asc',
          limit: 20,
        },
        timeout: 8000,
      });
      const senders = (resp?.data?.transactions ?? [])
        .filter(
          item =>
            !!item?.trace_id &&
            item.trace_id === transaction.trace_id &&
            item.in_msg?.bounced === true,
        )
        .map(item => item.in_msg.source);
      const receivers = (transaction.out_msgs ?? []).map(
        message => message?.destination,
      );
      return (
        receivers.length > 0 &&
        receivers.every(receiver => {
          const index = receiver ? senders.indexOf(receiver) : -1;
          if (index !== -1) {
            senders.splice(index, 1);
          }
          return index !== -1;
        })
      );
    } catch (e) {
      console.error('Error in hasReturned for ton', e);
      return false;
    }
  },
  // What became of a payment of ours the wallet contract has processed:
  // 'failed' when it never left the wallet, 'refused' when the wallet's own
  // token account (`isToken`) did not pass it on, else 'sent'. Null while the
  // index does not know yet, or gives no answer.
  getPaymentOutcome: async ({msgHash, isToken}) => {
    const res = await TonScan.getTransactionsByMessage({msgHash});
    const payment = res?.data?.[0];
    if (!Array.isArray(payment?.out_msgs)) {
      return null;
    }
    if (!payment.out_msgs.length) {
      return 'failed';
    }
    if (!isToken) {
      return 'sent';
    }
    try {
      const resp = await TonScanAPI.get('/api/v3/transactions', {
        params: {
          account: payment.out_msgs[0]?.destination,
          start_lt: payment.lt,
          sort: 'asc',
          limit: 20,
        },
        timeout: 8000,
      });
      const isAborted = (resp?.data?.transactions ?? []).find(
        item =>
          !!item?.trace_id &&
          item.trace_id === payment.trace_id &&
          item.in_msg?.source === payment.account,
      )?.description?.aborted;
      return typeof isAborted === 'boolean'
        ? isAborted
          ? 'refused'
          : 'sent'
        : null;
    } catch (e) {
      console.error('Error in getPaymentOutcome for ton', e);
      return null;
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
