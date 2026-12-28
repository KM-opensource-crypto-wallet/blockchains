/**
 * Balances, histories and the delegation check when a node or the explorer
 * does not answer: the next node is asked, and without any answer it is an
 * error, never 0, an empty history or "not delegated".
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.unread.test.js
 */
import {makeError} from 'ethers';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';
import {EvmServices} from 'dok-wallet-blockchain-networks/service/evmServices';
import {loadStakingBalance} from 'dok-wallet-blockchain-networks/service/coinStaking';
import {showToast} from 'utils/toast';

// What each node answers: {url: {method: value or error}}.
let mockNodes;
jest.mock('ethers', () => {
  const actual = jest.requireActual('ethers');
  const answer = (url, method) => {
    const value = mockNodes[url]?.[method];
    if (value === undefined || value instanceof Error) {
      throw value ?? new Error('timeout');
    }
    return value;
  };
  class JsonRpcProvider {
    constructor(fetchRequest) {
      this.url = fetchRequest.url;
    }
    async getBalance() {
      return answer(this.url, 'getBalance');
    }
    async getCode() {
      return answer(this.url, 'getCode');
    }
    async call() {
      return answer(this.url, 'call');
    }
    async getTransaction() {
      return answer(this.url, 'getTransaction');
    }
    async getTransactionReceipt() {
      return answer(this.url, 'getTransactionReceipt');
    }
    async resolveName(name) {
      return name;
    }
  }
  return {...actual, JsonRpcProvider};
});
jest.mock('redux/store', () => ({store: {dispatch: jest.fn()}}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => ''),
  getPremiumRPCUrl: jest.fn(() => ''),
  getFreeRPCUrl: jest.fn(() => ['https://a.test', 'https://b.test']),
}));

const ME = '0x1B0e765F6224C21223AeA2af16c1C46E38885a40';
const TOKEN = '0xc3d688B66703497DAA19211EEdff47f25384cdc3';
const [A, B] = ['https://a.test', 'https://b.test'];
const chain = () => EVMChain('ethereum');
const word = value => `0x${value.toString(16).padStart(64, '0')}`;
const tokenBalance = () =>
  chain().getTokenBalance({address: ME, contractAddress: TOKEN});

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockNodes = {};
  delete EvmServices.ethereum;
});
afterEach(() => jest.restoreAllMocks());

describe('the balance', () => {
  it('comes from the next node when the first gives no answer', async () => {
    mockNodes[B] = {getBalance: 7n};
    expect(String(await chain().getBalance({address: ME}))).toBe('7');
  });

  it('is an error without an answer', async () => {
    await expect(chain().getBalance({address: ME})).rejects.toThrow();
  });
});

describe('the balance of a token', () => {
  it('is what a node says', async () => {
    mockNodes[B] = {call: word(9)};
    expect(String(await tokenBalance())).toBe('9');
  });

  it('is an error without an answer', async () => {
    await expect(tokenBalance()).rejects.toThrow();
  });

  // A contract that was never deployed there, as a wrong custom token.
  it('is 0 when all nodes say that there is no such token', async () => {
    mockNodes = {[A]: {call: '0x'}, [B]: {call: '0x'}};
    expect(String(await tokenBalance())).toBe('0');
  });

  // What ethers throws for `{"id": null, "error": …}` with HTTP 200.
  it('is an error when the answers belong to no request', async () => {
    const strange = makeError('missing response for request', 'BAD_DATA', {
      value: [{id: null, error: {code: -32005, message: 'rate limit'}}],
    });
    mockNodes = {[A]: {call: strange}, [B]: {call: strange}};
    await expect(tokenBalance()).rejects.toThrow();
  });

  it('is an error when one node says so and the other does not answer', async () => {
    mockNodes[A] = {call: '0x'};
    await expect(tokenBalance()).rejects.toThrow();
  });
});

describe('the history', () => {
  it.each([
    ['the explorer fails', async () => Promise.reject(new Error('timeout'))],
    ['the explorer sends no list', async () => ({status: 200})],
  ])('is an error with the saved payments when %s', async (_, request) => {
    EvmServices.ethereum = {getTransactions: request};
    await expect(
      chain().getTransactions({address: ME, pendingTransactions: []}),
    ).rejects.toMatchObject({savedPayments: []});
    await expect(
      chain().getTokenTransactions({
        address: ME,
        contractAddress: TOKEN,
        decimal: 6,
        pendingTransactions: [],
      }),
    ).rejects.toMatchObject({savedPayments: []});
  });

  // Anyone can make a token write such a row, with a look-alike receiver.
  it('leaves out a token transfer of 0', async () => {
    const row = (hash, value) => ({
      hash,
      from: ME,
      to: '0x1111000000000000000000000000000000001111',
      value,
      contractAddress: TOKEN,
      timeStamp: '1700000000',
      nonce: '1',
      confirmations: '3',
      input: 'deprecated',
      functionName: '',
    });
    EvmServices.ethereum = {
      getTransactions: async () => ({
        data: [row('0x01', '0'), row('0x02', '5000000')],
      }),
    };
    const list = await chain().getTokenTransactions({
      address: ME,
      contractAddress: TOKEN,
      decimal: 6,
      pendingTransactions: [],
    });
    expect(list.map(({amount}) => amount)).toEqual(['5000000']);
  });

  it('names the waiting payments no node gave an answer for', async () => {
    const pendingTransactions = [{hash: '0x11', date: '2026-12-27'}];
    const unread = () =>
      Promise.all(
        [
          chain().getTransactions({address: ME, pendingTransactions}),
          chain().getTokenTransactions({
            address: ME,
            contractAddress: TOKEN,
            decimal: 6,
            pendingTransactions,
          }),
        ].map(asked =>
          asked.then(
            rows => rows,
            e => e.unreadHashes,
          ),
        ),
      );
    EvmServices.ethereum = {getTransactions: async () => ({status: 200})};
    mockNodes = {};
    expect(await unread()).toEqual([['0x11'], ['0x11']]);
    // One node says that it does not know it: that is an answer.
    mockNodes = {[B]: {getTransaction: null, getTransactionReceipt: null}};
    expect(await unread()).toEqual([[], []]);
    // The same on a network without an explorer.
    delete EvmServices.ethereum;
    expect(await unread()).toEqual([[], []]);
    mockNodes = {};
    expect(await unread()).toEqual([['0x11'], ['0x11']]);
  });

  it('is empty when the explorer says so, or when there is none', async () => {
    const read = () =>
      chain().getTransactions({address: ME, pendingTransactions: []});
    await expect(read()).resolves.toEqual([]);
    EvmServices.ethereum = {
      getTransactions: async () => ({status: 200, data: []}),
    };
    await expect(read()).resolves.toEqual([]);
  });
});

describe('the delegation check', () => {
  const code = `0xef0100${TOKEN.slice(2).toLowerCase()}`;

  it('asks the next node', async () => {
    mockNodes[B] = {getCode: code};
    await expect(chain().checkDelegation({address: ME})).resolves.toEqual({
      isDelegated: true,
      contractAddress: TOKEN.toLowerCase(),
    });
  });

  it('says when nobody answered', async () => {
    await expect(chain().checkDelegation({address: ME})).resolves.toMatchObject(
      {error: true},
    );
  });
});

// Every refresh asks a network's own coin for what is staked. These networks
// cannot tell, and that is no failure of the node the user has set.
it('has nothing staked in the own coin, and blames no node for it', async () => {
  const nativeCoin = EVMChain('ethereum', undefined, 'https://my-node.test');
  const {stakingBalance, isUnread} = await loadStakingBalance({
    nativeCoin: {
      getStakingBalance: () => nativeCoin.getStakingBalance?.({address: ME}),
    },
    coin: {type: 'coin', chain_name: 'ethereum', symbol: 'ETH', decimal: 18},
  });
  expect({stakingBalance, isUnread}).toEqual({
    stakingBalance: 0,
    isUnread: false,
  });
  expect(showToast).not.toHaveBeenCalled();
  expect(console.error).not.toHaveBeenCalled();
});
