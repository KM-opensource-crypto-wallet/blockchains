/**
 * The WalletConnect library can send usage statistics to its maker: at a start,
 * and when a connection failed. The wallet sends none. The core of the library
 * is the real one here, so that an update of it that sends again is noticed.
 *
 *   npx jest dok-wallet-blockchain-networks/service/walletconnect.noStatistics.test.js
 */
import {Core} from '@walletconnect/core';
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
