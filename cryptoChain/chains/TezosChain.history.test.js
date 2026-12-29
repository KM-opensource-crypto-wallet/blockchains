/**
 * The Tezos history: TzKT's answers, cut down. One hash can hold many
 * operations, also of other people, and all of them are in a block already.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/TezosChain.history.test.js
 */
import {TezosChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TezosChain';
import {TZKTAPI} from 'dok-wallet-blockchain-networks/config/tzkt';

jest.mock('@taquito/taquito', () => ({
  RpcInjector: class {},
  TezosToolkit: class {},
}));
jest.mock('@taquito/signer', () => ({InMemorySigner: {}}));
jest.mock('@taquito/utils', () => ({}));
jest.mock('dok-wallet-blockchain-networks/config/tzkt', () => ({
  TZKTAPI: {get: jest.fn()},
}));
jest.mock('dok-wallet-blockchain-networks/helper/tezosTxReview', () => ({}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'http://localhost'),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
}));

const operation = (hash, from, to, amount, status = 'applied') => ({
  hash,
  level: 90,
  timestamp: '2026-12-26T23:39:55Z',
  counter: 99286169,
  sender: {address: from},
  target: {address: to},
  amount,
  status,
});

const load = (operations, head = {level: 100}) => {
  TZKTAPI.get.mockImplementation(async url => {
    if (url === '/v1/head') {
      if (!head) {
        throw new Error('timeout');
      }
      return {data: head};
    }
    return {data: operations};
  });
};
const list = async operations => {
  load(operations);
  return TezosChain().getTransactions({address: 'me'});
};
const page = async (operations, head) => {
  load(operations, head);
  return (await TezosChain().getTransaction({txHash: 'h', address: 'me'})).data;
};

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('asks only for what this address sent or got, newest first', async () => {
  await list([]);
  expect(TZKTAPI.get).toHaveBeenCalledWith('/v1/operations/transactions', {
    params: {
      'anyof.sender.target': 'me',
      'sort.desc': 'id',
      limit: 200,
      select: 'id,hash,level,timestamp,sender,target,amount,status',
    },
  });
});

it('fails without an answer, so the known history stays', async () => {
  await expect(list({error: 'busy'})).rejects.toThrow(
    'The history could not be read',
  );
  TZKTAPI.get.mockRejectedValue(new Error('timeout'));
  await expect(TezosChain().getTransactions({address: 'me'})).rejects.toThrow(
    'timeout',
  );
});

// The list comes newest first, the page oldest first.
it('names the same receiver on the list and on the page', async () => {
  const call = {...operation('h', 'me', 'pool', 0), id: 1};
  const inner = {...operation('h', 'me', 'token', 0), id: 2};
  const [row] = await list([inner, call]);
  expect(row.to).toBe('pool');
  expect((await page([call, inner])).to).toBe('pool');
});

// The answer can end in the middle of a transaction.
it('never shows the sum of a part of a transaction', async () => {
  const swap = [
    operation('swap', 'a', 'me', 1),
    operation('swap', 'me', 'a', 100),
  ];
  const others = Array.from({length: 199}, () =>
    operation('new', 'me', 'b', 2),
  );
  const cut = await list([...others, swap[0]]);
  expect(cut.map(({link}) => link)).toEqual(['new']);
  const whole = await list([...others.slice(2), ...swap]);
  expect(whole.map(({link}) => link)).toEqual(['new', 'swap']);
  expect(whole[1]).toMatchObject({from: 'me', to: 'a', amount: '99'});
});

it.each(['failed', 'backtracked', 'skipped'])(
  'says that an operation the network did not apply has failed (%s)',
  async status => {
    const operations = [operation('h', 'me', 'a', 5, status)];
    const expected = {status: 'FAILED', from: 'me', to: 'a', amount: '5'};
    await expect(list(operations)).resolves.toMatchObject([expected]);
    await expect(page(operations)).resolves.toMatchObject(expected);
  },
);

it('shows the own payment among many of one transaction', async () => {
  const operations = [
    operation('h', 'a', 'b', 900),
    operation('h', 'a', 'me', 5),
  ];
  const expected = {status: 'SUCCESS', from: 'a', to: 'me', amount: '5'};
  await expect(list(operations)).resolves.toMatchObject([expected]);
  await expect(page(operations)).resolves.toMatchObject(expected);
});

it('counts the blocks since the payment', async () => {
  const operations = [operation('h', 'me', 'a', 5)];
  await expect(page(operations)).resolves.toMatchObject({
    blockNumber: 90,
    confirmations: 10,
  });
  // The explorer can be a block ahead of its own head, or not answer.
  await expect(page(operations, {level: 89})).resolves.toMatchObject({
    confirmations: 0,
  });
  await expect(page(operations, null)).resolves.toMatchObject({
    amount: '5',
    confirmations: null,
  });
  const [row] = await list(operations);
  expect(row.confirmations).toBeUndefined();
});

it('gives only the outcome of a transaction that is about others', async () => {
  const data = await page([operation('h', 'a', 'b', 900)]);
  expect(data).toMatchObject({isStatusOnly: true, status: 'SUCCESS'});
  expect(data).not.toHaveProperty('amount');
  await expect(page([])).resolves.toBeNull();
});
