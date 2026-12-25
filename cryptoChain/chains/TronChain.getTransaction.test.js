/**
 * TronChain.getTransaction backs the transaction details page. A TRC-20's
 * page shows only a transfer call to that token's own contract, and the TRX
 * page only TRX amounts; any other transaction gives no data.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/TronChain.getTransaction.test.js
 */
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';
import {TronWeb} from 'tronweb';

jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => ''),
  getRPCUrl: jest.fn(key =>
    key === 'tron_full_host' ? 'http://tron.test' : null,
  ),
}));
jest.mock('dok-wallet-blockchain-networks/service/tronScan', () => ({
  TronScan: {},
}));
jest.mock('tronweb', () => ({TronWeb: jest.fn()}));

const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const USDT_HEX = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
const FAKE_HEX = '41' + '99'.repeat(20);
const OWNER_HEX = '41' + '11'.repeat(20);
const RECEIVER_HEX = '41' + '22'.repeat(20);
const NAMES = {
  [USDT_HEX]: USDT,
  [OWNER_HEX]: 'TOwner',
  [RECEIVER_HEX]: 'TReceiver',
};

const transferData = amount =>
  'a9059cbb' +
  RECEIVER_HEX.slice(2).padStart(64, '0') +
  amount.toString(16).padStart(64, '0');

const contractCall = (contractHex, data) => ({
  type: 'TriggerSmartContract',
  parameter: {
    value: {owner_address: OWNER_HEX, contract_address: contractHex, data},
  },
});

const nodeReturns = (contract, ...results) => {
  const contractRet = results.length ? results[0] : 'SUCCESS';
  TronWeb.mockImplementation(() => ({
    fullNode: {
      instance: {defaults: {}},
      request: jest.fn(async path => {
        if (path === 'wallet/gettransactionbyid') {
          return {
            raw_data: {contract: [contract], timestamp: 1},
            ret: [{contractRet}],
          };
        }
        if (path.endsWith('/transactions')) {
          const row = {
            txID: 'tx',
            raw_data: {contract: [contract], timestamp: 1},
            ret: [{contractRet}],
          };
          return {data: [row]};
        }
        return {};
      }),
    },
    solidityNode: {instance: {defaults: {}}},
    address: {fromHex: hex => NAMES[hex] || `T:${hex}`},
  }));
};

describe('TronChain.getTransaction', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reads a transfer call to the token's own contract on its page", async () => {
    nodeReturns(contractCall(USDT_HEX, transferData(7000000n)));
    const {data} = await TronChain().getTransaction({
      txHash: 'tx',
      contractAddress: USDT,
    });
    expect(data).toMatchObject({
      amount: '7000000',
      from: 'TOwner',
      to: 'TReceiver',
      contractAddress: USDT,
    });
  });

  it('gives no data on a token page for a transfer of another token', async () => {
    nodeReturns(contractCall(FAKE_HEX, transferData(7000000n)));
    expect(
      await TronChain().getTransaction({txHash: 'tx', contractAddress: USDT}),
    ).toEqual({data: null});
  });

  it('gives no data on a token page for a TRX payment', async () => {
    nodeReturns({
      type: 'TransferContract',
      parameter: {
        value: {owner_address: OWNER_HEX, to_address: RECEIVER_HEX, amount: 5},
      },
    });
    expect(
      await TronChain().getTransaction({txHash: 'tx', contractAddress: USDT}),
    ).toEqual({data: null});
  });

  it('shows only TRX amounts on the TRX page', async () => {
    nodeReturns(contractCall(USDT_HEX, transferData(7000000n)));
    const token = await TronChain().getTransaction({txHash: 'tx'});
    expect(token.data).toMatchObject({amount: '', to: USDT});

    nodeReturns({
      type: 'TransferAssetContract',
      parameter: {
        value: {
          owner_address: OWNER_HEX,
          to_address: RECEIVER_HEX,
          asset_name: '31303030303031',
          amount: 900,
        },
      },
    });
    const trc10 = await TronChain().getTransaction({txHash: 'tx'});
    expect(trc10.data.amount).toBe('');

    nodeReturns({
      type: 'TransferContract',
      parameter: {
        value: {owner_address: OWNER_HEX, to_address: RECEIVER_HEX, amount: 5},
      },
    });
    const trx = await TronChain().getTransaction({txHash: 'tx'});
    expect(trx.data).toMatchObject({amount: '5', to: 'TReceiver'});
  });

  // Tron names the reason; the screens know only the outcome.
  it.each([
    ['SUCCESS', 'SUCCESS'],
    ['REVERT', 'FAILED'],
    ['OUT_OF_ENERGY', 'FAILED'],
    [undefined, undefined],
  ])('a result %s is shown as %s, page and list', async (result, status) => {
    nodeReturns(contractCall(USDT_HEX, transferData(7000000n)), result);
    const {data} = await TronChain().getTransaction({txHash: 'tx'});
    expect(data.status).toBe(status);
    const [row] = await TronChain().getTransactions({address: 'TOwner'});
    expect(row.status).toBe(status);
  });
});
