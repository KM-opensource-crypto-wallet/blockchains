/**
 * EVMChain.isValidName: the services that turn a name into an address are
 * asked for a name only, not for whatever else is in the address field.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.names.test.js
 */
import axios from 'axios';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';

const mockResolveName = jest.fn();
jest.mock('ethers', () => {
  const actual = jest.requireActual('ethers');
  class JsonRpcProvider {
    resolveName(name) {
      return mockResolveName(name);
    }
  }
  return {...actual, JsonRpcProvider};
});
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => ''),
  getPremiumRPCUrl: jest.fn(() => ''),
  getFreeRPCUrl: jest.fn(() => ['https://a.test']),
}));

const ADDRESS = '0x1B0e765F6224C21223AeA2af16c1C46E38885a40';
const PHRASE =
  'abandon ability able about above absent absorb abstract absurd abuse access accident';
const KEY = 'ab'.repeat(32);

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(axios, 'get').mockResolvedValue({data: {address: ADDRESS}});
  mockResolveName.mockReset().mockResolvedValue(ADDRESS);
});
afterEach(() => jest.restoreAllMocks());

it.each([
  ['alice.bnb', 'bnb'],
  ['Alice.BNB', 'BNB'],
  ['pay.alice.bnb', 'bnb'],
  ['a-long-name-with-numbers-2024.bnb', 'bnb'],
  ['007.arb', 'arb'],
  ['four.meme', 'meme'],
  ['支付.bnb', 'bnb'],
  ['🦊🦊.bnb', 'bnb'],
])('BNB Smart Chain asks for %s', async (name, tld) => {
  expect(await EVMChain('binance_smart_chain').isValidName({name})).toBe(
    ADDRESS,
  );
  expect(axios.get.mock.calls).toEqual([
    [expect.any(String), {params: {domain: name, tld}}],
  ]);
});

it.each(['vitalik.eth', 'pay.vitalik.eth', 'name.xyz', '_test.eth'])(
  'Ethereum asks for %s',
  async name => {
    expect(await EVMChain('ethereum').isValidName({name})).toBe(ADDRESS);
    expect(mockResolveName).toHaveBeenCalledWith(name);
  },
);

// The answer comes from a server: it must be an address that can receive.
it.each([
  ['a text', 'not found'],
  ['an address with a character missing', ADDRESS.slice(0, -1)],
  ['the address of zeros', `0x${'0'.repeat(40)}`],
  ['another type', {address: ADDRESS}],
  ['nothing', undefined],
])('takes no answer that is %s', async (_, address) => {
  axios.get.mockResolvedValue({data: {address}});
  mockResolveName.mockResolvedValue(address);
  expect(
    await EVMChain('binance_smart_chain').isValidName({name: 'alice.bnb'}),
  ).toBeNull();
  expect(
    await EVMChain('ethereum').isValidName({name: 'vitalik.eth'}),
  ).toBeNull();
  expect(axios.get).toHaveBeenCalledTimes(1);
  expect(mockResolveName).toHaveBeenCalledTimes(1);
});

describe.each(['binance_smart_chain', 'ethereum'])('%s', chain_name => {
  it.each([
    ['a phrase', PHRASE],
    ['a phrase with dots', PHRASE.split(' ').join('.')],
    ['a phrase on several lines', PHRASE.split(' ').join('\n')],
    ['a key', KEY],
    ['a key with 0x', `0x${KEY}`],
    ['a key and a dot', `${KEY}.`],
    ['a key and an ending', `${KEY}.bnb`],
    ['an address with a character missing', ADDRESS.slice(0, -1)],
    ['a Hedera account', '0.0.1234'],
    ['a Hedera account with its check letters', '0.0.1234-abcde'],
    ['a mail address', 'alice@example.com'],
    ['a link', 'https://example.com/alice'],
    ['a sentence', 'Send it to Alice. Thanks.'],
    ['a word', 'alice'],
    ['a dot in front', '.bnb'],
    ['two dots', 'alice..bnb'],
    ['a very long text', `${'a'.repeat(60)}.`.repeat(5) + 'bnb'],
    ['nothing', ''],
    ['no text', undefined],
  ])('asks nobody about %s', async (_, name) => {
    expect(await EVMChain(chain_name).isValidName({name})).toBeNull();
    expect(axios.get).not.toHaveBeenCalled();
    expect(mockResolveName).not.toHaveBeenCalled();
  });
});
