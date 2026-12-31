/**
 * @jest-environment node
 *
 * TronChain: a token contract that refuses a payment without failing. The
 * transaction succeeds, but the contract answers "false" and writes no event.
 * USDT answers "false" for a good payment too, so the answer alone says
 * nothing. With the real tronweb and faked node answers.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/TronChain.tokenNotMoved.test.js
 */
import {TronWeb} from 'tronweb';
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';
import {rpcSessionAdapter} from 'dok-wallet-blockchain-networks/rpcUrls/rpcSession';

jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => 'http://premium.test'),
  getRPCUrl: jest.fn(() => 'http://free.test'),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  rpcSessionAdapter: jest.fn(),
  buildScanProxyUrl: jest.fn(() => 'http://scan.test'),
  buildRpcProxyUrl: jest.fn(() => 'http://scan.test'),
}));

const ME = TronWeb.address.fromPrivateKey('1f'.repeat(32));
const OTHER = TronWeb.address.fromPrivateKey('2e'.repeat(32));
const TOKEN = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const TXID = 'ab'.repeat(32);
const hex = address => TronWeb.address.toHex(address);
const word = value => String(value).padStart(64, '0');
const NO = word(0);
const YES = word(1);

const transferEvent = {
  address: hex(TOKEN).slice(2),
  topics: [
    'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
    word(hex(ME).slice(2)),
    word(hex(OTHER).slice(2)),
  ],
  data: word('4c4b40'),
};
const infoOf = ({result = NO, log, receipt = 'SUCCESS'}) => ({
  id: TXID,
  fee: 345000,
  blockNumber: 100,
  contractResult: [result],
  contract_address: hex(TOKEN),
  receipt: {energy_usage_total: 13000, result: receipt},
  ...(log && {log}),
});

let info;
beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  rpcSessionAdapter.mockImplementation(async config => {
    const path = String(config.url);
    const data = path.includes('gettransactioninfobyid')
      ? info
      : path.includes('gettransactionbyid')
      ? {
          txID: TXID,
          ret: [{contractRet: info.receipt.result}],
          raw_data: {
            timestamp: 1,
            contract: [
              {
                type: 'TriggerSmartContract',
                parameter: {
                  value: {
                    owner_address: hex(ME),
                    contract_address: hex(TOKEN),
                    data: `a9059cbb${word(hex(OTHER).slice(2))}${word(
                      '4c4b40',
                    )}`,
                  },
                },
              },
            ],
          },
        }
      : {block_header: {raw_data: {number: 120}}};
    return {data, status: 200, statusText: 'OK', headers: {}, config};
  });
});
afterEach(() => {
  jest.restoreAllMocks();
});

const wait = isToken =>
  TronChain().waitForConfirmation({
    transaction: {txid: TXID, ...(isToken && {isToken})},
    interval: 1,
    retries: 2,
  });
const page = async () =>
  (await TronChain().getTransaction({txHash: TXID, contractAddress: TOKEN}))
    .data;

it('is a failed payment when the contract says "false" and writes no event', async () => {
  info = infoOf({});
  await expect(wait(true)).resolves.toEqual({
    status: 'failed',
    message: expect.stringMatching(/the token did not move/),
  });
  await expect(page()).resolves.toMatchObject({
    status: 'FAILED',
    amount: '5000000',
    to: OTHER,
  });
});

it.each([
  ['USDT, which says "false"', {log: [transferEvent]}],
  ['a normal token', {log: [transferEvent], result: YES}],
  ['a token without events that says "true"', {result: YES}],
  ['a token without events that says nothing', {result: ''}],
  [
    'a token whose events come from another contract',
    {log: [{...transferEvent, address: hex(OTHER).slice(2)}]},
  ],
])('is sent: %s', async (_, answer) => {
  info = infoOf(answer);
  await expect(wait(true)).resolves.toMatchObject({id: TXID});
  await expect(page()).resolves.toMatchObject({status: 'SUCCESS'});
});

// A swap, an approval, staking: their answers mean other things.
it('is sent when it is no token payment', async () => {
  info = infoOf({});
  await expect(wait(false)).resolves.toMatchObject({id: TXID});
});

it('stays a failed transaction when the network says so', async () => {
  info = infoOf({receipt: 'REVERT'});
  await expect(wait(true)).resolves.toEqual({status: 'failed', err: 'REVERT'});
});
