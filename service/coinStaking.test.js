/**
 * What a coin has staked, as a refresh stores it. "Could not be read" is not
 * "nothing staked": an empty list looks as if the money were gone.
 *
 *   npx jest dok-wallet-blockchain-networks/service/coinStaking.test.js
 */
import {
  getRewardCoin,
  getStakingNotice,
  getUnstakingNote,
  loadStaking,
  loadStakingBalance,
} from 'dok-wallet-blockchain-networks/service/coinStaking';

const coin = {
  symbol: 'USDC',
  decimal: 6,
  currencyRate: 1,
  staking: [{amount: '5.0', validatorInfo: {name: 'Aave'}}],
  stakingInfo: [{label: 'Stake', value: '5 USDC'}],
};
const row = (name, amount) => ({amount, validatorInfo: {name}});
const load = (nativeCoin, coinNow = coin) =>
  loadStaking({nativeCoin, coin: coinNow, price: 2, stakingBalance: '0'});

describe('loadStaking', () => {
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => console.error.mockRestore());

  it('gives the rows in coins and in money, and no notice', async () => {
    const getStakingInfo = jest.fn(async () => [{label: 'Stake'}]);
    const answer = await load({
      getStaking: async () => [row('Aave', '1500000')],
      getStakingInfo,
    });
    expect(answer.staking).toEqual([
      expect.objectContaining({amount: '1.5', fiatAmount: '3.00'}),
    ]);
    expect(getStakingInfo).toHaveBeenCalledWith({
      staking: answer.staking,
      stakingBalance: '0',
    });
    expect(getStakingNotice(answer.stakingInfo)).toBe('');
  });

  it('shows coins that wait for their payout apart from what is staked', async () => {
    const answer = await load({
      getStaking: async () => [
        row('Aave', '1500000'),
        {...row('Maple', '0'), waitingAmount: '2500000'},
      ],
      getStakingInfo: async () => [{label: 'Stake'}],
    });
    expect(answer.staking.map(item => item.validatorInfo.name)).toEqual([
      'Aave',
    ]);
    expect(answer.stakingInfo).toEqual([
      {label: 'Stake'},
      {label: 'Waiting for payout (Maple)', value: '2.5 USDC'},
    ]);
  });

  it('says so when it is not known what waits for its payout', async () => {
    const answer = await load({
      getStaking: async () => [{...row('Maple', '0'), waitingAmount: null}],
    });
    expect(answer).toEqual({
      staking: [],
      stakingInfo: [
        {label: 'Waiting for payout (Maple)', value: 'Could not be loaded'},
      ],
    });
  });

  it('is empty without a notice when nothing is staked', async () => {
    const answer = await load({
      getStaking: async () => [],
      getStakingInfo: async () => [],
    });
    expect(answer).toEqual({staking: [], stakingInfo: []});
  });

  it('keeps the last known list and says so when the network gives no answer', async () => {
    const failing = {
      getStaking: async () => {
        throw new Error('504');
      },
    };
    const first = await load(failing);
    // The price can be another one by now, or in another currency.
    expect(first.staking).toEqual([{...coin.staking[0], fiatAmount: '10.00'}]);
    expect(first.stakingInfo[0]).toEqual(coin.stakingInfo[0]);
    expect(getStakingNotice(first.stakingInfo)).toMatch(/could not be loaded/);
    // Not one more notice with every try.
    const second = await load(failing, {...coin, ...first});
    expect(second).toEqual(first);
  });

  it('shows the new list also when only the rows above it are missing', async () => {
    const answer = await load({
      getStaking: async () => [row('Aave', '7000000')],
      getStakingInfo: async () => {
        throw new Error('504');
      },
    });
    expect(answer.staking.map(item => item.amount)).toEqual(['7.0']);
    expect(answer.stakingInfo[0]).toEqual(coin.stakingInfo[0]);
    expect(getStakingNotice(answer.stakingInfo)).toMatch(/could not be loaded/);
  });

  it('names a provider that could not be read, and shows the others', async () => {
    const answer = await load({
      getStaking: async () => [
        {...row('Morpho'), isUnread: true},
        row('Aave', '1000000'),
      ],
      getStakingInfo: async () => [{label: 'Stake'}],
    });
    expect(answer.staking.map(item => item.validatorInfo.name)).toEqual([
      'Aave',
    ]);
    expect(getStakingNotice(answer.stakingInfo)).toMatch(/with Morpho could/);
  });
});

describe('loadStakingBalance', () => {
  const trx = {
    type: 'coin',
    symbol: 'TRX',
    decimal: 6,
    stakingBalance: '100.0',
    unstakingBalance: '50.0',
    energyBalance: '60.5',
    bandwidthBalance: '39.5',
  };
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => console.error.mockRestore());

  it('gives what the network says', async () => {
    const answer = {
      stakingBalance: '5',
      unstakingBalance: '4',
      energyBalance: '3',
      bandwidthBalance: '2',
    };
    expect(
      await loadStakingBalance({
        nativeCoin: {getStakingBalance: async () => answer},
        coin: trx,
      }),
    ).toEqual({...answer, isUnread: false});
  });

  it.each([
    [
      'keeps the last known amounts',
      trx,
      '100000000',
      '50000000',
      '60500000',
      '39500000',
    ],
    [
      'is 0 for a coin that was never read',
      {type: 'coin', decimal: 6},
      '0',
      '0',
      '0',
      '0',
    ],
  ])(
    '%s without an answer',
    async (_, coinNow, staked, unstaking, energy, bandwidth) => {
      expect(
        await loadStakingBalance({
          nativeCoin: {
            getStakingBalance: async () => {
              throw new Error('504');
            },
          },
          coin: coinNow,
        }),
      ).toEqual({
        stakingBalance: staked,
        unstakingBalance: unstaking,
        energyBalance: energy,
        bandwidthBalance: bandwidth,
        isUnread: true,
      });
    },
  );
});

// A token of the same network holds nothing of it.
it('asks for the staked balance of a network coin only', async () => {
  const getStakingBalance = jest.fn(async () => ({stakingBalance: '5'}));
  const load = coin =>
    loadStakingBalance({nativeCoin: {getStakingBalance}, coin});
  expect((await load({type: 'token', decimal: 6})).stakingBalance).toBe(0);
  expect(getStakingBalance).not.toHaveBeenCalled();
  expect((await load({type: 'coin', decimal: 6})).stakingBalance).toBe('5');
});

describe('getRewardCoin', () => {
  it.each([
    ['another coin has no value in money', 'COMP', {rewardSymbol: 'COMP'}],
    ['the same coin has', 'usdc', {fiatAmount: '4.00'}],
    ['a reward without a name counts as the coin', null, {fiatAmount: '4.00'}],
  ])('%s', (_, symbol, expected) => {
    expect(
      getRewardCoin({symbol, amount: '2'}, {symbol: 'USDC', currencyRate: 2}),
    ).toEqual(expected);
  });
});

it('names the providers that pay out an unstaking later', () => {
  expect(getUnstakingNote('Maple')).toMatch(/^Maple pays this out later/);
  ['Aave', 'Compound', 'Spark', 'Morpho', 'Fluid', '', undefined].forEach(
    name => expect(getUnstakingNote(name)).toBe(''),
  );
});
