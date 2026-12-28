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
