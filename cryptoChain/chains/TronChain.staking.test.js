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

const ME = 'TOwner';
const LISTED = 'TListed';
const UNLISTED = 'TUnlisted';
let getAccount;

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  getAccount = jest.fn(async () => ({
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
