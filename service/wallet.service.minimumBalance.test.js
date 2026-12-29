/**
 * XRP and Stellar keep a part of the balance in the account. A refresh reads
 * it from the network; without an answer the last known part stays.
 *
 *   npx jest dok-wallet-blockchain-networks/service/wallet.service.minimumBalance.test.js
 */
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {getCoinSnapshot} from 'dok-wallet-blockchain-networks/service/wallet.service';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
}));
const xrp = {
  _id: 'xrp',
  type: 'coin',
  chain_name: 'ripple',
  symbol: 'XRP',
  address: 'rMe',
  decimal: 6,
  minimumBalance: '1',
};
const state = {
  wallets: {allWallets: [], currentWalletClientId: 'w1'},
  currency: {},
  settings: {},
};
const refresh = async nativeCoin => {
  getCoin.mockResolvedValue({
    getBalance: async () => '20000000',
    ...nativeCoin,
  });
  return getCoinSnapshot(state, xrp, {clientId: 'w1'}, {XRP: 2});
};

describe('the part of the balance the network keeps', () => {
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
  afterEach(() => console.warn.mockRestore());

  it('is read with the balance', async () => {
    const coin = await refresh({getMinimumBalance: async () => '1.4'});
    expect(coin).toMatchObject({totalAmount: '20.0', minimumBalance: '1.4'});
  });

  it.each([
    ['the node does not answer', async () => Promise.reject(new Error('504'))],
    ['the network keeps nothing', async () => undefined],
    ['the coin does not know it', undefined],
  ])('stays as it was when %s', async (_, getMinimumBalance) => {
    const coin = await refresh({getMinimumBalance});
    expect(coin).toMatchObject({totalAmount: '20.0', minimumBalance: '1'});
  });
});
