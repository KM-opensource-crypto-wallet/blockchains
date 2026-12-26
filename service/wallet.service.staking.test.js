/**
 * The list of stakes is loaded only when it is asked for (the staking page). A
 * refresh that does not ask, as the coin page does, must not empty it: then
 * there would be no last known list to show when the network gives no answer.
 *
 *   npx jest dok-wallet-blockchain-networks/service/wallet.service.staking.test.js
 */
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {getCoinSnapshot} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {getStakingNotice} from 'dok-wallet-blockchain-networks/service/coinStaking';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
}));
const state = {
  wallets: {allWallets: [], currentWalletClientId: 'w1'},
  currency: {},
  settings: {},
};
const refresh = (coin, nativeCoin, isFetchStaking) => {
  getCoin.mockResolvedValue({getBalance: async () => '1000000', ...nativeCoin});
  return getCoinSnapshot(
    state,
    coin,
    {clientId: 'w1'},
    {TRX: 1, USDC: 1},
    false,
    false,
    isFetchStaking,
  );
};
const noAnswer = async () => {
  throw new Error('504');
};
const trx = {
  _id: 'trx',
  type: 'coin',
  chain_name: 'tron',
  symbol: 'TRX',
  address: 'TMe',
  decimal: 6,
};
const usdc = {
  _id: 'usdc',
  type: 'token',
  chain_name: 'ethereum',
  symbol: 'USDC',
  address: '0xme',
  decimal: 6,
};

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => console.error.mockRestore());

it('keeps the stakes through a refresh that does not ask for them', async () => {
  const staked = await refresh(
    usdc,
    {
      getStaking: async () => [
        {amount: '500000000', validatorInfo: {name: 'Aave'}},
      ],
      getStakingInfo: async () => [{label: 'Stake', value: '500 USDC'}],
    },
    true,
  );
  const {staking, stakingInfo} = staked;
  expect(staking[0].amount).toBe('500.0');
  const coinPage = await refresh(staked, {});
  expect(coinPage).toMatchObject({staking, stakingInfo});
  const noNode = await refresh(coinPage, {getStaking: noAnswer}, true);
  expect(noNode.staking).toEqual(staking);
  expect(noNode.stakingInfo[0]).toEqual(stakingInfo[0]);
  expect(getStakingNotice(noNode.stakingInfo)).not.toBe('');
  const nothingLeft = await refresh(
    coinPage,
    {getStaking: async () => [], getStakingInfo: async () => []},
    true,
  );
  expect(nothingLeft).toMatchObject({staking: [], stakingInfo: []});
});

it('is an empty list for a coin nobody asked for yet', async () => {
  expect(await refresh(usdc, {})).toMatchObject({staking: [], stakingInfo: []});
});

it('counts staked TRX in the total, also when the staking cannot be read', async () => {
  const read = {
    getStakingBalance: async () => ({
      stakingBalance: '100000000',
      energyBalance: '60000000',
      bandwidthBalance: '40000000',
    }),
  };
  const total = {
    totalAmount: '1.0',
    stakingBalance: '100.0',
    totalBalance: '101.0',
    totalBalanceCourse: '101.00',
    energyBalance: '60.0',
    bandwidthBalance: '40.0',
  };
  const known = await refresh(trx, read);
  expect(known).toMatchObject(total);
  const unread = await refresh(known, {getStakingBalance: noAnswer});
  expect(unread).toMatchObject(total);
});
