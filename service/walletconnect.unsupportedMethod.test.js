import {
  initWalletConnect,
  subscribeWalletConnectEvent,
} from 'dok-wallet-blockchain-networks/service/walletconnect';
import {store} from 'redux/store';
import {setWalletConnectTransactionData} from 'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice';
import {showToast} from 'utils/toast';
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

// The handler de-duplicates by request id, so every request needs its own.
let nextId = 42;
let lastId;
const sessionRequest = (method, params, chainId = 'stellar:testnet') => {
  lastId = nextId++;
  return {
    id: lastId,
    topic: 'topic-1',
    params: {chainId, request: {method, params}},
  };
};

describe('onSessionRequest: unsupported WalletConnect methods', () => {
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

  it('replies -32601 to the dApp, toasts, logs, and never opens the modal', async () => {
    await handlers.session_request(
      sessionRequest('stellar_signAuthEntry', {xdr: 'AAAA'}),
    );

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    const {topic, response} =
      mockWalletKit.respondSessionRequest.mock.calls[0][0];
    expect(topic).toBe('topic-1');
    expect(response.id).toBe(lastId);
    expect(response.jsonrpc).toBe('2.0');
    expect(response.error.code).toBe(-32601);
    expect(response.error.message).toContain('stellar_signAuthEntry');
    expect(response.result).toBeUndefined();

    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
    expect(store.dispatch).not.toHaveBeenCalled();

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast.mock.calls[0][0].type).toBe('errorToast');
    expect(showToast.mock.calls[0][0].message).toContain(
      'stellar_signAuthEntry',
    );

    expect(logWalletConnectEvent).toHaveBeenCalledWith(
      'warn',
      'session_request.unsupported_method',
      expect.objectContaining({
        method: 'stellar_signAuthEntry',
        chainId: 'stellar:testnet',
        peerName: 'AppKit',
        requestId: lastId,
      }),
    );
  });

  it('routes a supported method to the transaction modal without any error reply', async () => {
    await handlers.session_request(
      sessionRequest('personal_sign', ['0xdead', '0xabc'], 'eip155:11155111'),
    );

    expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
    expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
    expect(setWalletConnectTransactionData.mock.calls[0][0]).toMatchObject({
      method: 'personal_sign',
      chainId: 'eip155:11155111',
      topic: 'topic-1',
      id: lastId,
    });
    expect(store.dispatch).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalled();
    // Only the delivery breadcrumb, no warning.
    expect(logWalletConnectEvent).not.toHaveBeenCalledWith(
      'warn',
      expect.anything(),
      expect.anything(),
    );
  });

  it('still auto-answers the special-cased wallet_getCapabilities', async () => {
    await handlers.session_request(
      sessionRequest(
        'wallet_getCapabilities',
        ['0xabc', ['0x89', '0xaa36a7']],
        'eip155:1',
      ),
    );

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    const {response} = mockWalletKit.respondSessionRequest.mock.calls[0][0];
    expect(response.error).toBeUndefined();
    // Only chains with a batch_contract offer batching (Sepolia here; Polygon
    // has none in either environment).
    expect(response.result).toEqual({
      '0x89': {},
      '0xaa36a7': {atomic: {status: 'supported'}},
    });
    expect(showToast).not.toHaveBeenCalled();
  });

  describe('wallet_sendCalls', () => {
    const FROM = '0x2222222222222222222222222222222222222222';
    const call = {
      to: '0x1111111111111111111111111111111111111111',
      value: '0x1',
    };
    const sendCalls = (overrides, chainId = 'eip155:11155111') =>
      sessionRequest(
        'wallet_sendCalls',
        [{chainId: '0xaa36a7', from: FROM, calls: [call], ...overrides}],
        chainId,
      );
    const replyCode = () =>
      mockWalletKit.respondSessionRequest.mock.calls[0][0].response.error.code;

    it('opens the review for a valid batch on a batch chain', async () => {
      await handlers.session_request(sendCalls());

      expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
      expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'a chain without a batch contract',
        sendCalls({chainId: '0x89'}, 'eip155:137'),
        5710,
      ],
      ['a chain id other than the session', sendCalls({chainId: '0x1'}), 5710],
      [
        'a required capability',
        sendCalls({capabilities: {paymasterService: {}}}),
        5700,
      ],
      ['more than 32 calls', sendCalls({calls: Array(33).fill(call)}), 5740],
      ['no calls', sendCalls({calls: []}), -32602],
      ['a call without to', sendCalls({calls: [{value: '0x1'}]}), -32602],
    ])('rejects %s before any UI opens', async (_label, request, code) => {
      await handlers.session_request(request);

      expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
      expect(replyCode()).toBe(code);
      expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['tron_sendTransaction', [{to: '0x1', data: '0x095ea7b3'}], 'eip155:1'],
    ['solana_signMessage', {message: 'x'}, 'eip155:1'],
    ['eth_sendTransaction', [{to: 'T1'}], 'tron:0x2b6653dc'],
  ])(
    'replies -32601 to %s on the wrong namespace without opening the modal',
    async (method, params, chainId) => {
      await handlers.session_request(sessionRequest(method, params, chainId));

      expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
      const {response} = mockWalletKit.respondSessionRequest.mock.calls[0][0];
      expect(response.error.code).toBe(-32601);
      expect(response.error.data).toEqual({method, chainId});
      expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
      expect(store.dispatch).not.toHaveBeenCalled();
      expect(logWalletConnectEvent).toHaveBeenCalledWith(
        'warn',
        'session_request.unsupported_method',
        expect.objectContaining({method, chainId}),
      );
    },
  );

  it('replies -32601 to hedera_signTransaction without opening the modal', async () => {
    await handlers.session_request(
      sessionRequest('hedera_signTransaction', [{}], 'hedera:testnet'),
    );

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    const {response} = mockWalletKit.respondSessionRequest.mock.calls[0][0];
    expect(response.error.code).toBe(-32601);
    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
  });

  it('does not throw when the error reply itself fails, and logs it', async () => {
    mockWalletKit.respondSessionRequest.mockRejectedValueOnce(
      new Error('relay down'),
    );

    await expect(
      handlers.session_request(sessionRequest('stellar_signAuthEntry', {})),
    ).resolves.toBeUndefined();

    expect(logWalletConnectEvent).toHaveBeenCalledWith(
      'error',
      'session_request.handler_error',
      expect.objectContaining({
        method: 'stellar_signAuthEntry',
        requestId: lastId,
        message: 'relay down',
      }),
    );
  });
});

// Params the signer could not read the way the screen shows them are
// answered with -32602 before any screen opens.
describe('onSessionRequest: params that cannot be read', () => {
  const ADDRESS = '0x3333333333333333333333333333333333333333';
  const TYPED = JSON.stringify({
    types: {EIP712Domain: [], Mail: [{name: 'contents', type: 'string'}]},
    primaryType: 'Mail',
    domain: {chainId: 1},
    message: {contents: 'Hello'},
  });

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

  it.each([
    [
      'personal_sign with a list of numbers',
      'personal_sign',
      [[1, 2, 3], ADDRESS],
    ],
    ['eth_sign with an object', 'eth_sign', [ADDRESS, {0: 1, length: 1}]],
    [
      'typed data wrapped in a list',
      'eth_signTypedData_v4',
      [ADDRESS, [TYPED]],
    ],
    ['typed data that is not JSON', 'eth_signTypedData', [ADDRESS, '{oops']],
  ])(
    'replies -32602 to %s and never opens the modal',
    async (_l, method, params) => {
      await handlers.session_request(
        sessionRequest(method, params, 'eip155:11155111'),
      );

      expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
      const {response} = mockWalletKit.respondSessionRequest.mock.calls[0][0];
      expect(response.id).toBe(lastId);
      expect(response.error.code).toBe(-32602);
      expect(response.result).toBeUndefined();
      expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
      expect(store.dispatch).not.toHaveBeenCalled();
      expect(showToast).toHaveBeenCalledTimes(1);
      expect(logWalletConnectEvent).toHaveBeenCalledWith(
        'warn',
        'session_request.invalid_params',
        expect.objectContaining({method, requestId: lastId}),
      );
    },
  );

  it.each([
    ['a text message', 'personal_sign', ['Hello', ADDRESS]],
    ['typed data as JSON text', 'eth_signTypedData_v4', [ADDRESS, TYPED]],
    [
      'typed data as an object',
      'eth_signTypedData_v4',
      [ADDRESS, JSON.parse(TYPED)],
    ],
  ])('still opens the review for %s', async (_l, method, params) => {
    await handlers.session_request(
      sessionRequest(method, params, 'eip155:11155111'),
    );

    expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
    expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalled();
  });
});

// A dApp chooses its own metadata; a session without icons, or with fields
// of another type, must still reach the request screen in a shape it can show.
describe('onSessionRequest: dApp metadata', () => {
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
    mockWalletKit.engine.signClient.session.get.mockImplementation(() => ({
      pairingTopic: 'pairing-1',
      peer: {metadata: {name: 'AppKit', url: 'https://lab.reown.com'}},
    }));
  });

  it.each([
    ['no icons field', {name: 'AppKit', url: 'https://lab.reown.com'}],
    ['icons that are not a list', {name: 'X', url: 'https://x.test', icons: 7}],
    ['no metadata at all', undefined],
  ])('opens the review with a list of icons for %s', async (_l, metadata) => {
    mockWalletKit.engine.signClient.session.get.mockImplementation(() => ({
      pairingTopic: 'pairing-1',
      peer: {metadata},
    }));
    await handlers.session_request(
      sessionRequest('personal_sign', ['Hello', '0xabc'], 'eip155:11155111'),
    );

    expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
    const {peerMeta} = setWalletConnectTransactionData.mock.calls[0][0];
    expect(peerMeta.icons).toEqual([]);
    expect(typeof peerMeta.name).toBe('string');
    expect(typeof peerMeta.url).toBe('string');
  });
});
