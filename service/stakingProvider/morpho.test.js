/**
 * The reward server of one provider says nothing: the list of what is staked,
 * and the balance that is read after it, come all the same.
 *
 *   npx jest dok-wallet-blockchain-networks/service/stakingProvider/morpho.test.js
 */
import {EvmStakingProvider} from 'dok-wallet-blockchain-networks/service/stakingProvider';

const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
// Every call to a contract fails at once: only the side servers matter here.
const evmProvider = {
  call: async () => {
    throw new Error('no node');
  },
  resolveName: async name => name,
  provider: null,
};

const loadWithin = ms =>
  Promise.race([
    EvmStakingProvider.getlistOfProviders({
      contractAddress: USDC,
      walletAddress: '0x000000000000000000000000000000000000dEaD',
      evmProvider,
    }).then(list => `list of ${list.length}`),
    new Promise(resolve => setTimeout(() => resolve('still waiting'), ms)),
  ]);

beforeEach(() => {
  ['error', 'log', 'warn'].forEach(name =>
    jest.spyOn(console, name).mockImplementation(() => {}),
  );
});

it('lists what is staked when the reward server refuses', async () => {
  global.fetch = jest.fn(async () => {
    throw new Error('down');
  });
  expect(await loadWithin(9000)).toMatch('list of');
}, 20000);

it('lists what is staked when the reward server says nothing', async () => {
  global.fetch = jest.fn(url =>
    String(url).includes('userRewards')
      ? new Promise(() => {})
      : Promise.reject(new Error('down')),
  );
  expect(await loadWithin(15000)).toMatch('list of');
}, 20000);
