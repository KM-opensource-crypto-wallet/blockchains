/**
 * Etherscan and BlockScout answer an address without payments with status 0
 * and an empty list. That is an answer; a text in its place is an error. The
 * smaller explorers must not turn a wrong answer into an empty list either.
 *
 *   npx jest dok-wallet-blockchain-networks/service/evmExplorers.test.js
 */
import {
  EtherScanAPI,
  EtherScanAPIFree,
} from 'dok-wallet-blockchain-networks/config/etherScan';
import {BlockScoutAPI} from 'dok-wallet-blockchain-networks/config/blockScout';
import {EtherScan} from 'dok-wallet-blockchain-networks/service/etherScan';
import {BlockScout} from 'dok-wallet-blockchain-networks/service/blockScout';

import {VicScanAPI} from 'dok-wallet-blockchain-networks/config/vicScan';
import {EthereumClassicScanAPI} from 'dok-wallet-blockchain-networks/config/EthereumClassicScan';
import {EthereumPowScanAPI} from 'dok-wallet-blockchain-networks/config/EthereumPowScan';
import {VicScan} from 'dok-wallet-blockchain-networks/service/vicScan';
import {EthereumClassicScan} from 'dok-wallet-blockchain-networks/service/EthereumClassicScan';
import {EthereumPowScan} from 'dok-wallet-blockchain-networks/service/ethereumPowScan';

jest.mock('dok-wallet-blockchain-networks/config/etherScan', () => ({
  EtherScanAPI: {get: jest.fn()},
  EtherScanAPIFree: {get: jest.fn()},
}));
jest.mock('dok-wallet-blockchain-networks/config/blockScout', () => ({
  BlockScoutAPI: {get: jest.fn()},
}));

jest.mock('dok-wallet-blockchain-networks/config/vicScan', () => ({
  VicScanAPI: {get: jest.fn()},
}));
jest.mock('dok-wallet-blockchain-networks/config/EthereumClassicScan', () => ({
  EthereumClassicScanAPI: {get: jest.fn()},
}));
jest.mock('dok-wallet-blockchain-networks/config/EthereumPowScan', () => ({
  EthereumPowScanAPI: {get: jest.fn()},
}));

const answerWith = result => {
  const resp = {status: 200, data: {status: '0', message: 'NOTOK', result}};
  [EtherScanAPI, EtherScanAPIFree, BlockScoutAPI].forEach(api =>
    api.get.mockReset().mockResolvedValue(resp),
  );
};
const EXPLORERS = [
  ['Etherscan', EtherScan],
  ['BlockScout', BlockScout],
];

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => console.error.mockRestore());

it.each(EXPLORERS)('%s: no payments is an empty list', async (_, explorer) => {
  answerWith([]);
  const resp = await explorer.getTransactions({
    address: '0x1',
    chain_name: 'ethereum',
  });
  expect(resp.data).toEqual([]);
});

it.each(EXPLORERS)('%s: a refusal is no list', async (_, explorer) => {
  answerWith('Max rate limit reached');
  const data = await explorer
    .getTransactions({address: '0x1', chain_name: 'ethereum'})
    .then(
      resp => resp?.data,
      () => null,
    );
  expect(Array.isArray(data)).toBe(false);
});

it.each([
  ['VicScan', VicScan, VicScanAPI, {data: []}],
  [
    'Ethereum Classic',
    EthereumClassicScan,
    EthereumClassicScanAPI,
    {items: []},
  ],
  [
    'Ethereum PoW',
    EthereumPowScan,
    EthereumPowScanAPI,
    {code: '0', data: [{transactionList: []}]},
  ],
  [
    'Ethereum PoW without a list',
    EthereumPowScan,
    EthereumPowScanAPI,
    {code: '0', data: []},
  ],
])('%s: only a list is a history', async (_, explorer, api, empty) => {
  const read = async data => {
    api.get.mockResolvedValue({status: 200, data});
    return (await explorer.getTransactions({address: '0x1'}))?.data;
  };
  expect(await read(empty)).toEqual([]);
  for (const wrong of ['<html></html>', {code: '50011', data: null}, {}]) {
    expect(await read(wrong)).toBeUndefined();
  }
});

// Listed, such a payment looks failed and takes the saved one, with its
// Speed up and Cancel, off the list.
it.each([
  [
    'VicScan',
    VicScan,
    VicScanAPI,
    {
      data: [
        {hash: '0xa', timestamp: null},
        {hash: '0xb', timestamp: 1},
      ],
    },
  ],
  [
    'Ethereum Classic',
    EthereumClassicScan,
    EthereumClassicScanAPI,
    {
      items: [
        {hash: '0xa', result: 'pending', timestamp: null, block_number: null},
        {hash: '0xb', status: 'ok', timestamp: '2026-12-28T00:00:00Z'},
      ],
    },
  ],
  [
    'Ethereum PoW',
    EthereumPowScan,
    EthereumPowScanAPI,
    {
      code: '0',
      data: [
        {
          transactionList: [
            {txId: '0xa', state: 'pending'},
            {txId: '0xb', state: 'success'},
          ],
        },
      ],
    },
  ],
])(
  '%s: leaves out a payment without a block',
  async (_, explorer, api, data) => {
    api.get.mockResolvedValue({status: 200, data});
    const resp = await explorer.getTransactions({address: '0x1'});
    expect(resp.data.map(({hash}) => hash)).toEqual(['0xb']);
  },
);

// Seen in its public list: from 1e21 on it writes an amount with an exponent.
it.each([
  ['VIC', null],
  ['a token', '0x3'],
])('VicScan: reads a large amount of %s', async (_, contractAddress) => {
  const row = value => ({value, timestamp: 1798400000, status: 'success'});
  VicScanAPI.get.mockResolvedValue({
    status: 200,
    data: {data: [row('1.09e+24'), row('999000000000000000000')]},
  });
  const {data} = await VicScan.getTransactions({
    address: '0x1',
    contractAddress,
  });
  expect(data.map(({value}) => BigInt(value))).toEqual([
    1090000n * 10n ** 18n,
    999n * 10n ** 18n,
  ]);
});
