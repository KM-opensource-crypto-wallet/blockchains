/**
 * Decode fetched for the WalletConnect review screen: only for the methods
 * that need one, time-limited, and never rejecting.
 *
 *   npx jest dok-wallet-blockchain-networks/service/walletConnectDecode.test.js
 */
import {
  fetchWalletConnectDecodedRequest,
  WALLET_CONNECT_DECODE_TIMEOUT_MS,
} from 'dok-wallet-blockchain-networks/service/walletConnectDecode';

const mockDescribe = jest.fn();
jest.mock(
  'dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain',
  () => ({
    PolkadotChain: jest.fn(() => ({
      describeWalletConnectCall: (...args) => mockDescribe(...args),
    })),
  }),
);

const DATA = {transactionPayload: {method: '0x0a03'}};
const DECODED = {section: 'balances', method: 'transferKeepAlive', args: []};

describe('fetchWalletConnectDecodedRequest', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('decodes a Polkadot transaction request', async () => {
    mockDescribe.mockResolvedValue(DECODED);
    await expect(
      fetchWalletConnectDecodedRequest({
        method: 'polkadot_signTransaction',
        signTypeData: DATA,
      }),
    ).resolves.toEqual(DECODED);
    expect(mockDescribe).toHaveBeenCalledWith({signTypeData: DATA});
  });

  it('asks nothing for other methods', async () => {
    for (const method of [
      'polkadot_signMessage',
      'eth_sendTransaction',
      undefined,
    ]) {
      await expect(
        fetchWalletConnectDecodedRequest({method, signTypeData: DATA}),
      ).resolves.toBeNull();
    }
    expect(mockDescribe).not.toHaveBeenCalled();
  });

  it('resolves null when the decode fails or gives nothing', async () => {
    mockDescribe.mockRejectedValueOnce(new Error('no node'));
    await expect(
      fetchWalletConnectDecodedRequest({
        method: 'polkadot_signTransaction',
        signTypeData: DATA,
      }),
    ).resolves.toBeNull();
    mockDescribe.mockResolvedValueOnce(undefined);
    await expect(
      fetchWalletConnectDecodedRequest({
        method: 'polkadot_signTransaction',
        signTypeData: DATA,
      }),
    ).resolves.toBeNull();
  });

  it('resolves null once the time limit passes', async () => {
    jest.useFakeTimers();
    try {
      mockDescribe.mockReturnValue(new Promise(() => {}));
      const pending = fetchWalletConnectDecodedRequest({
        method: 'polkadot_signTransaction',
        signTypeData: DATA,
      });
      await jest.advanceTimersByTimeAsync(WALLET_CONNECT_DECODE_TIMEOUT_MS);
      await expect(pending).resolves.toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
