/**
 * The WalletConnect library can send usage statistics to its maker: at a start,
 * and when a connection failed. Beside every encrypted message it also names the
 * kind of request, the network, the contract and the transaction, readable for
 * its server. The wallet sends none of this. The library is the real one here,
 * so that an update of it that sends again is noticed.
 *
 *   npx jest dok-wallet-blockchain-networks/service/walletconnect.noStatistics.test.js
 */
import {Core} from '@walletconnect/core';
import {SignClient} from '@walletconnect/sign-client';
import {WalletKit} from '@reown/walletkit';
import {initWalletConnect} from 'dok-wallet-blockchain-networks/service/walletconnect';

const mockSaved = new Map();

jest.mock('redux/store', () => ({
  store: {dispatch: jest.fn(), getState: jest.fn(() => ({}))},
}));
jest.mock('security/walletConnectStorage', () => ({
  openWalletConnectStorage: async () => ({
    getKeys: async () => [...mockSaved.keys()],
    getEntries: async () => [...mockSaved.entries()],
    getItem: async key => mockSaved.get(key),
    setItem: async (key, value) => mockSaved.set(key, value),
    removeItem: async key => mockSaved.delete(key),
  }),
}));
// Its network connection is not needed here.
jest.mock('@reown/walletkit', () => ({WalletKit: {init: jest.fn()}}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice',
  () => ({}),
);
jest.mock('dok-wallet-blockchain-networks/redux/wallets/walletsSlice', () => ({
  removeWalletConnectSession: jest.fn(),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('utils/logger', () => ({logWalletConnectEvent: jest.fn()}), {
  virtual: true,
});

const savedEvents = () =>
  [...mockSaved].filter(([key]) => key.includes('event-client'));

// What the library does at a start, and when a connection failed.
const startAndFail = async core => {
  // As in a browser: without a page the library stops before it sends.
  core.eventClient.getAppDomain = () => 'https://wallet.example';
  core.crypto.getClientId = async () => 'client';
  await core.eventClient.init();
  const event = core.eventClient.createEvent({
    properties: {topic: 'topic-1', trace: []},
  });
  event.setError('no_internet_connection');
  await core.eventClient.submit();
  await core.eventClient.persist();
};

beforeEach(() => {
  mockSaved.clear();
  // A core of its own for each test.
  process.env.DISABLE_GLOBAL_CORE = 'true';
  jest.spyOn(global, 'fetch').mockResolvedValue({ok: true, status: 200});
});
afterEach(() => jest.restoreAllMocks());

it('sends no statistics and keeps none', async () => {
  let core;
  WalletKit.init.mockImplementation(async options => {
    core = options.core;
    return {core};
  });
  await initWalletConnect({id: 'project', metadata: {}});
  await startAndFail(core);
  expect(global.fetch).not.toHaveBeenCalled();
  expect(savedEvents().flatMap(([, events]) => events)).toEqual([]);
});

// Shows that the check above can fail.
it('the library itself sends both', async () => {
  const {openWalletConnectStorage} = jest.requireMock(
    'security/walletConnectStorage',
  );
  const core = new Core({
    projectId: 'project',
    storage: await openWalletConnectStorage(),
  });
  await startAndFail(core);
  const sent = global.fetch.mock.calls.map(([url, {body}]) => [url, body]);
  expect(sent).toHaveLength(2);
  sent.forEach(([url]) => expect(url).toContain('pulse.walletconnect.org'));
  expect(sent[0][1]).toContain('INIT');
  expect(sent[1][1]).toContain('no_internet_connection');
});

const CHAIN = 'eip155:1';
const ACCOUNT = `0x${'1'.repeat(40)}`;
const CONTRACT = `0x${'2'.repeat(40)}`;
const TX_HASH = `0x${'3'.repeat(64)}`;
const SIGNATURE = `0x${'4'.repeat(130)}`;
const NAMESPACES = {
  eip155: {
    accounts: [`${CHAIN}:${ACCOUNT}`],
    chains: [CHAIN],
    methods: ['eth_sendTransaction', 'personal_sign'],
    events: [],
  },
};

// Everything the library gives to WalletConnect's server while a connection is
// approved and two requests are answered.
const connectAndAnswer = async core => {
  const client = await SignClient.init({core, metadata: {name: 'wallet'}});
  const sent = [];
  core.relayer.request = async request => {
    sent.push(request);
    return 'subscription';
  };
  core.relayer.toEstablishConnection = async () => {};
  const topic = await core.crypto.setSymKey('5'.repeat(64));
  const answer = async (id, method, params, result) => {
    const request = {request: {method, params}, chainId: CHAIN};
    core.history.set(
      topic,
      {id, jsonrpc: '2.0', method: 'wc_sessionRequest', params: request},
      CHAIN,
    );
    await client.engine.sendResult({
      id,
      topic,
      result,
      throwOnFailedPublish: true,
    });
  };
  await client.engine.sendApproveSession({
    sessionTopic: topic,
    pairingProposalResponse: {},
    proposal: {id: 1, pairingTopic: topic},
    sessionSettleRequest: {namespaces: NAMESPACES},
    publishOpts: {
      internal: {throwOnFailedPublish: true},
      tvf: {
        correlationId: 1,
        ...client.engine.getTVFApproveParams({namespaces: NAMESPACES}),
      },
    },
  });
  await answer(
    2,
    'eth_sendTransaction',
    [{from: ACCOUNT, to: CONTRACT, data: '0xa9059cbb'}],
    TX_HASH,
  );
  await answer(3, 'personal_sign', ['0x68656c6c6f', ACCOUNT], SIGNATURE);
  core.heartbeat.stop();
  return sent;
};

const READABLE = [
  CHAIN,
  CONTRACT,
  TX_HASH,
  SIGNATURE,
  'eth_sendTransaction',
  'personal_sign',
];

it('tells the server of WalletConnect nothing about a request', async () => {
  let core;
  WalletKit.init.mockImplementation(async options => {
    core = options.core;
    return {core};
  });
  await initWalletConnect({id: 'project', metadata: {}});
  const sent = await connectAndAnswer(core);
  expect(sent.map(({method}) => method)).toEqual([
    'wc_approveSession',
    'irn_publish',
    'irn_publish',
  ]);
  // Only what the message needs to arrive.
  const [approval, ...answers] = sent.map(({params}) =>
    Object.keys(params)
      .filter(key => params[key] !== undefined)
      .sort(),
  );
  expect(approval).toEqual([
    'pairingTopic',
    'sessionProposalResponse',
    'sessionSettlementRequest',
    'sessionTopic',
    'ttl',
  ]);
  answers.forEach(keys =>
    expect(keys).toEqual(['message', 'prompt', 'tag', 'topic', 'ttl']),
  );
  const text = JSON.stringify(sent);
  READABLE.forEach(detail => expect(text).not.toContain(detail));
});

// Shows that the check above can fail.
it('the library itself tells it', async () => {
  const {openWalletConnectStorage} = jest.requireMock(
    'security/walletConnectStorage',
  );
  const core = new Core({
    projectId: 'project',
    telemetryEnabled: false,
    storage: await openWalletConnectStorage(),
  });
  const text = JSON.stringify(await connectAndAnswer(core));
  READABLE.forEach(detail => expect(text).toContain(detail));
});
