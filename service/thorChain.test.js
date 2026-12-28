/**
 * THORChain reads (Midgard, THORNode) and sends (Tendermint RPC) use the
 * nodes of the RPC list (config thorchain rpc_urls), never hosts written
 * into the code.
 *
 *   npx jest dok-wallet-blockchain-networks/service/thorChain.test.js
 */

const MIDGARD = 'https://gateway.liquify.com/chain/thorchain_midgard';
const THORNODE = 'https://gateway.liquify.com/chain/thorchain_api';
const RPC = 'https://gateway.liquify.com/chain/thorchain_rpc';
const ADDRESS = 'thor1v5ykttyd0fy6ga68djecegekm4drzjcgywe3hv';

const mockClients = [];

jest.mock('axios', () => ({get: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchRpcUrls: jest.fn(),
}));
jest.mock('utils/wlData', () => ({WL_APP_NAME: 'Test'}));
jest.mock('@xchainjs/xchain-thorchain', () => ({
  AssetRuneNative: {chain: 'THOR', symbol: 'RUNE'},
  Client: class {
    constructor(config) {
      this.config = config;
      mockClients.push(this);
    }
    async getAddressAsync() {
      return 'thor1sender';
    }
    async transfer() {
      return 'TXID';
    }
  },
}));

const axios = require('axios');
const {getRPCUrl} = require('dok-wallet-blockchain-networks/rpcUrls/rpcUrls');
const {
  ThorChainService,
} = require('dok-wallet-blockchain-networks/service/thorChain');
const {
  ThorChain,
} = require('dok-wallet-blockchain-networks/cryptoChain/chains/ThorChain');

const answers = {
  [`${MIDGARD}/v2/balance/${ADDRESS}`]: {
    coins: [{asset: 'THOR.RUNE', amount: '123'}],
  },
  [`${THORNODE}/thorchain/constants`]: {
    int_64_values: {NativeTransactionFee: 2000000},
  },
  [`${THORNODE}/thorchain/lastblock`]: [{thorchain: 110}],
  [`${MIDGARD}/v2/actions?address=${ADDRESS}&asset=THOR.RUNE&limit=50`]: {
    actions: [
      {
        height: '100',
        date: '1797865727072501758',
        status: 'success',
        in: [
          {
            txID: 'ABC',
            address: ADDRESS,
            coins: [{asset: 'THOR.RUNE', amount: '5'}],
          },
        ],
        out: [{address: 'thor1other'}],
      },
    ],
  },
  [`${MIDGARD}/v2/actions?txid=ABC`]: {
    actions: [{height: '100', in: [{txID: 'ABC'}], out: []}],
  },
};

describe('THORChain nodes', () => {
  beforeEach(() => {
    mockClients.length = 0;
    axios.get.mockReset();
    axios.get.mockImplementation(async url => {
      if (!(url in answers)) {
        throw new Error(`unexpected url ${url}`);
      }
      return {status: 200, data: answers[url]};
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reads the three THORChain nodes from the RPC list', () => {
    expect(getRPCUrl('thorchain_midgard')).toBe(MIDGARD);
    expect(getRPCUrl('thorchain_api')).toBe(THORNODE);
    expect(getRPCUrl('thorchain_rpc')).toBe(RPC);
  });

  // The wallet keeps what it knows; 0 would look as if the money was gone.
  it('fails without an answer for balance and history', async () => {
    axios.get.mockRejectedValue(new Error('timeout'));
    await expect(ThorChainService.getThorBalance(ADDRESS)).rejects.toThrow(
      'timeout',
    );
    await expect(ThorChainService.getThorTransactions(ADDRESS)).rejects.toThrow(
      'timeout',
    );
    await expect(ThorChain().getBalance({address: ADDRESS})).rejects.toThrow();
    await expect(
      ThorChain().getTransactions({address: ADDRESS}),
    ).rejects.toThrow();
  });

  it('reads balance, fee, history and status from those nodes', async () => {
    await expect(ThorChainService.getThorBalance(ADDRESS)).resolves.toEqual({
      status: 200,
      data: '123',
    });
    await expect(ThorChainService.getBaseThorFee()).resolves.toBe(2000000);
    const list = await ThorChainService.getThorTransactions(ADDRESS);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({txhash: 'ABC', confirmations: 10});
    await expect(ThorChainService.getThorTransaction('ABC')).resolves.toEqual(
      expect.objectContaining({txhash: 'ABC'}),
    );
    await expect(ThorChainService.getTransactionStatus('ABC')).resolves.toBe(
      true,
    );
    expect(console.error).not.toHaveBeenCalled();
  });

  it('sends through the RPC list node only', async () => {
    const txid = await ThorChain().send({
      from: 'thor1sender',
      to: 'thor1other',
      amount: '1',
      phrase: 'test phrase',
    });
    expect(txid).toBe('TXID');
    expect(mockClients).toHaveLength(1);
    expect(mockClients[0].config).toMatchObject({
      network: 'mainnet',
      clientUrls: {mainnet: [RPC]},
    });
    expect(Object.keys(mockClients[0].config.clientUrls)).toEqual(['mainnet']);
  });
});

// Answers of Midgard's /v2/actions, cut down.
describe('THORChain history', () => {
  const part = (address, amount, extra) => ({
    address,
    coins: [{asset: 'THOR.RUNE', amount}],
    ...extra,
  });
  const usdt = (address, amount) => ({
    address,
    coins: [{asset: 'TRON.USDT-TR7', amount}],
  });
  const action = extra => ({
    height: '100',
    date: '1798329399109722560',
    status: 'success',
    type: 'send',
    ...extra,
    in: extra.in.map(side => ({txID: 'ABC', ...side})),
  });
  const read = async (...actions) => {
    axios.get.mockImplementation(async url => ({
      data: url.includes('lastblock') ? [{thorchain: 110}] : {actions},
    }));
    const rows = await ThorChain().getTransactions({address: ADDRESS});
    const [row] = rows;
    const {data} = await ThorChain().getTransaction({
      txHash: 'ABC',
      address: ADDRESS,
    });
    return {rows, row, data};
  };
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    [
      'a payment',
      action({in: [part(ADDRESS, '5')], out: [part('thor1other', '5')]}),
      {from: ADDRESS, to: 'thor1other', amount: '5', status: 'SUCCESS'},
    ],
    [
      'a payment the network refused',
      action({
        in: [part(ADDRESS, '5')],
        out: [part('thor1other', '5')],
        metadata: {send: {code: '5', memo: ''}},
      }),
      {from: ADDRESS, to: 'thor1other', amount: '5', status: 'FAILED'},
    ],
    [
      'RUNE that came out of a swap',
      action({
        type: 'swap',
        in: [usdt('TMHL', '5000000000')],
        out: [
          part('thor1affiliate', '7', {affiliate: true}),
          part(ADDRESS, '900'),
        ],
      }),
      {from: 'TMHL', to: ADDRESS, amount: '900', status: 'SUCCESS'},
    ],
    [
      'RUNE paid into a swap',
      action({
        type: 'swap',
        in: [part(ADDRESS, '400')],
        out: [
          part('thor1affiliate', '7', {affiliate: true}),
          usdt('TMHL', '99'),
        ],
      }),
      {from: ADDRESS, to: 'TMHL', amount: '400', status: 'SUCCESS'},
    ],
    [
      'a swap that came back',
      action({
        type: 'refund',
        in: [part(ADDRESS, '11048263933')],
        out: [part(ADDRESS, '11046263933')],
      }),
      {from: ADDRESS, to: ADDRESS, amount: '11048263933', status: 'RETURNED'},
    ],
  ])('shows %s', async (_, item, expected) => {
    const {row, data} = await read(item);
    // Milliseconds as a number: the screens cannot read them as text.
    expect(row).toMatchObject({...expected, date: 1798329399109});
    expect(data).toMatchObject({...expected, date: 1798329399109});
  });

  // A limit order is written with the amount it asks for. What it really paid
  // comes as an action of its own.
  it.each([
    ['still waits', [], []],
    ['was filled', [['swap', '901']], [['901', 'SUCCESS']]],
  ])(
    'never shows what a limit order asks for as received (it %s)',
    async (_, done, expected) => {
      const order = (type, amount) =>
        action({
          type,
          in: [usdt(ADDRESS, '86')],
          out: [part(ADDRESS, amount)],
        });
      const {rows} = await read(
        ...done.map(([type, amount]) => order(type, amount)),
        order('limit_swap', '900'),
      );
      expect(rows.map(({amount, status}) => [amount, status])).toEqual(
        expected,
      );
    },
  );

  it.each([
    ['waits', []],
    ['was filled', ['swap']],
    ['came back', ['refund']],
  ])('shows RUNE paid into a limit order once (it %s)', async (_, done) => {
    const [first, order] = [done[0], 'limit_swap'].map(
      type =>
        type &&
        action({
          type,
          in: [part(ADDRESS, '400')],
          out:
            type === 'refund' ? [part(ADDRESS, '399')] : [usdt(ADDRESS, '9')],
        }),
    );
    const {rows, data} = await read(order, ...(first ? [first] : []));
    const status = done[0] === 'refund' ? 'RETURNED' : 'SUCCESS';
    expect(rows).toMatchObject([{from: ADDRESS, amount: '400', status}]);
    expect(rows).toHaveLength(1);
    expect(data).toMatchObject({amount: '400', status});
  });

  // The call itself does not name the RUNE, or it is the payment already.
  it.each([
    ['without', {address: ADDRESS, coins: []}],
    ['with', part(ADDRESS, '400')],
  ])(
    'shows an open order of a contract once (call %s RUNE)',
    async (_, paid) => {
      const order = {
        type: 'limit_swap',
        in: [part(ADDRESS, '400')],
        out: [usdt(ADDRESS, '9')],
      };
      const call = {type: 'contract', in: [{txID: 'ABC', ...paid}], out: []};
      const {rows} = await read(action(order), action(call));
      expect(rows).toMatchObject([{from: ADDRESS, amount: '400'}]);
      expect(rows).toHaveLength(1);
    },
  );

  it('says "Returned" only once the money is back', async () => {
    const {row} = await read(
      action({
        type: 'refund',
        status: 'pending',
        in: [part(ADDRESS, '400')],
        out: [part(ADDRESS, '399')],
      }),
    );
    expect(row.status).toBe('PENDING');
  });

  it('leaves out an action that moved no RUNE of this address', async () => {
    const {row} = await read(
      action({
        type: 'swap',
        in: [part('thor1other', '400')],
        out: [usdt(ADDRESS, '99')],
      }),
    );
    expect(row).toBeUndefined();
  });

  it('comes without the newest block, too', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    axios.get.mockImplementation(async url => {
      if (url.includes('lastblock')) {
        throw new Error('timeout');
      }
      return {
        data: {
          actions: [action({in: [part(ADDRESS, '5')], out: [part('x', '5')]})],
        },
      };
    });
    await expect(
      ThorChainService.getThorTransactions(ADDRESS),
    ).resolves.toMatchObject([{amount: '5', confirmations: null}]);
  });

  it('knows that a payment failed', async () => {
    const answer = actions =>
      axios.get.mockResolvedValue({data: {actions}}) &&
      ThorChainService.getTransactionStatus('ABC');
    await expect(
      answer([{status: 'success', metadata: {send: {code: '5'}}}]),
    ).resolves.toEqual({status: 'failed'});
    await expect(answer([{status: 'success'}])).resolves.toBe(true);
    await expect(answer([])).resolves.toBe(false);
  });
});
