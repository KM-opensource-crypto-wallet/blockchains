import {TZKTAPI} from 'dok-wallet-blockchain-networks/config/tzkt';

// The operations a list is made of. One transaction can hold many.
export const TEZOS_LIST_ROWS = 200;

export const Tzkt = {
  getTezosTransactions: async address => {
    try {
      // The operations of an account also hold calls between contracts that it
      // only started, so sender and receiver are asked for.
      const resp = await TZKTAPI.get('/v1/operations/transactions', {
        params: {
          'anyof.sender.target': address,
          'sort.desc': 'id',
          limit: TEZOS_LIST_ROWS,
          select: 'id,hash,level,timestamp,sender,target,amount,status',
        },
      });
      return {status: resp?.status, data: resp?.data};
    } catch (e) {
      console.error('Error in get getTezosTransaction', e);
      return {status: 0, data: null, error: e};
    }
  },
  getTezosTransaction: async txHash => {
    try {
      const resp = await TZKTAPI.get(`/v1/operations/transactions/${txHash}`);
      return {status: resp?.status, data: resp?.data};
    } catch (e) {
      console.error('Error in get getTezosTransaction by hash', e);
      return {status: 0, data: null, error: e};
    }
  },
  // The number of the newest block, null without an answer.
  getLevel: async () => {
    try {
      const resp = await TZKTAPI.get('/v1/head');
      return resp?.data?.level ?? null;
    } catch (e) {
      console.error('Error in get getLevel for tezos', e);
      return null;
    }
  },
};
