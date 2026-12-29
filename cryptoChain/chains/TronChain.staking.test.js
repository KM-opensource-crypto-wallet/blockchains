/**
 * The votes of a Tron account are on the account itself; TronScan only gives
 * the names. Without it the votes must still show, and a vote for somebody
 * who is not in its list must not be left out of the voting page: a new vote
 * replaces all old ones.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/TronChain.staking.test.js
 */
import {TronWeb} from 'tronweb';
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';
import {TronScan} from 'dok-wallet-blockchain-networks/service/tronScan';

jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => ''),
  getRPCUrl: jest.fn(() => 'http://tron.test'),
}));
jest.mock('dok-wallet-blockchain-networks/service/tronScan', () => ({
  TronScan: {getAllValidators: jest.fn()},
}));
jest.mock('tronweb', () => ({TronWeb: jest.fn()}));

// Another one for each test: an account is kept for 10 seconds.
let ME;
let count = 0;
const LISTED = 'TListed';
const UNLISTED = 'TUnlisted';
let getAccount;

beforeEach(() => {
  count += 1;
  ME = `TOwner${count}`;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  getAccount = jest.fn(async () => ({
    address: `hex:${ME}`,
    votes: [
      {vote_address: `hex:${LISTED}`, vote_count: 7},
      {vote_address: `hex:${UNLISTED}`, vote_count: 5},
    ],
  }));
  TronWeb.address = {fromHex: hex => hex.replace('hex:', '')};
  TronWeb.mockImplementation(() => ({
    trx: {getAccount, getUnconfirmedAccount: getAccount},
    address: {toHex: address => `hex:${address}`},
    fullNode: {instance: {defaults: {}}},
    solidityNode: {instance: {defaults: {}}},
    setAddress: jest.fn(),
  }));
  TronScan.getAllValidators.mockResolvedValue({
    data: [
      {address: 'TOther', name: 'Other', votes: 100},
      {address: LISTED, name: 'Listed', votes: 90},
    ],
  });
});
afterEach(() => jest.restoreAllMocks());

const votes = async () =>
  (await TronChain().getStaking({address: ME})).map(item => [
    item.validatorInfo.name,
    item.amount,
  ]);

describe('getStaking', () => {
  it('names the votes', async () => {
    expect(await votes()).toEqual([
      ['Listed', '7000000'],
      [UNLISTED, '5000000'],
    ]);
  });

  it('shows the votes also without the names', async () => {
    // TronScan has no answer: the service gives undefined.
    TronScan.getAllValidators.mockResolvedValue(undefined);
    expect(await votes()).toEqual([
      [LISTED, '7000000'],
      [UNLISTED, '5000000'],
    ]);
  });

  it('says that the account could not be read, not that it has no votes', async () => {
    getAccount.mockRejectedValue(new Error('timeout'));
    await expect(votes()).rejects.toThrow('timeout');
  });
});

describe('getStakingValidators', () => {
  it('lists every vote of the account first, also one that is not in the list', async () => {
    const {validators, selectedVotes} = await TronChain().getStakingValidators({
      address: ME,
    });
    expect(selectedVotes).toEqual({[LISTED]: 7, [UNLISTED]: 5});
    expect(validators.map(item => item.validatorAddress)).toEqual([
      UNLISTED,
      LISTED,
      'TOther',
    ]);
    expect(validators[0].name).toBe(UNLISTED);
  });

  it('says that only the own votes are there when TronScan has no answer', async () => {
    const read = () => TronChain().getStakingValidators({address: ME});
    expect((await read()).isIncomplete).toBe(false);
    TronScan.getAllValidators.mockResolvedValue(undefined);
    const {isIncomplete, validators} = await read();
    expect(isIncomplete).toBe(true);
    expect(validators).toHaveLength(2);
  });
});

// 0 or an empty list would look as if the staked TRX were gone.
it.each(['getStakingBalance', 'getStakingInfo'])(
  '%s says that the account could not be read',
  async read => {
    getAccount.mockRejectedValue(new Error('timeout'));
    await expect(
      TronChain()[read]({address: ME, staking: [], stakingBalance: '100'}),
    ).rejects.toThrow('timeout');
  },
);

// A node can answer with a page or an error and HTTP 200. Read as an account,
// it would say that nothing is staked.
it.each([
  ['an error', {Error: 'class java.lang.NullPointerException : null'}],
  ['a page', '<html>504</html>'],
  ['nothing', null],
])('takes %s for no answer', async (_, answer) => {
  for (const read of [
    'getBalance',
    'getStakingBalance',
    'getStakingInfo',
    'getStaking',
  ]) {
    getAccount.mockResolvedValue(answer);
    await expect(
      TronChain()[read]({address: ME, staking: [], stakingBalance: '100'}),
    ).rejects.toThrow('could not be read');
  }
});

// Answers of real accounts (28 Dec 2026), without their addresses. TRX that is
// being unstaked, or staked for another account, is not in `frozenV2`.
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-28T12:00:00').getTime();
const UNSTAKING = {
  balance: 706522,
  frozenV2: [{}, {type: 'ENERGY'}, {type: 'TRON_POWER'}],
  unfrozenV2: [
    {
      type: 'ENERGY',
      unfreeze_amount: 160500017,
      unfreeze_expire_time: NOW + 14 * DAY,
    },
  ],
};
const LENT = {
  balance: 13360462,
  frozenV2: [
    {amount: 10257672693},
    {type: 'ENERGY', amount: 377677873108},
    {type: 'TRON_POWER'},
  ],
  delegated_frozenV2_balance_for_bandwidth: 114442327307,
  account_resource: {delegated_frozenV2_balance_for_energy: 328452126892},
  votes: [{vote_address: `hex:${LISTED}`, vote_count: 830830}],
};
// The node names the address of every account it knows.
const answerWith = account =>
  getAccount.mockResolvedValue(
    Object.keys(account).length ? {address: `hex:${ME}`, ...account} : account,
  );

describe('getStakingBalance', () => {
  const read = account => {
    answerWith(account);
    return TronChain().getStakingBalance({address: ME});
  };

  it('gives what is being unstaked, apart from what is staked', async () => {
    expect(await read(UNSTAKING)).toEqual({
      stakingBalance: '0',
      unstakingBalance: '160500017',
      energyBalance: '0',
      bandwidthBalance: '0',
    });
  });

  // The balance beside it is read fresh. An account from before "Withdraw"
  // would count the same TRX twice.
  it('never takes an account it read before', async () => {
    const address = `hex:${ME}`;
    await read({...UNSTAKING, address});
    expect(
      await read({address, balance: 161206539, frozenV2: []}),
    ).toMatchObject({unstakingBalance: '0'});
  });

  it('counts TRX that waits for "Withdraw" too, and what has no type', async () => {
    expect(
      await read({
        frozenV2: [{amount: 5}],
        unfrozenV2: [
          {unfreeze_amount: 1000000, unfreeze_expire_time: NOW - 400 * DAY},
          {type: 'ENERGY', unfreeze_amount: 7, unfreeze_expire_time: NOW + DAY},
          {type: 'ENERGY'},
        ],
      }),
    ).toMatchObject({stakingBalance: '5', unstakingBalance: '1000007'});
  });

  it('counts what is staked for other accounts, but not as TRX to unstake', async () => {
    expect(await read(LENT)).toEqual({
      stakingBalance: '830830000000',
      unstakingBalance: '0',
      energyBalance: '377677873108',
      bandwidthBalance: '10257672693',
    });
  });

  it.each([[{}], [{balance: 5}]])('is 0 for %j', async account => {
    expect(await read(account)).toMatchObject({
      stakingBalance: '0',
      unstakingBalance: '0',
    });
  });
});

describe('getStakingInfo', () => {
  const rows = async (account, {stakingBalance = '0', staking = []} = {}) => {
    TronWeb.mockImplementation(() => ({
      trx: {
        getUnconfirmedAccount: async () => ({
          address: `hex:${ME}`,
          ...account,
        }),
        getUnconfirmedReward: async () => 0,
        getAvailableUnfreezeCount: async () => ({count: 30}),
      },
      address: {toHex: address => `hex:${address}`},
      fromSun: sun => String(Number(sun) / 1e6),
      fullNode: {instance: {defaults: {}}},
      solidityNode: {instance: {defaults: {}}},
      setAddress: jest.fn(),
    }));
    const info = await TronChain().getStakingInfo({
      address: ME,
      staking,
      stakingBalance,
    });
    return info.map(({label, value}) => `${label}: ${value}`);
  };
  beforeEach(() => jest.useFakeTimers({now: NOW, doNotFake: ['nextTick']}));
  afterEach(() => jest.useRealTimers());

  it('says until when TRX is being unstaked', async () => {
    expect(await rows(UNSTAKING)).toEqual([
      'Stake: 0 TRX',
      'Available Vote: 0 TRX',
      'Unstaking until 11 Jan 2027: 160.500017 TRX',
    ]);
  });

  // The rows are told apart by their label.
  it('has one row per day, the next one first, and one for what is ready', async () => {
    const entry = (amount, days) => ({
      unfreeze_amount: amount * 1e6,
      unfreeze_expire_time: NOW + days * DAY,
    });
    expect(
      await rows({
        unfrozenV2: [
          entry(5, 9),
          entry(1, 3),
          entry(2, 3.1),
          entry(4, -1),
          entry(3, -20),
          entry(0, 5),
        ],
      }),
    ).toEqual([
      'Stake: 0 TRX',
      'Available Vote: 0 TRX',
      'Unstaking until 31 Dec 2026: 3 TRX',
      'Unstaking until 6 Jan 2027: 5 TRX',
      'Withdraw: 7 TRX',
    ]);
  });

  it('names what is staked for others, which counts for the votes', async () => {
    expect(
      await rows(LENT, {
        stakingBalance: '830830',
        staking: [{amount: '830830'}],
      }),
    ).toEqual([
      'Stake: 830830 TRX',
      'Available Vote: 0 TRX',
      'Staked for others: 442894.454199 TRX',
    ]);
  });
});
