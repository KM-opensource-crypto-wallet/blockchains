/**
 * WalletConnect sessions and prompts stay separate per dApp: request ids only
 * count within their own session, one connection prompt is on screen at a
 * time, and a session that ends only takes its own request and its own stored
 * entry with it.
 *
 *   npx jest dok-wallet-blockchain-networks/service/walletconnect.sessions.test.js
 */
import {
  disconnectAllWalletConnectSessions,
  initWalletConnect,
  reconcileWalletConnectSessions,
  subscribeWalletConnectEvent,
} from 'dok-wallet-blockchain-networks/service/walletconnect';
import {store} from 'redux/store';
import {
  closeWalletConnectRequestForTopic,
  setWalletConnectConnection,
  setWalletConnectRequestData,
  setWalletConnectTransactionData,
} from 'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice';
import {removeWalletConnectSession} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {logWalletConnectEvent} from 'utils/logger';
import {WalletKit} from '@reown/walletkit';

const makeEmitter = () => {
  const handlers = {};
  return {
    handlers,
    on: jest.fn((event, cb) => {
      handlers[event] = [...(handlers[event] || []), cb];
    }),
    off: jest.fn((event, cb) => {
      handlers[event] = (handlers[event] || []).filter(h => h !== cb);
    }),
    emit: async (event, payload) => {
      for (const handler of handlers[event] || []) {
        await handler(payload);
      }
    },
  };
};

const makeWalletKit = () => {
  const signEvents = makeEmitter();
  return {
    ...makeEmitter(),
    signEvents,
    activeSessions: {},
    pendingProposals: {},
    getActiveSessions: jest.fn(function () {
      return this.activeSessions;
    }),
    getPendingSessionProposals: jest.fn(function () {
      return this.pendingProposals;
    }),
    respondSessionRequest: jest.fn(() => Promise.resolve()),
    rejectSession: jest.fn(() => Promise.resolve()),
    disconnectSession: jest.fn(() => Promise.resolve()),
    core: {pairing: {disconnect: jest.fn(() => Promise.resolve())}},
    engine: {
      signClient: {
        events: signEvents,
        session: {
          get: jest.fn(topic => ({
            pairingTopic: `pairing-of-${topic}`,
            peer: {metadata: {name: 'Site', url: 'https://site.example'}},
          })),
        },
      },
    },
  };
};
let kit;

jest.mock('redux/store', () => ({
  store: {dispatch: jest.fn(), getState: jest.fn(() => ({}))},
}));
jest.mock('@walletconnect/core', () => ({Core: jest.fn()}));
jest.mock('security/walletConnectStorage', () => ({
  openWalletConnectStorage: jest.fn(async () => undefined),
}));
jest.mock('@reown/walletkit', () => ({WalletKit: {init: jest.fn()}}));
jest.mock('@walletconnect/utils', () => ({
  getSdkError: jest.fn(key => ({code: 0, message: key})),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice',
  () => ({
    closeWalletConnectRequestForTopic: jest.fn(p => ({type: 'closeTopic', p})),
    setWalletConnectConnection: jest.fn(p => ({type: 'connection', p})),
    setWalletConnectRequestData: jest.fn(p => ({type: 'requestData', p})),
    setWalletConnectRequestModal: jest.fn(p => ({type: 'requestModal', p})),
    setWalletConnectTransactionData: jest.fn(p => ({type: 'txData', p})),
  }),
);
jest.mock('dok-wallet-blockchain-networks/redux/wallets/walletsSlice', () => ({
  removeWalletConnectSession: jest.fn(p => ({type: 'removeSession', p})),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}), {virtual: true});
jest.mock('utils/logger', () => ({logWalletConnectEvent: jest.fn()}), {
  virtual: true,
});

let nextId = 9000;
const sessionRequest = (id, topic) => ({
  id,
  topic,
  params: {
    chainId: 'eip155:97',
    request: {
      method: 'eth_sendTransaction',
      params: [{from: '0xa', to: '0xb'}],
    },
  },
});
const proposal = (id, pairingTopic = 'pair-x') => ({
  id,
  params: {
    pairingTopic,
    proposer: {metadata: {name: `Site ${id}`, url: 'https://site.example'}},
    requiredNamespaces: {},
    optionalNamespaces: {},
    relays: [{protocol: 'irn'}],
  },
});
const stateWith = ({walletConnect = {}, allWallets = []} = {}) =>
  store.getState.mockImplementation(() => ({
    walletConnect,
    wallets: {allWallets},
  }));

describe('WalletConnect sessions and prompts', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    store.getState.mockImplementation(() => ({}));
    kit = makeWalletKit();
    WalletKit.init.mockResolvedValue(kit);
    await initWalletConnect({id: 'project', metadata: {}});
    subscribeWalletConnectEvent();
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  describe('request ids', () => {
    it('refuses a request for a hidden wallet before any screen opens', async () => {
      store.getState.mockImplementation(() => ({
        wallets: {
          allWallets: [
            {
              walletName: 'Savings',
              walletData: {'pairing-of-topic-h': {}},
              hideSettings: {isHidden: true},
            },
          ],
        },
      }));
      await kit.emit('session_request', sessionRequest(9901, 'topic-h'));
      expect(kit.respondSessionRequest).toHaveBeenCalledWith({
        topic: 'topic-h',
        response: expect.objectContaining({
          id: 9901,
          error: expect.objectContaining({code: 4001}),
        }),
      });
      expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
    });

    it('only count within their own session', async () => {
      const id = nextId++;
      await kit.emit('session_request', sessionRequest(id, 'topic-a'));
      await kit.emit('session_request', sessionRequest(id, 'topic-b'));
      expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(2);
      expect(setWalletConnectTransactionData.mock.calls[1][0].topic).toBe(
        'topic-b',
      );
      // The same request delivered again on its own session is dropped.
      await kit.emit('session_request', sessionRequest(id, 'topic-a'));
      expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(2);
    });

    it('answers "busy" to another session that reuses the id of the request on screen', async () => {
      const id = nextId++;
      stateWith({
        walletConnect: {
          transactionModalVisible: true,
          transactionRequestData: {id, topic: 'topic-a'},
        },
      });
      await kit.emit('session_request', sessionRequest(id, 'topic-b'));
      expect(kit.respondSessionRequest).toHaveBeenCalledTimes(1);
      const reply = kit.respondSessionRequest.mock.calls[0][0];
      expect(reply.topic).toBe('topic-b');
      expect(reply.response.error.code).toBe(-32002);
      expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
    });
  });

  describe('connection prompt', () => {
    it('shows a proposal when no prompt is on screen', async () => {
      await kit.emit('session_proposal', proposal(1));
      expect(setWalletConnectRequestData).toHaveBeenCalledTimes(1);
      expect(setWalletConnectRequestData.mock.calls[0][0]).toMatchObject({
        id: 1,
        name: 'Site 1',
        icons: [],
      });
      expect(kit.rejectSession).not.toHaveBeenCalled();
    });

    it('declines a second proposal instead of replacing the prompt on screen', async () => {
      kit.pendingProposals = {1: {id: 1}, 2: {id: 2}};
      stateWith({
        walletConnect: {requestedModalVisible: true, requestData: {id: 1}},
      });
      await kit.emit('session_proposal', proposal(2));
      expect(setWalletConnectRequestData).not.toHaveBeenCalled();
      expect(kit.rejectSession).toHaveBeenCalledWith({
        id: 2,
        reason: {code: 0, message: 'USER_REJECTED'},
      });
      expect(logWalletConnectEvent).toHaveBeenCalledWith(
        'warn',
        'session_proposal.busy_rejected',
        expect.anything(),
      );
    });

    it('lets the proposal on screen be delivered again', async () => {
      kit.pendingProposals = {1: {id: 1}};
      stateWith({
        walletConnect: {requestedModalVisible: true, requestData: {id: 1}},
      });
      await kit.emit('session_proposal', proposal(1));
      expect(kit.rejectSession).not.toHaveBeenCalled();
      expect(setWalletConnectRequestData).toHaveBeenCalledTimes(1);
    });

    it('shows a new proposal once the one on screen is no longer pending', async () => {
      kit.pendingProposals = {2: {id: 2}};
      stateWith({
        walletConnect: {requestedModalVisible: true, requestData: {id: 1}},
      });
      await kit.emit('session_proposal', proposal(2));
      expect(kit.rejectSession).not.toHaveBeenCalled();
      expect(setWalletConnectRequestData.mock.calls[0][0].id).toBe(2);
    });

    it('does not throw on a proposal without params', async () => {
      await expect(
        kit.emit('session_proposal', {id: 5, params: undefined}),
      ).resolves.toBeUndefined();
    });
  });

  describe('a session that ends', () => {
    const wallets = [
      {clientId: 'w1', session: {'pair-a': {topic: 'topic-a'}}},
      {clientId: 'w2', session: {'pair-b': {topic: 'topic-b'}}},
    ];

    it.each([
      ['is deleted by the dApp', 'session_delete', () => kit],
      ['expires', 'session_expire', () => kit.signEvents],
    ])(
      '%s: only its own request and stored entry go',
      async (_l, event, emitter) => {
        kit.activeSessions = {'topic-b': {topic: 'topic-b'}};
        stateWith({allWallets: wallets});
        await emitter().emit(event, {topic: 'topic-a'});
        expect(closeWalletConnectRequestForTopic).toHaveBeenCalledWith(
          'topic-a',
        );
        expect(closeWalletConnectRequestForTopic).not.toHaveBeenCalledWith(
          'topic-b',
        );
        // Found in the wallet that holds it, which need not be the open one.
        expect(removeWalletConnectSession).toHaveBeenCalledWith('pair-a');
        expect(removeWalletConnectSession).not.toHaveBeenCalledWith('pair-b');
        // Another session is still live, so the app stays "connected".
        expect(setWalletConnectConnection).not.toHaveBeenCalled();
        expect(kit.disconnectSession).not.toHaveBeenCalled();
      },
    );

    it('marks the app as not connected when the last session goes', async () => {
      kit.activeSessions = {};
      stateWith({allWallets: [wallets[0]]});
      await kit.emit('session_delete', {topic: 'topic-a'});
      expect(setWalletConnectConnection).toHaveBeenCalledWith(false);
    });
  });

  describe('reconcileWalletConnectSessions', () => {
    it('drops stored sessions that are no longer live, from every wallet', () => {
      kit.activeSessions = {'topic-b': {topic: 'topic-b'}};
      stateWith({
        allWallets: [
          {clientId: 'w1', session: {'pair-a': {topic: 'topic-a'}}},
          {
            clientId: 'w2',
            session: {
              'pair-b': {topic: 'topic-b'},
              'pair-c': {topic: 'topic-c'},
            },
          },
        ],
      });
      reconcileWalletConnectSessions();
      expect(
        removeWalletConnectSession.mock.calls.map(call => call[0]).sort(),
      ).toEqual(['pair-a', 'pair-c']);
      expect(kit.disconnectSession).not.toHaveBeenCalled();
    });

    it('disconnects a live session the app has no record of only when asked', () => {
      kit.activeSessions = {
        'topic-b': {topic: 'topic-b'},
        'topic-old': {topic: 'topic-old'},
      };
      stateWith({
        allWallets: [{clientId: 'w2', session: {'pair-b': {topic: 'topic-b'}}}],
      });
      reconcileWalletConnectSessions();
      expect(kit.disconnectSession).not.toHaveBeenCalled();
      reconcileWalletConnectSessions({disconnectUnknown: true});
      expect(kit.disconnectSession).toHaveBeenCalledTimes(1);
      expect(kit.disconnectSession.mock.calls[0][0].topic).toBe('topic-old');
      expect(removeWalletConnectSession).not.toHaveBeenCalled();
    });
  });
});

// A wipe tells every connected site the wallet is gone.
describe('disconnectAllWalletConnectSessions', () => {
  beforeEach(async () => {
    kit = makeWalletKit();
    kit.core.pairing.getPairings = jest.fn(() => [{topic: 'p1'}]);
    WalletKit.init.mockResolvedValue(kit);
    await initWalletConnect({id: 'project'});
  });

  it('disconnects every session and pairing', async () => {
    kit.activeSessions = {t1: {}, t2: {}};
    await expect(disconnectAllWalletConnectSessions()).resolves.toBe(2);
    expect(kit.disconnectSession.mock.calls.map(([arg]) => arg.topic)).toEqual([
      't1',
      't2',
    ]);
    expect(kit.core.pairing.disconnect).toHaveBeenCalledWith({topic: 'p1'});
  });

  it('never waits longer than the limit and never rejects', async () => {
    kit.activeSessions = {t1: {}};
    kit.disconnectSession.mockImplementation(() => new Promise(() => {}));
    kit.core.pairing.disconnect.mockRejectedValue(new Error('offline'));
    await expect(
      disconnectAllWalletConnectSessions({timeoutMs: 10}),
    ).resolves.toBe(1);
  });
});
