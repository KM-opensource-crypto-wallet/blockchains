import {
  initWalletConnect,
  subscribeWalletConnectEvent,
} from 'dok-wallet-blockchain-networks/service/walletconnect';
import {store} from 'redux/store';
import {setWalletConnectTransactionData} from 'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice';
import {logWalletConnectEvent} from 'utils/logger';

const handlers = {};
const mockWalletKit = {
  on: jest.fn((event, cb) => {
    handlers[event] = cb;
  }),
  respondSessionRequest: jest.fn(() => Promise.resolve()),
  engine: {
    signClient: {
      session: {
        get: jest.fn(() => ({
          pairingTopic: 'pairing-1',
          peer: {metadata: {name: 'AppKit', url: 'https://lab.reown.com'}},
        })),
      },
    },
  },
};

jest.mock('redux/store', () => ({
  store: {dispatch: jest.fn(), getState: jest.fn(() => ({}))},
}));
jest.mock('@walletconnect/core', () => ({Core: jest.fn()}));
jest.mock('security/walletConnectStorage', () => ({
  openWalletConnectStorage: jest.fn(async () => undefined),
}));
jest.mock('@reown/walletkit', () => ({
  WalletKit: {init: jest.fn(() => Promise.resolve(mockWalletKit))},
}));
jest.mock('@walletconnect/utils', () => ({
  getSdkError: jest.fn(key => ({code: 0, message: key})),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice',
  () => ({
    resetWalletConnect: jest.fn(() => ({type: 'reset'})),
    setWalletConnectRequestData: jest.fn(p => ({type: 'requestData', p})),
    setWalletConnectRequestModal: jest.fn(p => ({type: 'requestModal', p})),
    setWalletConnectTransactionData: jest.fn(p => ({type: 'txData', p})),
  }),
);
jest.mock('dok-wallet-blockchain-networks/redux/wallets/walletsSlice', () => ({
  removeWalletConnectSession: jest.fn(),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}), {virtual: true});
jest.mock('utils/logger', () => ({logWalletConnectEvent: jest.fn()}), {
  virtual: true,
});

let nextId = 100;
let lastId;
const sessionRequest = (method, params, chainId = 'eip155:137') => {
  lastId = nextId++;
  return {
    id: lastId,
    topic: 'topic-1',
    params: {chainId, request: {method, params}},
  };
};

const busy = () => ({walletConnect: {transactionModalVisible: true}});
const idle = () => ({walletConnect: {transactionModalVisible: false}});

describe('onSessionRequest: a request arriving while one is on screen', () => {
  beforeAll(async () => {
    await initWalletConnect({id: 'project', metadata: {}});
    subscribeWalletConnectEvent();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    console.error.mockRestore();
  });

  it('replies -32002, logs, and never replaces the pending request', async () => {
    store.getState.mockImplementation(busy);
    await handlers.session_request(
      sessionRequest('eth_sendTransaction', [{from: '0xa', to: '0xb'}]),
    );

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    const {topic, response} =
      mockWalletKit.respondSessionRequest.mock.calls[0][0];
    expect(topic).toBe('topic-1');
    expect(response).toMatchObject({
      id: lastId,
      jsonrpc: '2.0',
      error: {code: -32002},
    });
    expect(response.error.message).toMatch(/pending/i);
    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
    expect(store.dispatch).not.toHaveBeenCalled();
    expect(logWalletConnectEvent).toHaveBeenCalledWith(
      'warn',
      'session_request.busy_rejected',
      expect.objectContaining({
        method: 'eth_sendTransaction',
        chainId: 'eip155:137',
        requestId: lastId,
        peerName: 'AppKit',
      }),
    );
  });

  it('still auto-answers wallet_getCapabilities while busy', async () => {
    store.getState.mockImplementation(busy);
    await handlers.session_request(
      sessionRequest('wallet_getCapabilities', ['0xabc', ['0x89']], 'eip155:1'),
    );

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    const {response} = mockWalletKit.respondSessionRequest.mock.calls[0][0];
    expect(response.error).toBeUndefined();
    // Polygon has no batch contract, so it gets no `atomic` capability.
    expect(response.result).toEqual({'0x89': {}});
  });

  it('still answers wallet_getCallsStatus while busy', async () => {
    store.getState.mockImplementation(busy);
    await handlers.session_request(
      sessionRequest('wallet_getCallsStatus', ['0x1234'], 'eip155:1'),
    );

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    const {response} = mockWalletKit.respondSessionRequest.mock.calls[0][0];
    // Not the -32002 busy reply: a status poll never touches the modal.
    expect(response.error.code).toBe(5730);
    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
  });

  it('still rejects unsupported methods with -32601 while busy', async () => {
    store.getState.mockImplementation(busy);
    await handlers.session_request(
      sessionRequest('stellar_signAuthEntry', {}, 'stellar:testnet'),
    );

    const {response} = mockWalletKit.respondSessionRequest.mock.calls[0][0];
    expect(response.error.code).toBe(-32601);
  });

  it('routes the request to the modal when nothing is pending', async () => {
    store.getState.mockImplementation(idle);
    await handlers.session_request(
      sessionRequest('eth_sendTransaction', [{from: '0xa', to: '0xb'}]),
    );

    expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
    expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
    expect(setWalletConnectTransactionData.mock.calls[0][0]).toMatchObject({
      method: 'eth_sendTransaction',
      id: lastId,
    });
  });

  it('keeps the session the request came from, whatever the request says', async () => {
    store.getState.mockImplementation(idle);
    const request = sessionRequest('personal_sign', ['0x68', '0xa']);
    // Extra fields a site adds next to method and params.
    Object.assign(request.params.request, {
      sessionId: 'pairing-of-another-wallet',
      topic: 'topic-of-another-wallet',
      sessionData: {pairingTopic: 'pairing-of-another-wallet'},
    });
    await handlers.session_request(request);

    const saved = setWalletConnectTransactionData.mock.calls[0][0];
    expect(saved).toMatchObject({
      sessionId: 'pairing-1',
      topic: 'topic-1',
      method: 'personal_sign',
      params: ['0x68', '0xa'],
    });
    expect(saved.sessionData.pairingTopic).toBe('pairing-1');
  });

  it('tolerates a store without the walletConnect slice', async () => {
    store.getState.mockImplementation(() => ({}));
    await handlers.session_request(
      sessionRequest('eth_sendTransaction', [{from: '0xa', to: '0xb'}]),
    );

    expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
    expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
  });

  it('does not throw when the busy reply itself fails, and logs it', async () => {
    store.getState.mockImplementation(busy);
    mockWalletKit.respondSessionRequest.mockRejectedValueOnce(
      new Error('relay down'),
    );

    await expect(
      handlers.session_request(
        sessionRequest('eth_sendTransaction', [{from: '0xa', to: '0xb'}]),
      ),
    ).resolves.toBeUndefined();

    expect(logWalletConnectEvent).toHaveBeenCalledWith(
      'error',
      'session_request.handler_error',
      expect.objectContaining({requestId: lastId, message: 'relay down'}),
    );
  });
});

// Installs from before one session per pairing: two wallets can hold the same
// pairing, each with its own session. The request screen and its signer use
// the last holder, so a request from the other holder's session is answered
// before any screen opens.
describe('onSessionRequest: a pairing held by two wallets', () => {
  const holders = sessionTopics => ({
    walletConnect: {transactionModalVisible: false},
    wallets: {
      allWallets: sessionTopics.map((sessionTopic, index) => ({
        clientId: `w${index}`,
        session: {'pairing-1': {topic: sessionTopic}},
        walletData: {'pairing-1': [{key: 'eip155:137', address: `0x${index}`}]},
      })),
    },
  });

  beforeAll(async () => {
    await initWalletConnect({id: 'project', metadata: {}});
    subscribeWalletConnectEvent();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('refuses a request from the session of the other holder', async () => {
    // topic-1 belongs to the first holder; the last one signs.
    store.getState.mockImplementation(() =>
      holders(['topic-1', 'newer-topic']),
    );
    await handlers.session_request(
      sessionRequest('personal_sign', ['0x68', '0x1']),
    );

    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    const {topic, response} =
      mockWalletKit.respondSessionRequest.mock.calls[0][0];
    expect(topic).toBe('topic-1');
    expect(response).toMatchObject({
      id: lastId,
      jsonrpc: '2.0',
      error: {code: 5000, message: expect.stringMatching(/different address/)},
    });
    expect(logWalletConnectEvent).toHaveBeenCalledWith(
      'warn',
      'session_request.session_mismatch',
      expect.objectContaining({requestId: lastId}),
    );
  });

  it('routes a request from the session of the wallet that signs', async () => {
    store.getState.mockImplementation(() =>
      holders(['older-topic', 'topic-1']),
    );
    await handlers.session_request(
      sessionRequest('personal_sign', ['0x68', '0x1']),
    );

    expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
    expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
  });

  it('routes a request of the one wallet that holds the pairing', async () => {
    store.getState.mockImplementation(() => holders(['topic-1']));
    await handlers.session_request(
      sessionRequest('personal_sign', ['0x68', '0x1']),
    );

    expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
    expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
  });

  it('still auto-answers wallet_getCapabilities for the other session', async () => {
    store.getState.mockImplementation(() =>
      holders(['topic-1', 'newer-topic']),
    );
    await handlers.session_request(
      sessionRequest('wallet_getCapabilities', ['0xabc', ['0x89']], 'eip155:1'),
    );

    const {response} = mockWalletKit.respondSessionRequest.mock.calls[0][0];
    expect(response.error).toBeUndefined();
    expect(response.result).toEqual({'0x89': {}});
  });
});
