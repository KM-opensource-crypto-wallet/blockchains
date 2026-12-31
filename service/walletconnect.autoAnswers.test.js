/**
 * session_request methods answered by the handler itself, without the
 * transaction modal: hedera_getNodeAddresses (HIP-820, read-only),
 * wallet_switchEthereumChain (EIP-3326), wallet_addEthereumChain (EIP-3085),
 * wallet_getCapabilities and wallet_getCallsStatus (EIP-5792). Same mock
 * scaffold and runner as
 * walletconnect.unsupportedMethod.test.js.
 */
import {
  initWalletConnect,
  recordIssuedBatch,
  subscribeWalletConnectEvent,
} from 'dok-wallet-blockchain-networks/service/walletconnect';
import {store} from 'redux/store';
import {setWalletConnectTransactionData} from 'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice';
import {showToast} from 'utils/toast';
import {HederaChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/HederaChain';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';
import {CHAIN_ID} from 'dok-wallet-blockchain-networks/config/config';
import {logWalletConnectEvent} from 'utils/logger';

const HEDERA_EVM_KEY = `eip155:${CHAIN_ID.hedera}`;
const HEDERA_EVM_HEX = `0x${CHAIN_ID.hedera.toString(16)}`;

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
          peer: {metadata: {name: 'Hedera dApp', url: 'https://dapp.test'}},
          namespaces: {
            eip155: {
              chains: [HEDERA_EVM_KEY],
              accounts: [`${HEDERA_EVM_KEY}:0xabc`],
              methods: ['personal_sign', 'wallet_switchEthereumChain'],
              events: ['chainChanged'],
            },
          },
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
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('utils/logger', () => ({logWalletConnectEvent: jest.fn()}), {
  virtual: true,
});
const mockGetNodeAddresses = jest.fn(async ({network}) => ({
  nodes: [`0.0.3-${network}`, `0.0.4-${network}`],
}));
jest.mock(
  'dok-wallet-blockchain-networks/cryptoChain/chains/HederaChain',
  () => ({
    HederaChain: jest.fn(() => ({getNodeAddresses: mockGetNodeAddresses})),
  }),
);

const mockGetBatchCallsStatus = jest.fn();
jest.mock('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain', () => ({
  EVMChain: jest.fn(() => ({getBatchCallsStatus: mockGetBatchCallsStatus})),
}));

let nextId = 7;
let lastId;
const sessionRequest = (method, params, chainId) => {
  lastId = nextId++;
  return {
    id: lastId,
    topic: 'topic-1',
    params: {chainId, request: {method, params}},
  };
};

describe('onSessionRequest: hedera_getNodeAddresses', () => {
  beforeAll(async () => {
    await initWalletConnect({id: 'project', metadata: {}});
    subscribeWalletConnectEvent();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('answers with the node list of the requested network without opening the modal', async () => {
    await handlers.session_request(
      sessionRequest('hedera_getNodeAddresses', undefined, 'hedera:testnet'),
    );

    expect(mockGetNodeAddresses).toHaveBeenCalledWith({network: 'testnet'});
    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    expect(mockWalletKit.respondSessionRequest.mock.calls[0][0]).toEqual({
      topic: 'topic-1',
      response: {
        id: lastId,
        jsonrpc: '2.0',
        result: {nodes: ['0.0.3-testnet', '0.0.4-testnet']},
      },
    });
    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
    expect(store.dispatch).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('replies with a JSON-RPC error when fetching the node list fails', async () => {
    mockGetNodeAddresses.mockRejectedValueOnce(new Error('mirror node down'));

    await handlers.session_request(
      sessionRequest('hedera_getNodeAddresses', undefined, 'hedera:testnet'),
    );

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    expect(mockWalletKit.respondSessionRequest.mock.calls[0][0]).toEqual({
      topic: 'topic-1',
      response: {
        id: lastId,
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'mirror node down',
          data: {method: 'hedera_getNodeAddresses', chainId: 'hedera:testnet'},
        },
      },
    });
    expect(logWalletConnectEvent).toHaveBeenCalledWith(
      'error',
      'session_request.handler_error',
      expect.objectContaining({
        method: 'hedera_getNodeAddresses',
        requestId: lastId,
        message: 'mirror node down',
      }),
    );
    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
  });

  it('swallows a relay failure while sending that error reply, and logs it', async () => {
    mockGetNodeAddresses.mockRejectedValueOnce(new Error('mirror node down'));
    mockWalletKit.respondSessionRequest.mockRejectedValueOnce(
      new Error('relay down'),
    );

    await expect(
      handlers.session_request(
        sessionRequest('hedera_getNodeAddresses', undefined, 'hedera:testnet'),
      ),
    ).resolves.toBeUndefined();

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    expect(logWalletConnectEvent).toHaveBeenCalledWith(
      'error',
      'session_request.error_reply_failed',
      expect.objectContaining({
        method: 'hedera_getNodeAddresses',
        requestId: lastId,
        message: 'relay down',
      }),
    );
  });

  it('does not send an error reply for modal-bound methods that fail before the modal opens', async () => {
    store.dispatch.mockImplementationOnce(() => {
      throw new Error('store exploded');
    });

    await handlers.session_request(
      sessionRequest(
        'hedera_signMessage',
        {signerAccountId: 'hedera:testnet:0.0.5', message: 'hi'},
        'hedera:testnet',
      ),
    );

    expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
    expect(logWalletConnectEvent).toHaveBeenCalledWith(
      'error',
      'session_request.handler_error',
      expect.objectContaining({method: 'hedera_signMessage'}),
    );
  });

  it('still routes signer-bound hedera methods to the transaction modal', async () => {
    await handlers.session_request(
      sessionRequest(
        'hedera_signMessage',
        {signerAccountId: 'hedera:testnet:0.0.5', message: 'hi'},
        'hedera:testnet',
      ),
    );

    expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
    expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
    expect(setWalletConnectTransactionData.mock.calls[0][0]).toMatchObject({
      method: 'hedera_signMessage',
      chainId: 'hedera:testnet',
      id: lastId,
    });
    expect(HederaChain).not.toHaveBeenCalled();
  });

  it('routes the newly supported hedera_signAndExecuteQuery to the modal instead of -32601', async () => {
    await handlers.session_request(
      sessionRequest(
        'hedera_signAndExecuteQuery',
        {signerAccountId: 'hedera:testnet:0.0.5', query: 'AA=='},
        'hedera:testnet',
      ),
    );

    expect(mockWalletKit.respondSessionRequest).not.toHaveBeenCalled();
    expect(setWalletConnectTransactionData).toHaveBeenCalledTimes(1);
  });
});

describe('onSessionRequest: EVM chain switching (EIP-3326 / EIP-3085)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const lastResponse = () =>
    mockWalletKit.respondSessionRequest.mock.calls[0][0].response;

  it('switches to a chain the session was approved for with a null result', async () => {
    await handlers.session_request(
      sessionRequest(
        'wallet_switchEthereumChain',
        [{chainId: HEDERA_EVM_HEX}],
        HEDERA_EVM_KEY,
      ),
    );

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    expect(lastResponse()).toEqual({id: lastId, jsonrpc: '2.0', result: null});
    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('answers 4902 for a chain outside the session instead of -32601', async () => {
    await handlers.session_request(
      sessionRequest(
        'wallet_switchEthereumChain',
        [{chainId: '0x1'}],
        HEDERA_EVM_KEY,
      ),
    );

    expect(lastResponse().error).toMatchObject({code: 4902});
    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
  });

  it('accepts wallet_addEthereumChain only for chains this wallet serves', async () => {
    await handlers.session_request(
      sessionRequest(
        'wallet_addEthereumChain',
        [{chainId: HEDERA_EVM_HEX, chainName: 'Hedera Testnet'}],
        HEDERA_EVM_KEY,
      ),
    );
    expect(lastResponse()).toEqual({id: lastId, jsonrpc: '2.0', result: null});

    jest.clearAllMocks();
    await handlers.session_request(
      sessionRequest(
        'wallet_addEthereumChain',
        [{chainId: '0x539', chainName: 'Localhost'}],
        HEDERA_EVM_KEY,
      ),
    );
    expect(lastResponse().error).toMatchObject({code: -32602});
  });

  it('logs every incoming session_request so delivery can be checked from the logs', async () => {
    await handlers.session_request(
      sessionRequest('personal_sign', ['0xdead', '0xabc'], HEDERA_EVM_KEY),
    );

    expect(logWalletConnectEvent).toHaveBeenCalledWith(
      'info',
      'session_request.received',
      expect.objectContaining({
        method: 'personal_sign',
        chainId: HEDERA_EVM_KEY,
        topic: 'topic-1',
        requestId: lastId,
      }),
    );
  });
});

describe('onSessionRequest: wallet_getCapabilities', () => {
  it('claims atomic batching only on chains with a batch contract', async () => {
    await handlers.session_request(
      sessionRequest(
        'wallet_getCapabilities',
        ['0xabc', ['0xaa36a7', '0x89', '0x127']],
        'eip155:1',
      ),
    );

    const {response} = mockWalletKit.respondSessionRequest.mock.calls[0][0];
    // Sepolia has a batch contract; Polygon (0x89) and 0x127 = 295 (Hedera's
    // relay) have none.
    expect(response.result['0xaa36a7']).toEqual({
      atomic: {status: 'supported'},
    });
    expect(response.result['0x89']).toEqual({});
    expect(response.result['0x127']).toEqual({});
  });

  it('answers for every network of the session when the site names none', async () => {
    const answerFor = async params => {
      mockWalletKit.respondSessionRequest.mockClear();
      await handlers.session_request(
        sessionRequest('wallet_getCapabilities', params, 'eip155:1'),
      );
      return mockWalletKit.respondSessionRequest.mock.calls[0][0].response
        .result;
    };
    const session = mockWalletKit.engine.signClient.session.get();
    mockWalletKit.engine.signClient.session.get.mockReturnValue({
      ...session,
      namespaces: {
        ...session.namespaces,
        eip155: {
          ...session.namespaces?.eip155,
          chains: ['eip155:11155111', 'eip155:137'],
        },
      },
    });
    expect(await answerFor(['0xabc'])).toEqual({
      '0xaa36a7': {atomic: {status: 'supported'}},
      '0x89': {},
    });
    // An empty list asks for nothing.
    expect(await answerFor(['0xabc', []])).toEqual({});
    mockWalletKit.engine.signClient.session.get.mockReturnValue({
      ...session,
      namespaces: undefined,
    });
    expect(await answerFor(['0xabc'])).toEqual({});
    mockWalletKit.engine.signClient.session.get.mockReturnValue(session);
  });
});

describe('onSessionRequest: wallet_getCallsStatus', () => {
  // wallet_sendCalls answers with the batch transaction's hash; that hash is
  // the id the dApp polls with. Each test uses its own id because issued
  // batches are kept per session for the life of the module.
  let nextBatch = 1;
  const newBatchId = () => '0x' + (nextBatch++).toString(16).padStart(64, '0');
  const ETH_KEY = `eip155:${CHAIN_ID.ethereum}`;
  const minedReceipt = (id, status) => ({
    hash: id,
    blockHash: '0x' + 'cd'.repeat(32),
    blockNumber: 100,
    gasUsed: 21000n,
    status,
    logs: [],
  });

  const pollStatus = (id, chainId = ETH_KEY) =>
    handlers.session_request(
      sessionRequest('wallet_getCallsStatus', [id], chainId),
    );
  const lastResponse = () =>
    mockWalletKit.respondSessionRequest.mock.calls[0][0].response;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    console.error.mockRestore();
    store.getState.mockImplementation(() => ({}));
  });

  it('answers a mined batch with 200 and its receipt, without the modal or a toast', async () => {
    const id = newBatchId();
    recordIssuedBatch({
      topic: 'topic-1',
      chainId: ETH_KEY,
      id,
      walletClientId: 'client1',
    });
    mockGetBatchCallsStatus.mockResolvedValueOnce({
      receipt: minedReceipt(id, 1),
    });

    await pollStatus(id);

    expect(EVMChain).toHaveBeenCalledWith('ethereum', undefined, null);
    expect(mockGetBatchCallsStatus).toHaveBeenCalledWith({txHash: id});
    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    expect(lastResponse()).toMatchObject({
      id: lastId,
      jsonrpc: '2.0',
      result: {
        version: '2.0.0',
        id,
        chainId: `0x${CHAIN_ID.ethereum.toString(16)}`,
        atomic: true,
        status: 200,
      },
    });
    expect(lastResponse().result.receipts).toHaveLength(1);
    expect(setWalletConnectTransactionData).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('answers a reverted batch with 500', async () => {
    const id = newBatchId();
    recordIssuedBatch({
      topic: 'topic-1',
      chainId: ETH_KEY,
      id,
      walletClientId: 'client1',
    });
    mockGetBatchCallsStatus.mockResolvedValueOnce({
      receipt: minedReceipt(id, 0),
    });

    await pollStatus(id);

    expect(lastResponse().result.status).toBe(500);
  });

  it('answers 100 for an issued batch no RPC has a receipt for, even when some RPCs failed', async () => {
    const id = newBatchId();
    recordIssuedBatch({
      topic: 'topic-1',
      chainId: ETH_KEY,
      id,
      walletClientId: 'client1',
    });
    mockGetBatchCallsStatus.mockResolvedValueOnce({receipt: null});

    await pollStatus(id);

    expect(lastResponse().result).toMatchObject({status: 100});
    expect(lastResponse().result.receipts).toBeUndefined();
  });

  it('answers 5730 without an RPC call for an id this wallet never issued', async () => {
    await pollStatus(newBatchId());

    expect(EVMChain).not.toHaveBeenCalled();
    expect(lastResponse().error).toEqual({
      code: 5730,
      message: 'Unknown bundle id',
    });
  });

  it('answers 5730 for a batch issued to another session', async () => {
    const id = newBatchId();
    recordIssuedBatch({
      topic: 'topic-2',
      chainId: ETH_KEY,
      id,
      walletClientId: 'client1',
    });

    await pollStatus(id);

    expect(EVMChain).not.toHaveBeenCalled();
    expect(lastResponse().error).toMatchObject({code: 5730});
  });

  it('reads the batch on the chain it was sent on, not the chain the poll arrived on', async () => {
    const id = newBatchId();
    recordIssuedBatch({
      topic: 'topic-1',
      chainId: HEDERA_EVM_KEY,
      id,
      walletClientId: 'client1',
    });
    mockGetBatchCallsStatus.mockResolvedValueOnce({
      receipt: minedReceipt(id, 1),
    });

    await pollStatus(id, ETH_KEY);

    expect(EVMChain).toHaveBeenCalledWith('hedera', undefined, null);
    expect(lastResponse().result).toMatchObject({
      chainId: HEDERA_EVM_HEX,
      status: 200,
    });
  });

  it("reads through the signing wallet's custom RPC for the chain, like the send did", async () => {
    const id = newBatchId();
    recordIssuedBatch({
      topic: 'topic-1',
      chainId: ETH_KEY,
      id,
      walletClientId: 'client1',
    });
    store.getState.mockImplementation(() => ({
      customRpc: {
        customRpcList: {
          ethereum_client1: {customRpcUrl: 'https://rpc.user.test'},
          ethereum_client2: {customRpcUrl: 'https://rpc.other.test'},
        },
      },
    }));
    mockGetBatchCallsStatus.mockResolvedValueOnce({
      receipt: minedReceipt(id, 1),
    });

    await pollStatus(id);

    expect(EVMChain).toHaveBeenCalledWith(
      'ethereum',
      undefined,
      'https://rpc.user.test',
    );
    expect(lastResponse().result.status).toBe(200);
  });

  it("forgets a session's batches once the session is deleted", async () => {
    const id = newBatchId();
    recordIssuedBatch({
      topic: 'topic-1',
      chainId: ETH_KEY,
      id,
      walletClientId: 'client1',
    });

    handlers.session_delete({topic: 'topic-1'});
    await pollStatus(id);

    expect(EVMChain).not.toHaveBeenCalled();
    expect(lastResponse().error).toMatchObject({code: 5730});
  });

  it('replies -32603 instead of staying silent when every RPC failed', async () => {
    const id = newBatchId();
    recordIssuedBatch({
      topic: 'topic-1',
      chainId: ETH_KEY,
      id,
      walletClientId: 'client1',
    });
    mockGetBatchCallsStatus.mockRejectedValueOnce(
      new Error('bad response (status=502)'),
    );

    await pollStatus(id);

    expect(mockWalletKit.respondSessionRequest).toHaveBeenCalledTimes(1);
    expect(lastResponse().error).toMatchObject({
      code: -32603,
      message: 'bad response (status=502)',
    });
  });

  it('does not name the server the user has set in that answer', async () => {
    const id = newBatchId();
    recordIssuedBatch({
      topic: 'topic-1',
      chainId: ETH_KEY,
      id,
      walletClientId: 'client1',
    });
    mockGetBatchCallsStatus.mockRejectedValueOnce(
      new Error('no answer (requestUrl="https://node.test/v2/MYPAIDAPIKEY")'),
    );

    await pollStatus(id);

    expect(lastResponse().error).toMatchObject({
      code: -32603,
      message: 'Internal error',
    });
  });
});
