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
jest.mock('utils/wlData', () => ({WL_APP_NAME: 'Test'}), {virtual: true});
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
  [`${MIDGARD}/v2/actions?address=${ADDRESS}&asset=THOR.RUNE&limit=20`]: {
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
