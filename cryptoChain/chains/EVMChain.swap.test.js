/**
 * EVMChain swap and its fee estimate check the provider's transaction
 * (helper/swapTxGuard) before anything is estimated or signed.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.swap.test.js
 */
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';

jest.mock('utils/toast', () => ({showToast: jest.fn()}), {virtual: true});
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => 'http://127.0.0.1:9'),
  getFreeRPCUrl: jest.fn(() => []),
}));

const WALLET = '0x1111111111111111111111111111111111111111';
// Calls the wallet's own account: with a delegated account that runs
// whatever calls the data lists.
const selfCall = {to: WALLET, data: '0x3593564c', value: '0x0'};

describe('EVMChain swap checks', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('refuses to sign a swap that calls the wallet’s own account', async () => {
    await expect(
      EVMChain('ethereum').swap({
        swapData: selfCall,
        from: WALLET,
        amount: '1',
        privateKey: `0x${'01'.repeat(32)}`,
      }),
    ).rejects.toThrow(/The swap was stopped: it calls your own account/);
  });

  it('refuses to price it, so the screen says why before Confirm', async () => {
    await expect(
      EVMChain('ethereum').getEstimateSwapFee({
        swapData: selfCall,
        fromAddress: WALLET,
        amount: '1',
      }),
    ).rejects.toThrow(/The swap was stopped: it calls your own account/);
  });
});
