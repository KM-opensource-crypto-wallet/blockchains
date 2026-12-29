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
  expect(known).toMatchObject({...total, isBalanceUnread: false});
  // The total can be wrong now: after an unstaking that TRX would count twice.
  const unread = await refresh(known, {getStakingBalance: noAnswer});
  expect(unread).toMatchObject({...total, isBalanceUnread: true});
});

// After "Unstaking" the network keeps the TRX for 14 days. It must not look as
// if the money were gone, and it must not be counted twice after "Withdraw".
it('counts TRX that is being unstaked in the total, but it cannot be sent', async () => {
  const known = await refresh(trx, {
    getStakingBalance: async () => ({
      stakingBalance: '100000000',
      unstakingBalance: '50000000',
    }),
  });
  const total = {
    totalAmount: '1.0',
    totalCourse: '1.00',
    stakingBalance: '100.0',
    unstakingBalance: '50.0',
    totalBalance: '151.0',
    totalBalanceCourse: '151.00',
  };
  expect(known).toMatchObject({...total, isBalanceUnread: false});
  expect(await refresh(known, {getStakingBalance: noAnswer})).toMatchObject({
    ...total,
    isBalanceUnread: true,
  });
  expect(
    await refresh(known, {
      getBalance: async () => '51000000',
      getStakingBalance: async () => ({stakingBalance: '100000000'}),
    }),
  ).toMatchObject({
    totalAmount: '51.0',
    unstakingBalance: '0',
    totalBalance: '151.0',
  });
});

it.each([
  ['solana', 'SOL', 9],
  ['polkadot', 'DOT', 10],
  ['cardano', 'ADA', 6],
])(
  'counts what is staked on %s in the total',
  async (chain, symbol, decimal) => {
    const coin = {...trx, chain_name: chain, symbol, decimal};
    const one = `1${'0'.repeat(decimal)}`;
    const known = await refresh(coin, {
      getBalance: async () => one,
      getStakingBalance: async () => ({stakingBalance: `2${one.slice(1)}`}),
    });
    const total = {
      totalAmount: '1.0',
      stakingBalance: '2.0',
      totalBalance: '3.0',
    };
    expect(known).toMatchObject(total);
    const unread = await refresh(known, {
      getBalance: async () => one,
      getStakingBalance: noAnswer,
    });
    expect(unread).toMatchObject({...total, isBalanceUnread: true});
  },
);

// A scan of the coins counts it as not checked: everything can be staked.
it('marks a coin that was never read', async () => {
  const sol = {...trx, chain_name: 'solana', symbol: 'SOL', decimal: 9};
  expect(
    await refresh(sol, {
      getBalance: async () => '0',
      getStakingBalance: noAnswer,
    }),
  ).toMatchObject({totalBalance: '0.0', isBalanceUnread: true});
});

it('asks nothing for a wallet with a new phrase', async () => {
  const getStakingBalance = jest.fn();
  getCoin.mockResolvedValue({getStakingBalance});
  await getCoinSnapshot(state, trx, {clientId: 'w1'}, {}, true);
  expect(getStakingBalance).not.toHaveBeenCalled();
});
