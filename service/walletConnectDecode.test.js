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

const mockMovedTokens = jest.fn();
const mockTokenFees = jest.fn();
jest.mock('dok-wallet-blockchain-networks/helper/hederaWalletConnect', () => ({
  getHederaMovedTokens: (...args) => mockMovedTokens(...args),
}));
jest.mock('dok-wallet-blockchain-networks/service/Hedera', () => ({
  HEDERA: {getTokenFees: (...args) => mockTokenFees(...args)},
}));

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

  it('reads the fees of the tokens a Hedera request moves', async () => {
    const request = {
      method: 'hedera_signAndExecuteTransaction',
      signTypeData: {transactionList: 'AA=='},
    };
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockMovedTokens.mockReturnValue(['0.0.1', '0.0.2']);
    mockTokenFees.mockImplementation(async id => {
      if (id === '0.0.2') {
        throw new Error('no node');
      }
      return {fixed_fees: []};
    });
    await expect(fetchWalletConnectDecodedRequest(request)).resolves.toEqual({
      tokenFees: {'0.0.1': {fixed_fees: []}},
    });

    mockMovedTokens.mockReturnValue([]);
    mockTokenFees.mockClear();
    await expect(fetchWalletConnectDecodedRequest(request)).resolves.toBeNull();
    expect(mockTokenFees).not.toHaveBeenCalled();
    console.warn.mockRestore();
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
