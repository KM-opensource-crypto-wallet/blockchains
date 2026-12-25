/**
 * EVMChain.simulateWalletConnectCalls: eth_simulateV1 over the chain's RPC
 * list. A node without the method is skipped and remembered; other node
 * failures move on and, when every node failed, throw (the screen then shows
 * "Preview not available right now"); when no node has the method the answer
 * is null ("Preview not available on this network"). Never a toast.
 *
 * Runner: repo jest.config.js (RN preset):
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.simulate.test.js
 */

const PROXY_URL = 'https://api.test/rpc/ethereum';
const FREE_1 = 'https://free1.test';
const FROM = '0x2222222222222222222222222222222222222222';
const TO = '0x1111111111111111111111111111111111111111';

const providers = {};
// Exposed so tests can inspect what the Wallet was asked to populate / sign.
const walletCalls = {populate: [], sign: []};

jest.mock('ethers', () => {
  class FetchRequest {
    constructor(url) {
      this.url = url;
    }
  }
  class JsonRpcProvider {
    constructor(fetchRequest) {
      const url = fetchRequest.url.split('?')[0];
      const fake = providers[url];
      if (!fake) {
        throw new Error(`no fake provider for ${url}`);
      }
      Object.assign(this, fake);
    }
  }
  class Wallet {
    constructor(privateKey) {
      this.privateKey = privateKey;
      this.address = '0x2222222222222222222222222222222222222222';
    }
    connect(provider) {
      this.provider = provider;
      return this;
    }
    async populateTransaction(tx) {
      walletCalls.populate.push(tx);
      return {
        ...tx,
        nonce: tx.nonce ?? 7,
        gasLimit: tx.gasLimit ?? '0x5208',
        chainId: tx.chainId ?? 1,
      };
    }
    async signTransaction(tx) {
      walletCalls.sign.push(tx);
      return '0xf86c_signed';
    }
  }
  return {
    ethers: {Wallet},
    FetchRequest,
    JsonRpcProvider,
    Transaction: {from: () => ({hash: '0x' + 'ab'.repeat(32)})},
  };
});
jest.mock('ethers-decode-error', () => ({
  ErrorDecoder: {
    create: () => ({
      decode: async e => ({reason: e?.shortMessage ?? e?.message ?? null}),
    }),
  },
}));
jest.mock('@metamask/eth-sig-util', () => ({signTypedData: jest.fn()}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => PROXY_URL),
  getFreeRPCUrl: jest.fn(() => [FREE_1]),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  getRpcSessionHeaders: jest.fn(async () => null),
  isRpcProxyUrl: jest.fn(() => false),
  refreshSessionForReplay: jest.fn(async () => ''),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  deleteItemAtIndex: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  isEip1559NotSupported: jest.fn(() => false),
  isEip7702SupportedChain: jest.fn(() => false),
  isLayer2Chain: jest.fn(() => false),
  isSwapBlockingError: jest.fn(() => false),
  isValidEVMTransactionHash: hash => /^0x[0-9a-fA-F]{64}$/.test(hash || ''),
  parseBalance: jest.fn(),
  sleep: jest.fn(() => Promise.resolve()),
  SWAP_QUOTE_EXPIRED_ERROR: 'SWAP_QUOTE_EXPIRED',
  validateNumber: jest.fn(),
}));

const loadChain = () => {
  let EVMChain;
  jest.isolateModules(() => {
    ({
      EVMChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain'));
  });
  return EVMChain('ethereum');
};

const CALL = {
  from: FROM,
  to: TO,
  data: '0xa9059cbb',
  value: '0x0',
};
const ANSWER = [{calls: [{status: '0x1', logs: []}]}];
const rpcError = (code, message) =>
  Object.assign(new Error('could not coalesce error'), {error: {code, message}});

describe('EVMChain.simulateWalletConnectCalls', () => {
  beforeEach(() => {
    providers[PROXY_URL] = {send: jest.fn()};
    providers[FREE_1] = {send: jest.fn()};
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('asks for traced transfers without validation and returns the answer', async () => {
    providers[PROXY_URL].send.mockResolvedValue(ANSWER);
    const chain = loadChain();
    await expect(
      chain.simulateWalletConnectCalls({from: FROM, calls: [CALL]}),
    ).resolves.toEqual(ANSWER);
    expect(providers[PROXY_URL].send).toHaveBeenCalledWith('eth_simulateV1', [
      {
        blockStateCalls: [{calls: [{from: FROM, to: TO, data: '0xa9059cbb', value: '0x0'}]}],
        traceTransfers: true,
        validation: false,
      },
      'latest',
    ]);
  });

  it('skips a node without the method, then remembers it', async () => {
    providers[PROXY_URL].send.mockRejectedValue(
      rpcError(-32601, 'the method eth_simulateV1 does not exist/is not available'),
    );
    providers[FREE_1].send.mockResolvedValue(ANSWER);
    const chain = loadChain();
    await expect(
      chain.simulateWalletConnectCalls({from: FROM, calls: [CALL]}),
    ).resolves.toEqual(ANSWER);
    await chain.simulateWalletConnectCalls({from: FROM, calls: [CALL]});
    expect(providers[PROXY_URL].send).toHaveBeenCalledTimes(1);
    expect(providers[FREE_1].send).toHaveBeenCalledTimes(2);
  });

  // A node that is a block behind, or lost an old state, says "not found" or
  // "not available" too. It has the method: it is asked again next time.
  it.each([
    'header not found',
    'method eth_simulateV1 failed: header not found',
    'missing trie node: state is not available',
    'block does not exist',
    "Quota exceeded for method eth_simulateV1. You don't have enough credits",
    'Too many requests for method eth_simulateV1, please do not retry yet',
  ])('asks a node again after a passing "%s"', async message => {
    providers[PROXY_URL].send
      .mockRejectedValueOnce(rpcError(-32000, message))
      .mockResolvedValue(ANSWER);
    providers[FREE_1].send.mockResolvedValue(ANSWER);
    const chain = loadChain();
    await chain.simulateWalletConnectCalls({from: FROM, calls: [CALL]});
    await chain.simulateWalletConnectCalls({from: FROM, calls: [CALL]});
    expect(providers[PROXY_URL].send).toHaveBeenCalledTimes(2);
    expect(providers[FREE_1].send).toHaveBeenCalledTimes(1);
  });

  it.each([
    'Method not found',
    'Unsupported method: eth_simulateV1',
    'eth_simulateV1 is not available on your plan',
    'The method eth_simulateV1 is not whitelisted',
  ])('does not ask a node again after "%s"', async message => {
    providers[PROXY_URL].send.mockRejectedValue(rpcError(-32000, message));
    providers[FREE_1].send.mockResolvedValue(ANSWER);
    const chain = loadChain();
    await chain.simulateWalletConnectCalls({from: FROM, calls: [CALL]});
    await chain.simulateWalletConnectCalls({from: FROM, calls: [CALL]});
    expect(providers[PROXY_URL].send).toHaveBeenCalledTimes(1);
  });

  it('answers null when no node has the method', async () => {
    providers[PROXY_URL].send.mockRejectedValue(rpcError(-32601, 'Method not found'));
    providers[FREE_1].send.mockRejectedValue(
      rpcError(-32000, 'eth_simulateV1 is not supported on this chain'),
    );
    await expect(
      loadChain().simulateWalletConnectCalls({from: FROM, calls: [CALL]}),
    ).resolves.toBeNull();
  });

  it('throws when the nodes failed for other reasons, without a toast', async () => {
    const {showToast} = require('utils/toast');
    providers[PROXY_URL].send.mockRejectedValue(new Error('request timeout'));
    providers[FREE_1].send.mockRejectedValue(rpcError(-32005, 'rate limit exceeded'));
    await expect(
      loadChain().simulateWalletConnectCalls({from: FROM, calls: [CALL]}),
    ).rejects.toThrow();
    expect(showToast).not.toHaveBeenCalled();
  });

  describe('with a node that does not answer', () => {
    const silent = () => new Promise(() => {});
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('asks the next node well within the 8 s a swap waits', async () => {
      providers[PROXY_URL].send.mockImplementation(silent);
      providers[FREE_1].send.mockResolvedValue(ANSWER);
      const run = loadChain().simulateWalletConnectCalls({
        from: FROM,
        calls: [CALL],
      });
      await jest.advanceTimersByTimeAsync(4000);
      await expect(Promise.race([run, 'no answer yet'])).resolves.toEqual(
        ANSWER,
      );
    });

    it('still takes the answer of a slow node when the next one cannot help', async () => {
      providers[PROXY_URL].send.mockImplementation(
        () => new Promise(resolve => setTimeout(() => resolve(ANSWER), 6000)),
      );
      providers[FREE_1].send.mockRejectedValue(
        rpcError(-32601, 'Method not found'),
      );
      const run = loadChain().simulateWalletConnectCalls({
        from: FROM,
        calls: [CALL],
      });
      await jest.advanceTimersByTimeAsync(6100);
      await expect(Promise.race([run, 'no answer yet'])).resolves.toEqual(
        ANSWER,
      );
    });
  });

  // A node that is behind may not know the approval yet, so its run fails. It
  // must not decide while a node asked before it is still busy.
  describe('when a run fails', () => {
    const FAILED = [{calls: [{status: '0x0', logs: []}]}];
    const after = (ms, value) => () =>
      new Promise((resolve, reject) =>
        setTimeout(
          () => (value instanceof Error ? reject(value) : resolve(value)),
          ms,
        ),
      );
    const simulate = () =>
      loadChain().simulateWalletConnectCalls({from: FROM, calls: [CALL]});
    const soFar = run => Promise.race([run, Promise.resolve('no answer yet')]);
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('waits for the slow node asked before it', async () => {
      providers[PROXY_URL].send.mockImplementation(after(4000, ANSWER));
      providers[FREE_1].send.mockImplementation(after(200, FAILED));
      const run = simulate();
      await jest.advanceTimersByTimeAsync(3500);
      await expect(soFar(run)).resolves.toBe('no answer yet');
      await jest.advanceTimersByTimeAsync(1000);
      await expect(soFar(run)).resolves.toEqual(ANSWER);
    });

    it('takes the failed run once the node before it has no answer', async () => {
      providers[PROXY_URL].send.mockImplementation(
        after(4000, new Error('request timeout')),
      );
      providers[FREE_1].send.mockImplementation(after(200, FAILED));
      const run = simulate();
      await jest.advanceTimersByTimeAsync(4500);
      await expect(soFar(run)).resolves.toEqual(FAILED);
    });

    it('takes the failed run of the first node at once', async () => {
      providers[PROXY_URL].send.mockImplementation(after(200, FAILED));
      const run = simulate();
      await jest.advanceTimersByTimeAsync(300);
      await expect(soFar(run)).resolves.toEqual(FAILED);
      expect(providers[FREE_1].send).not.toHaveBeenCalled();
    });
  });

  it('treats an answer without calls as a node failure', async () => {
    providers[PROXY_URL].send.mockResolvedValue([{}]);
    providers[FREE_1].send.mockResolvedValue(ANSWER);
    await expect(
      loadChain().simulateWalletConnectCalls({from: FROM, calls: [CALL]}),
    ).resolves.toEqual(ANSWER);
  });
});
