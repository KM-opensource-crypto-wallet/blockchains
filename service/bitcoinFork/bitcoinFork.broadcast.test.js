/**
 * A signed payment is offered to one server after the other. A lost answer is
 * never hidden behind the refusal of the next server.
 *
 *   npx jest dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork.broadcast.test.js
 */
import {BitcoinFork} from 'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork';
import {PremiumBlockChair} from 'dok-wallet-blockchain-networks/service/bitcoinFork/premiumBlockChair';
import {Mempool} from 'dok-wallet-blockchain-networks/service/bitcoinFork/mempool';
import {BlockCypher} from 'dok-wallet-blockchain-networks/service/bitcoinFork/blockCypher';
import {BlockChair} from 'dok-wallet-blockchain-networks/service/bitcoinFork/blockChair';
import {BlockDaemon} from 'dok-wallet-blockchain-networks/service/bitcoinFork/blockDaemon';

jest.mock(
  'dok-wallet-blockchain-networks/service/bitcoinFork/premiumBlockChair',
  () => ({PremiumBlockChair: {createTransaction: jest.fn()}}),
);
jest.mock('dok-wallet-blockchain-networks/service/bitcoinFork/mempool', () => ({
  Mempool: {createTransaction: jest.fn()},
}));
jest.mock(
  'dok-wallet-blockchain-networks/service/bitcoinFork/blockCypher',
  () => ({BlockCypher: {createTransaction: jest.fn()}}),
);
jest.mock(
  'dok-wallet-blockchain-networks/service/bitcoinFork/blockChair',
  () => ({BlockChair: {createTransaction: jest.fn()}}),
);
jest.mock(
  'dok-wallet-blockchain-networks/service/bitcoinFork/blockDaemon',
  () => ({BlockDaemon: {createTransaction: jest.fn()}}),
);

const TXID = 'ab'.repeat(32);
const LTC = [PremiumBlockChair, Mempool, BlockCypher, BlockChair, BlockDaemon];
const refused = (data = 'sendrawtransaction RPC error: dust') =>
  Object.assign(new Error('Request failed with status code 400'), {
    response: {status: 400, data},
  });
const lost = () => new Error('timeout of 30000ms exceeded');

// One answer per server, the last one for all that are left.
const servers = (...answers) =>
  LTC.forEach((server, index) => {
    const answer = answers[Math.min(index, answers.length - 1)];
    server.createTransaction.mockReset();
    if (answer instanceof Error) {
      server.createTransaction.mockRejectedValue(answer);
    } else {
      server.createTransaction.mockResolvedValue(answer);
    }
  });
const send = () =>
  BitcoinFork.createTransaction({chain: 'ltc', txHex: '00', txid: TXID}).catch(
    e => e,
  );

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('returns the id of the server that took it', async () => {
  servers(refused(), TXID);
  await expect(send()).resolves.toBe(TXID);
  expect(BlockCypher.createTransaction).not.toHaveBeenCalled();
});

it('is refused only when every server refused', async () => {
  servers(refused());
  const error = await send();
  expect(error).toBeInstanceOf(Error);
  expect(error.maybeSent).toBeUndefined();
});

it('may have been sent when the first answer was lost and the others refuse', async () => {
  servers(lost(), refused());
  expect(await send()).toMatchObject({maybeSent: true, txHash: TXID});
});

it('counts an answer without an id as lost', async () => {
  servers(undefined, refused());
  expect(await send()).toMatchObject({maybeSent: true, txHash: TXID});
});

it.each([
  'sendrawtransaction RPC error: {"code":-27,"message":"Transaction already in block chain"}',
  {error: 'txn-already-in-mempool'},
  {error: 'Transaction already in mempool'},
])('is sent when a later server knows it already: %p', async data => {
  servers(lost(), refused(data));
  await expect(send()).resolves.toBe(TXID);
});
