/**
 * Network figures for the WalletConnect fee check: asked only when the site
 * set the gas price, time-limited, and never rejecting.
 *
 *   npx jest dok-wallet-blockchain-networks/service/walletConnectFee.test.js
 */
import {
  fetchEvmWalletConnectFeeDefaults,
  fetchEvmWalletConnectFeeEstimate,
  WALLET_CONNECT_FEE_ESTIMATE_TIMEOUT_MS,
} from 'dok-wallet-blockchain-networks/service/walletConnectFee';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';

const mockEstimate = jest.fn();
jest.mock('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain', () => ({
  EVMChain: jest.fn(() => ({
    estimateWalletConnectTx: (...args) => mockEstimate(...args),
  })),
}));

const TX = {from: '0x1', to: '0x2', gasPrice: '0x3b9aca00'};
const ESTIMATE = {
  gasLimit: '21000',
  gasPrice: '30000000000',
  maxFeePerGas: null,
  maxPriorityFeePerGas: null,
};

describe('fetchEvmWalletConnectFeeEstimate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('asks the chain for the canonical tx when the site set a price', async () => {
    mockEstimate.mockResolvedValue(ESTIMATE);
    await expect(
      fetchEvmWalletConnectFeeEstimate({chain_name: 'ethereum', tx: TX}),
    ).resolves.toEqual(ESTIMATE);
    expect(EVMChain).toHaveBeenCalledWith('ethereum', undefined, undefined);
    expect(mockEstimate).toHaveBeenCalledWith({tx: TX});
  });

  it("asks the wallet's own node when it has one", async () => {
    mockEstimate.mockResolvedValue(ESTIMATE);
    const request = {
      chain_name: 'ethereum',
      tx: TX,
      customRpcUrl: 'https://my-node.test',
    };
    for (const ask of [
      fetchEvmWalletConnectFeeEstimate,
      fetchEvmWalletConnectFeeDefaults,
    ]) {
      EVMChain.mockClear();
      await ask(request);
      expect(EVMChain).toHaveBeenCalledWith(
        'ethereum',
        undefined,
        'https://my-node.test',
      );
    }
  });

  it('asks nothing when the wallet sets the fee, or the chain is not known', async () => {
    await expect(
      fetchEvmWalletConnectFeeEstimate({
        chain_name: 'ethereum',
        tx: {from: '0x1', to: '0x2', gasLimit: '0x5208'},
      }),
    ).resolves.toBeNull();
    await expect(
      fetchEvmWalletConnectFeeEstimate({chain_name: undefined, tx: TX}),
    ).resolves.toBeNull();
    await expect(
      fetchEvmWalletConnectFeeEstimate({chain_name: 'ethereum', tx: null}),
    ).resolves.toBeNull();
    expect(mockEstimate).not.toHaveBeenCalled();
  });

  it('resolves null when the chain call fails or gives nothing', async () => {
    mockEstimate.mockRejectedValueOnce(new Error('all nodes down'));
    await expect(
      fetchEvmWalletConnectFeeEstimate({chain_name: 'ethereum', tx: TX}),
    ).resolves.toBeNull();
    mockEstimate.mockResolvedValueOnce(undefined);
    await expect(
      fetchEvmWalletConnectFeeEstimate({chain_name: 'ethereum', tx: TX}),
    ).resolves.toBeNull();
  });

  it('resolves null once the time limit passes', async () => {
    jest.useFakeTimers();
    try {
      mockEstimate.mockReturnValue(new Promise(() => {}));
      const pending = fetchEvmWalletConnectFeeEstimate({
        chain_name: 'ethereum',
        tx: TX,
      });
      await jest.advanceTimersByTimeAsync(
        WALLET_CONNECT_FEE_ESTIMATE_TIMEOUT_MS,
      );
      await expect(pending).resolves.toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

// What Advanced starts from: the network's fees, gas and the next nonce,
// whoever set the fee.
describe('fetchEvmWalletConnectFeeDefaults', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('asks the chain even when the wallet sets the fee', async () => {
    const tx = {from: '0x1', to: '0x2', gasLimit: '0x5208'};
    mockEstimate.mockResolvedValue({...ESTIMATE, nonce: '4'});
    await expect(
      fetchEvmWalletConnectFeeDefaults({chain_name: 'ethereum', tx}),
    ).resolves.toEqual({...ESTIMATE, nonce: '4'});
    expect(mockEstimate).toHaveBeenCalledWith({tx});
  });

  it('asks nothing without a chain or a tx', async () => {
    await expect(
      fetchEvmWalletConnectFeeDefaults({chain_name: undefined, tx: TX}),
    ).resolves.toBeNull();
    await expect(
      fetchEvmWalletConnectFeeDefaults({chain_name: 'ethereum', tx: null}),
    ).resolves.toBeNull();
    expect(mockEstimate).not.toHaveBeenCalled();
  });

  it('resolves null on failure or once the time limit passes', async () => {
    mockEstimate.mockRejectedValueOnce(new Error('all nodes down'));
    await expect(
      fetchEvmWalletConnectFeeDefaults({chain_name: 'ethereum', tx: TX}),
    ).resolves.toBeNull();
    jest.useFakeTimers();
    try {
      mockEstimate.mockReturnValue(new Promise(() => {}));
      const pending = fetchEvmWalletConnectFeeDefaults({
        chain_name: 'ethereum',
        tx: TX,
      });
      await jest.advanceTimersByTimeAsync(
        WALLET_CONNECT_FEE_ESTIMATE_TIMEOUT_MS,
      );
      await expect(pending).resolves.toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
