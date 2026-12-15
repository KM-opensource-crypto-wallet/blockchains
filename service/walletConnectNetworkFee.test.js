/**
 * fetchWalletConnectNetworkFee: the exact network fee of a WalletConnect
 * transaction for the request screen, where the chain charges a failed
 * transaction (Tron). Never throws, never waits more than 8 s.
 */
const mockTron = {estimateWalletConnectFee: jest.fn()};

jest.mock(
  'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain',
  () => ({
    TronChain: jest.fn(() => mockTron),
  }),
);
jest.mock('services/logger', () => ({logger: {info: jest.fn()}}));

const {
  fetchWalletConnectNetworkFee,
  WALLET_CONNECT_NETWORK_FEE_TIMEOUT_MS,
} = require('dok-wallet-blockchain-networks/service/walletConnectNetworkFee');
const {logger} = require('services/logger');

const transaction = {raw_data: {contract: [{type: 'TriggerSmartContract'}]}};
const fee = {type: 'TriggerSmartContract', feeSun: 9976400, problem: 'balance'};

describe('fetchWalletConnectNetworkFee', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('reads the fee of a Tron transaction', async () => {
    mockTron.estimateWalletConnectFee.mockResolvedValue(fee);
    await expect(
      fetchWalletConnectNetworkFee({
        requestId: 7,
        method: 'tron_signTransaction',
        chainName: 'tron',
        transaction,
      }),
    ).resolves.toEqual({requestId: 7, state: 'ready', fee});
    expect(mockTron.estimateWalletConnectFee).toHaveBeenCalledWith({
      transaction,
    });
    expect(logger.info).toHaveBeenCalledWith(
      'walletconnect.network_fee',
      expect.objectContaining({
        chain: 'tron',
        state: 'ready',
        problem: 'balance',
      }),
    );
  });

  it('has nothing to read for other methods', async () => {
    await expect(
      fetchWalletConnectNetworkFee({
        requestId: 7,
        method: 'eth_sendTransaction',
        chainName: 'ethereum',
        transaction,
      }),
    ).resolves.toEqual({requestId: 7, state: 'none', fee: null});
    expect(mockTron.estimateWalletConnectFee).not.toHaveBeenCalled();
  });

  it('says when it cannot price the transaction', async () => {
    mockTron.estimateWalletConnectFee.mockResolvedValue(null);
    await expect(
      fetchWalletConnectNetworkFee({
        requestId: 7,
        method: 'tron_sendTransaction',
        chainName: 'tron',
        transaction,
      }),
    ).resolves.toEqual({requestId: 7, state: 'unavailable', fee: null});
  });

  it('says failed when the nodes failed', async () => {
    mockTron.estimateWalletConnectFee.mockRejectedValue(new Error('down'));
    await expect(
      fetchWalletConnectNetworkFee({
        requestId: 7,
        method: 'tron_signTransaction',
        chainName: 'tron',
        transaction,
      }),
    ).resolves.toEqual({requestId: 7, state: 'failed', fee: null});
  });

  it('gives up after 8 s', async () => {
    jest.useFakeTimers();
    mockTron.estimateWalletConnectFee.mockReturnValue(new Promise(() => {}));
    const pending = fetchWalletConnectNetworkFee({
      requestId: 7,
      method: 'tron_signTransaction',
      chainName: 'tron',
      transaction,
    });
    jest.advanceTimersByTime(WALLET_CONNECT_NETWORK_FEE_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({
      requestId: 7,
      state: 'failed',
      fee: null,
    });
    expect(WALLET_CONNECT_NETWORK_FEE_TIMEOUT_MS).toBe(8000);
  });
});
