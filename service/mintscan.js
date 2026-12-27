import {COSMOS_REST_API} from 'dok-wallet-blockchain-networks/config/mintscan';
import {sumOwnTransfers} from 'dok-wallet-blockchain-networks/helper/ownTransfers';

const DENOM = 'uatom';

const atomOf = coins =>
  coins?.find(({denom}) => denom === DENOM)?.amount ?? '0';

// What the messages of a transaction ask for.
const readMessages = messages =>
  messages.flatMap(message => {
    if (message?.from_address && message.to_address) {
      return [
        {
          from: message.from_address,
          to: message.to_address,
          amount: atomOf(message.amount),
        },
      ];
    }
    // MsgMultiSend: one payer, many receivers.
    return (message?.outputs ?? []).map(output => ({
      from: message.inputs?.[0]?.address,
      to: output.address,
      amount: atomOf(output.coins),
    }));
  });

// What really moved, by any kind of message. A part of the fee is written the
// same way, only without the number of a message. ATOM that is staked is not
// written as a transfer.
const readEvents = events =>
  (events ?? [])
    .filter(({type}) => type === 'transfer' || type === 'delegate')
    .map(({attributes}) =>
      Object.fromEntries(
        (attributes ?? []).map(({key, value}) => [key, value]),
      ),
    )
    .filter(({msg_index}) => msg_index != null)
    .map(({sender, recipient, delegator, validator, amount}) => ({
      from: sender ?? delegator,
      to: recipient ?? validator,
      amount:
        String(amount)
          .split(',')
          .map(coin => coin.match(/^(\d+)uatom$/)?.[1])
          .find(Boolean) ?? '0',
    }));

// Tokens of other networks reach the same address: only ATOM counts, and only
// the parts of this address. `isOwn` is false when it had none.
const parseCosmosTransaction = (txResponse, tx, address) => {
  const success = txResponse?.code === 0;
  const moved = success ? readEvents(txResponse?.events) : [];
  const parts = (
    moved.length ? moved : readMessages(tx?.body?.messages ?? [])
  ).filter(({amount}) => amount !== '0');
  const own = sumOwnTransfers(parts, address);
  const {from, to, amount} = own ?? {from: null, to: null, amount: '0'};
  return {
    txHash: txResponse?.txhash,
    success,
    isOwn: !!own,
    amount,
    from,
    to,
    blockNumber: txResponse?.height ?? null,
    timestamp: txResponse?.timestamp,
  };
};

const fetchTxs = (query, limit = 20) =>
  COSMOS_REST_API.get('/cosmos/tx/v1beta1/txs', {
    params: {
      query,
      'pagination.limit': limit,
      order_by: 'ORDER_BY_DESC',
    },
  });

export const CosmosScan = {
  getTransactions: async address => {
    try {
      const [sentResp, receivedResp] = await Promise.all([
        fetchTxs(`message.sender='${address}'`),
        fetchTxs(`transfer.recipient='${address}'`),
      ]);

      const seen = new Set();
      const combined = [];

      const addAll = ({tx_responses, txs} = {}, isSigned) => {
        (tx_responses || []).forEach((txResp, i) => {
          if (seen.has(txResp.txhash)) {
            return;
          }
          const row = parseCosmosTransaction(txResp, txs?.[i], address);
          // The wallet paid a fee for what it signed itself; what others sent
          // without ATOM for it is not a payment of this coin.
          if (row.isOwn || isSigned) {
            seen.add(txResp.txhash);
            combined.push(row.isOwn ? row : {...row, from: address});
          }
        });
      };

      addAll(sentResp?.data, true);
      addAll(receivedResp?.data, false);

      combined.sort((a, b) => (b.blockNumber || 0) - (a.blockNumber || 0));

      return {status: 200, data: combined.slice(0, 20)};
    } catch (e) {
      console.error('Error in CosmosScan transactions', e);
      return {status: null, data: []};
    }
  },
  getTransaction: async ({txHash, address}) => {
    try {
      const resp = await COSMOS_REST_API.get(
        `/cosmos/tx/v1beta1/txs/${txHash}`,
      );
      const txResponse = resp?.data?.tx_response;
      const tx = resp?.data?.tx;
      if (!txResponse) {
        return {status: resp?.status, data: null};
      }
      return {
        status: resp?.status,
        data: parseCosmosTransaction(txResponse, tx, address),
      };
    } catch (e) {
      console.error('Error in CosmosScan getTransaction', e);
      return {status: e?.response?.status ?? null, data: null};
    }
  },
};
