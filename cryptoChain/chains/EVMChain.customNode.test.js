/**
 * The user's own node does not answer: they hear it once, although every
 * question about a site's request makes a new EVMChain().
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.customNode.test.js
 */
import {JsonRpcProvider} from 'ethers';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';
import {showToast} from 'utils/toast';

jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: () => 'http://127.0.0.1:9',
  getFreeRPCUrl: () => [],
}));

const ask = url =>
  EVMChain('ethereum', undefined, url)
    .isNftContract({
      contractAddress: '0x2222222222222222222222222222222222222222',
    })
    .catch(() => null);

it('says once in 15 seconds that a node does not answer', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .spyOn(JsonRpcProvider.prototype, 'send')
    .mockRejectedValue(new Error('offline'));
  jest
    .spyOn(JsonRpcProvider.prototype, '_send')
    .mockRejectedValue(new Error('offline'));
  const now = jest.spyOn(Date, 'now').mockReturnValue(1e12);
  await ask('https://one.test');
  await ask('https://one.test');
  expect(showToast).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledWith(
    // The message offers to drop the server that failed, so it names it.
    expect.objectContaining({
      type: 'rpcError',
      props: expect.objectContaining({
        chain_name: 'ethereum',
        customRpcUrl: 'https://one.test',
      }),
    }),
  );
  await ask('https://two.test');
  expect(showToast).toHaveBeenCalledTimes(2);
  now.mockReturnValue(1e12 + 16000);
  await ask('https://one.test');
  expect(showToast).toHaveBeenCalledTimes(3);
});
