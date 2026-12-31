/**
 * Which backend node addresses may replace the built-in ones.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/rpcUrlFilter.test.js
 */
import {
  filterBackendRpcUrls,
  isEncryptedNodeUrl,
  serverNameOf,
} from 'dok-wallet-blockchain-networks/helper/rpcUrlFilter';

describe('isEncryptedNodeUrl', () => {
  it('accepts https and wss addresses', () => {
    expect(isEncryptedNodeUrl('https://rpc.example.org')).toBe(true);
    expect(isEncryptedNodeUrl('https://rpc.example.org/v1/key')).toBe(true);
    expect(isEncryptedNodeUrl('WSS://xrpl.example.org:51233')).toBe(true);
    expect(isEncryptedNodeUrl('  https://rpc.example.org ')).toBe(true);
  });

  it.each([
    'http://rpc.example.org',
    'ws://rpc.example.org',
    'ftp://rpc.example.org',
    'javascript:alert(1)',
    'rpc.example.org',
    'https://',
    'https:///path',
    '',
    null,
    undefined,
    42,
    {url: 'https://rpc.example.org'},
  ])('refuses %p', value => {
    expect(isEncryptedNodeUrl(value)).toBe(false);
  });
});

describe('filterBackendRpcUrls', () => {
  it('keeps encrypted addresses, lists of them and on/off flags', () => {
    expect(
      filterBackendRpcUrls({
        ethereum: 'https://eth.example.org',
        ripple: 'wss://xrpl.example.org',
        polygon_blockscout: true,
        solana: ['https://a.example.org', 'https://b.example.org'],
      }),
    ).toEqual({
      ethereum: 'https://eth.example.org',
      ripple: 'wss://xrpl.example.org',
      polygon_blockscout: true,
      solana: ['https://a.example.org', 'https://b.example.org'],
    });
  });

  it('leaves out everything else, so the built-in address stays', () => {
    expect(
      filterBackendRpcUrls({
        ethereum: 'http://eth.example.org',
        tron: null,
        ton: '',
        tezos: {mainnet: 'https://tezos.example.org'},
        aptos: 7,
      }),
    ).toEqual({});
  });

  it('drops only the unusable addresses of a list', () => {
    expect(
      filterBackendRpcUrls({
        solana: ['http://a.example.org', 'https://b.example.org', null],
        polkadot: ['ws://c.example.org'],
      }),
    ).toEqual({solana: ['https://b.example.org']});
  });

  it('returns nothing for input that is not a list of entries', () => {
    for (const input of [null, undefined, 'https://x.example.org', [], 5]) {
      expect(filterBackendRpcUrls(input)).toEqual({});
    }
  });
});

// For the logs: many servers have the key of their user in the address.
describe('serverNameOf', () => {
  const KEY = '0123456789abcdef0123456789abcdef';
  it.each([
    [`https://node.example/v3/${KEY}`, 'node.example'],
    [`wss://node.example/${KEY}`, 'node.example'],
    [`https://name:${KEY}@node.example:8545/v3`, 'node.example:8545'],
    [`https://node.example?apikey=${KEY}`, 'node.example'],
    [`https://node.example#${KEY}`, 'node.example'],
    [`https://${KEY}.node.example/rpc`, '….node.example'],
    ['https://eth-mainnet.node.example', 'eth-mainnet.node.example'],
    ['http://127.0.0.1:9', '127.0.0.1:9'],
    ['http://[::1]:8545/x', '[::1]:8545'],
  ])('%s', (url, name) => {
    expect(serverNameOf(url)).toBe(name);
  });

  it.each([[undefined], [null], [''], [KEY], [{url: KEY}]])(
    'names no server for %p',
    url => {
      expect(serverNameOf(url)).toBe('unknown server');
    },
  );
});
