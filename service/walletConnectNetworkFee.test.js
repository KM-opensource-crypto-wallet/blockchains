/**
 * fetchWalletConnectNetworkFee: the exact network fee of a WalletConnect
 * transaction for the request screen (Tron, a single EVM transaction,
 * Solana). Never throws, never waits more than 8 s.
 */
const mockTron = {estimateWalletConnectFee: jest.fn()};
const mockEvm = {estimateWalletConnectFee: jest.fn()};
const mockSolana = {estimateWalletConnectFee: jest.fn()};

jest.mock(
  'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain',
  () => ({
    TronChain: jest.fn(() => mockTron),
  }),
);
jest.mock('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain', () => ({
  EVMChain: jest.fn(() => mockEvm),
}));
jest.mock(
  'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain',
  () => ({
    SolanaChain: jest.fn(() => mockSolana),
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
    for (const method of ['personal_sign', 'wallet_sendCalls']) {
      await expect(
        fetchWalletConnectNetworkFee({
          requestId: 7,
          method,
          chainName: 'ethereum',
          transaction,
        }),
      ).resolves.toEqual({requestId: 7, state: 'none', fee: null});
    }
    expect(mockTron.estimateWalletConnectFee).not.toHaveBeenCalled();
    expect(mockEvm.estimateWalletConnectFee).not.toHaveBeenCalled();
  });

  describe('EVM', () => {
    const evmTx = {
      from: '0x2222',
      to: '0x1111',
      value: '0x0',
      gasLimit: '21000',
      gasPrice: '5000000000',
    };
    const figures = {
      gasNeeded: '46000',
      gasPrice: '30000000000',
      maxFeePerGas: null,
      maxPriorityFeePerGas: null,
      balanceWei: '1000000000000000000',
    };

    it('reads the network figures for the canonical tx on its chain', async () => {
      mockEvm.estimateWalletConnectFee.mockResolvedValue(figures);
      await expect(
        fetchWalletConnectNetworkFee({
          requestId: 7,
          method: 'eth_sendTransaction',
          chainName: 'base',
          evmTx,
        }),
      ).resolves.toEqual({requestId: 7, state: 'ready', fee: figures});
      const {
        EVMChain,
      } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
      expect(EVMChain).toHaveBeenCalledWith('base');
      expect(mockEvm.estimateWalletConnectFee).toHaveBeenCalledWith({
        tx: evmTx,
      });
      // The site's limit is below the estimate.
      expect(logger.info).toHaveBeenCalledWith(
        'walletconnect.network_fee',
        expect.objectContaining({chain: 'base', problem: 'gas_limit'}),
      );
    });

    it('says failed when no node answered, and unavailable without a tx', async () => {
      mockEvm.estimateWalletConnectFee.mockResolvedValue(null);
      await expect(
        fetchWalletConnectNetworkFee({
          requestId: 7,
          method: 'eth_signTransaction',
          chainName: 'ethereum',
          evmTx,
        }),
      ).resolves.toEqual({requestId: 7, state: 'failed', fee: null});
      await expect(
        fetchWalletConnectNetworkFee({
          requestId: 7,
          method: 'eth_sendTransaction',
          chainName: 'ethereum',
          evmTx: null,
        }),
      ).resolves.toEqual({requestId: 7, state: 'unavailable', fee: null});
    });
  });

  describe('Solana', () => {
    const solanaFee = {feeLamports: '5000', problem: null};

    it('reads the fee of one transaction for the signing account', async () => {
      mockSolana.estimateWalletConnectFee.mockResolvedValue(solanaFee);
      await expect(
        fetchWalletConnectNetworkFee({
          requestId: 7,
          method: 'solana_signAndSendTransaction',
          chainName: 'solana',
          transaction: {transaction: 'AQID'},
          account: 'Wallet1111',
        }),
      ).resolves.toEqual({requestId: 7, state: 'ready', fee: solanaFee});
      expect(mockSolana.estimateWalletConnectFee).toHaveBeenCalledWith({
        transactions: ['AQID'],
        account: 'Wallet1111',
      });
    });

    it('reads every transaction of signAllTransactions', async () => {
      mockSolana.estimateWalletConnectFee.mockResolvedValue(solanaFee);
      await fetchWalletConnectNetworkFee({
        requestId: 7,
        method: 'solana_signAllTransactions',
        chainName: 'solana',
        transaction: {transactions: ['AQID', 'BAUG']},
        account: 'Wallet1111',
      });
      expect(mockSolana.estimateWalletConnectFee).toHaveBeenCalledWith({
        transactions: ['AQID', 'BAUG'],
        account: 'Wallet1111',
      });
    });

    it('says unavailable for transactions it cannot read', async () => {
      mockSolana.estimateWalletConnectFee.mockResolvedValue(null);
      await expect(
        fetchWalletConnectNetworkFee({
          requestId: 7,
          method: 'solana_signTransaction',
          chainName: 'solana',
          transaction: {transaction: 'AQID'},
          account: 'Wallet1111',
        }),
      ).resolves.toEqual({requestId: 7, state: 'unavailable', fee: null});
      await expect(
        fetchWalletConnectNetworkFee({
          requestId: 7,
          method: 'solana_signTransaction',
          chainName: 'solana',
          transaction: {},
          account: 'Wallet1111',
        }),
      ).resolves.toEqual({requestId: 7, state: 'unavailable', fee: null});
    });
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
