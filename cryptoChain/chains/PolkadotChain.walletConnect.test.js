/**
 * WalletConnect polkadot_signTransaction network check: the review
 * (describeWalletConnectCall) and the signer (sendRawTransaction) both read
 * the payload's genesisHash through the real `Hash` codec, so a JSON byte
 * array names the same network as its hex string. Anything that is not the
 * connected chain's genesis (another hash, an array of another hash, a value
 * that cannot be read, no value) is another network: the review says so and
 * the signer refuses before anything is signed.
 *
 * Runner: repo jest.config.js (RN preset), like PolkadotChain.rpc.test.js.
 * The api is a test double; only its registry's `Hash` type is real.
 */
import {TypeRegistry} from '@polkadot/types';
import {hexToU8a} from '@polkadot/util';

const PROXY_URL = 'https://api.test/rpc/polkadot';
const FREE_1 = 'https://free1.test';

jest.mock('@polkadot/api', () => ({
  ApiPromise: {create: jest.fn()},
  WsProvider: jest.fn(),
}));

jest.mock(
  'dok-wallet-blockchain-networks/rpcUrls/polkadotHttpProvider',
  () => ({
    PolkadotHttpProvider: jest.fn(function PolkadotHttpProvider(url) {
      this.url = url;
    }),
  }),
);

jest.mock('@polkadot/keyring', () => ({
  Keyring: jest.fn(() => ({
    addFromSeed: jest.fn(() => ({address: 'signer-address'})),
  })),
}));

jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(value => value),
  parseBalance: jest.fn(value => value),
  getExplorerTxUrl: jest.fn(),
}));

jest.mock('dok-wallet-blockchain-networks/service/PolkadotScan', () => ({
  PolkadotScan: {},
}));

jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => PROXY_URL),
  getFreeRPCUrl: jest.fn(() => [FREE_1]),
}));

const {ApiPromise} = require('@polkadot/api');

const POLKADOT_GENESIS =
  '0x91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3';
const KUSAMA_GENESIS =
  '0xb0a8d493285c2df73290dfb7e61f870f17b41801197a149ca93654499ea3dafe';
const PRIVATE_KEY = 'ab'.repeat(32);
const ANOTHER_NETWORK = /another network/;

// What a dApp sends over JSON-RPC when it passes the hash as bytes.
const asJsonArray = hex => Array.from(hexToU8a(hex));

const realRegistry = new TypeRegistry();

const decodedCall = {
  section: 'balances',
  method: 'transferKeepAlive',
  args: [{toString: () => '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5'}],
  meta: {args: [{name: {toString: () => 'dest'}}]},
  toHex: () => '0x0503001234',
};

/**
 * An ApiPromise double connected to Polkadot. The registry's `Hash` is the
 * real codec; `Call` and `ExtrinsicPayload` are stubs so a test can see
 * whether anything was decoded or signed.
 */
const fakeApi = () => {
  const sign = jest.fn(() => ({signature: '0xsig'}));
  const api = {
    genesisHash: realRegistry.createType('Hash', POLKADOT_GENESIS),
    registry: {
      signedExtensions: ['CheckNonce'],
      setSignedExtensions: jest.fn(),
      chainDecimals: [10],
      chainTokens: ['DOT'],
      createType: jest.fn((type, value) => {
        if (type === 'Hash') {
          return realRegistry.createType('Hash', value);
        }
        if (type === 'Call') {
          return decodedCall;
        }
        if (type === 'ExtrinsicPayload') {
          return {sign};
        }
        throw new Error(`unexpected type ${type}`);
      }),
    },
    disconnect: jest.fn().mockResolvedValue(undefined),
  };
  api.sign = sign;
  return api;
};

const routeCreate = byUrl => {
  ApiPromise.create.mockImplementation(async ({provider}) => {
    const entry = byUrl[provider.url];
    if (!entry) {
      throw new Error(`no fake api for ${provider.url}`);
    }
    return entry;
  });
};

// apiCache lives at module scope, so every test gets a fresh module.
const loadChain = () => {
  let PolkadotChain;
  jest.isolateModules(() => {
    ({
      PolkadotChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain'));
  });
  return PolkadotChain();
};

const request = genesisHash => ({
  transactionPayload: {
    address: '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5',
    method: '0x0503001234',
    nonce: '0x00000000',
    tip: '0x00000000000000000000000000000000',
    specVersion: '0x00000001',
    transactionVersion: '0x00000001',
    blockHash: POLKADOT_GENESIS,
    era: '0x00',
    signedExtensions: ['CheckGenesis', 'CheckNonce'],
    version: 4,
    ...(genesisHash !== undefined && {genesisHash}),
  },
});

const createdTypes = api => api.registry.createType.mock.calls.map(c => c[0]);

let proxyApi;
let freeApi;

const realWarn = console.warn;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  // loadChain re-requires the real @polkadot/util in an isolated registry,
  // which its duplicate-package check reports; every other warning stays.
  jest.spyOn(console, 'warn').mockImplementation((...args) => {
    if (!String(args[0]).includes('has multiple versions')) {
      realWarn(...args);
    }
  });
  proxyApi = fakeApi();
  freeApi = fakeApi();
  routeCreate({[PROXY_URL]: proxyApi, [FREE_1]: freeApi});
});

afterEach(() => {
  console.log.mockRestore();
  console.error.mockRestore();
  console.warn.mockRestore();
});

describe('describeWalletConnectCall: network of the payload', () => {
  it('decodes a request whose string genesis is the connected chain', async () => {
    const chain = loadChain();
    await expect(
      chain.describeWalletConnectCall({
        signTypeData: request(POLKADOT_GENESIS),
      }),
    ).resolves.toEqual({
      section: 'balances',
      method: 'transferKeepAlive',
      args: ['15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5'],
      argNames: ['dest'],
      decimals: 10,
      symbol: 'DOT',
    });
  });

  it('accepts the connected genesis in upper-case hex', async () => {
    const chain = loadChain();
    const upper = `0x${POLKADOT_GENESIS.slice(2).toUpperCase()}`;
    const decoded = await chain.describeWalletConnectCall({
      signTypeData: request(upper),
    });
    expect(decoded?.section).toBe('balances');
  });

  it('accepts the connected genesis sent as a JSON byte array', async () => {
    const chain = loadChain();
    const decoded = await chain.describeWalletConnectCall({
      signTypeData: request(asJsonArray(POLKADOT_GENESIS)),
    });
    expect(decoded?.section).toBe('balances');
    expect(decoded?.otherNetwork).toBeUndefined();
  });

  it('reports another network for a string genesis of another chain', async () => {
    const chain = loadChain();
    await expect(
      chain.describeWalletConnectCall({signTypeData: request(KUSAMA_GENESIS)}),
    ).resolves.toEqual({otherNetwork: true});
    expect(createdTypes(proxyApi)).not.toContain('Call');
  });

  it('reports another network for a byte-array genesis of another chain', async () => {
    const chain = loadChain();
    await expect(
      chain.describeWalletConnectCall({
        signTypeData: request(asJsonArray(KUSAMA_GENESIS)),
      }),
    ).resolves.toEqual({otherNetwork: true});
    expect(createdTypes(proxyApi)).not.toContain('Call');
  });

  it.each([
    ['a 31-byte array', asJsonArray(POLKADOT_GENESIS).slice(0, 31)],
    ['a 33-byte array', [...asJsonArray(POLKADOT_GENESIS), 0]],
    ['a short hex string', POLKADOT_GENESIS.slice(0, 34)],
    ['a non-hex string', 'polkadot'],
    ['an array of non-bytes', ['a', 'b']],
    ['an object', {hash: POLKADOT_GENESIS}],
    ['a number', 1],
    ['an empty string', ''],
    ['an empty array', []],
    ['null', null],
    ['no genesis at all', undefined],
  ])(
    'reports another network for a genesis that is %s',
    async (_label, value) => {
      const chain = loadChain();
      await expect(
        chain.describeWalletConnectCall({signTypeData: request(value)}),
      ).resolves.toEqual({otherNetwork: true});
      expect(createdTypes(proxyApi)).not.toContain('Call');
      // An answer about the request, not a node failure.
      expect(proxyApi.disconnect).not.toHaveBeenCalled();
    },
  );
});

describe('sendRawTransaction: refuses a payload for another network', () => {
  it('signs a request whose string genesis is the connected chain', async () => {
    const chain = loadChain();
    const signTypeData = request(POLKADOT_GENESIS);
    await expect(
      chain.sendRawTransaction({signTypeData, privateKey: PRIVATE_KEY}),
    ).resolves.toEqual({id: 1, signature: '0xsig'});
    expect(proxyApi.registry.createType).toHaveBeenCalledWith(
      'ExtrinsicPayload',
      {...signTypeData.transactionPayload, tip: '0'},
      {version: 4},
    );
    expect(proxyApi.sign).toHaveBeenCalledTimes(1);
  });

  it('signs a request whose genesis is the connected chain as a byte array', async () => {
    const chain = loadChain();
    await expect(
      chain.sendRawTransaction({
        signTypeData: request(asJsonArray(POLKADOT_GENESIS)),
        privateKey: PRIVATE_KEY,
      }),
    ).resolves.toEqual({id: 1, signature: '0xsig'});
    expect(proxyApi.sign).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a string genesis of another chain', KUSAMA_GENESIS],
    ['a byte-array genesis of another chain', asJsonArray(KUSAMA_GENESIS)],
    ['an unreadable genesis', asJsonArray(POLKADOT_GENESIS).slice(0, 31)],
    ['a non-hex string genesis', 'polkadot'],
    ['an object genesis', {hash: POLKADOT_GENESIS}],
    ['no genesis', undefined],
  ])('throws for %s and signs nothing', async (_label, value) => {
    const chain = loadChain();
    await expect(
      chain.sendRawTransaction({
        signTypeData: request(value),
        privateKey: PRIVATE_KEY,
      }),
    ).rejects.toThrow(ANOTHER_NETWORK);

    for (const api of [proxyApi, freeApi]) {
      expect(api.sign).not.toHaveBeenCalled();
      expect(createdTypes(api)).not.toContain('ExtrinsicPayload');
      // Refused before the shared registry is touched.
      expect(api.registry.setSignedExtensions).not.toHaveBeenCalled();
    }
  });

  it('does not drop the connection or retry another endpoint on a refusal', async () => {
    const chain = loadChain();
    await expect(
      chain.sendRawTransaction({
        signTypeData: request(asJsonArray(KUSAMA_GENESIS)),
        privateKey: PRIVATE_KEY,
      }),
    ).rejects.toThrow(ANOTHER_NETWORK);
    expect(ApiPromise.create).toHaveBeenCalledTimes(1);
    expect(proxyApi.disconnect).not.toHaveBeenCalled();
  });
});
