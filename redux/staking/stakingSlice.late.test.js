/**
 * Late answers of the approval for staking: the newest request counts, and a
 * fee the user chose is not replaced by an answer asked for before.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/staking/stakingSlice.late.test.js
 */
import {
  executeApprove,
  fetchStakingAllowance,
  fetchStakingApproveEstimationFee,
  fetchValidatorByChain,
  stakingSlice,
  updateApproveFees,
} from 'dok-wallet-blockchain-networks/redux/staking/stakingSlice';
import {getChain} from 'dok-wallet-blockchain-networks/cryptoChain';
import {showToast} from 'utils/toast';
import {isSameVotes} from 'dok-wallet-blockchain-networks/redux/staking/stakingSelectors';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/wallet.service', () => ({
  getNativeCoin: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {
    getStakingAddress: async () => ({stakingProviderAddress: '0xpool'}),
  },
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

const run = (...actions) =>
  actions.reduce(
    (state, action) => stakingSlice.reducer(state, action),
    stakingSlice.getInitialState(),
  );
const allowance = {
  pending: id => fetchStakingAllowance.pending(id, {}),
  done: (id, payload) => fetchStakingAllowance.fulfilled(payload, id, {}),
  failed: id => fetchStakingAllowance.rejected(new Error('x'), id, {}),
};
const fee = {
  pending: id => fetchStakingApproveEstimationFee.pending(id, {}),
  done: (id, transactionFee) =>
    fetchStakingApproveEstimationFee.fulfilled(
      {transactionFee, estimateGas: '50000'},
      id,
      {},
    ),
  failed: id =>
    fetchStakingApproveEstimationFee.rejected(new Error('x'), id, {}),
};

describe('approval for staking', () => {
  it('shows an answer that is not late', () => {
    const state = run(
      allowance.pending('a1'),
      allowance.done('a1', {spender: 's'}),
      fee.pending('f1'),
      fee.done('f1', '1'),
    );
    expect(state).toMatchObject({
      allowanceLoading: false,
      allowanceData: {spender: 's', transactionFee: '1'},
    });
  });

  it('counts the newest allowance', () => {
    const state = run(
      allowance.pending('a1'),
      allowance.pending('a2'),
      allowance.done('a2', {spender: 'new'}),
      allowance.done('a1', {spender: 'old'}),
      allowance.pending('a3'),
      allowance.failed('a2'),
    );
    expect(state).toMatchObject({
      allowanceLoading: true,
      allowanceData: {spender: 'new'},
    });
  });

  it('drops a fee asked for before the newest allowance', () => {
    const state = run(
      allowance.pending('a1'),
      allowance.done('a1', {spender: 'one'}),
      fee.pending('f1'),
      allowance.pending('a2'),
      allowance.done('a2', {spender: 'two'}),
      fee.done('f1', '1'),
    );
    expect(state.allowanceData).toEqual({spender: 'two'});
  });

  it.each([
    ['answer', () => fee.done('f2', '9')],
    ['error', () => fee.failed('f2')],
  ])('keeps the fee the user chose after a late %s', (_, late) => {
    const state = run(
      allowance.pending('a1'),
      allowance.done('a1', {spender: 's'}),
      fee.pending('f1'),
      fee.done('f1', '1'),
      fee.pending('f2'),
      updateApproveFees({gasPrice: '7', convertedChainName: 'ethereum'}),
      late(),
    );
    expect(state.allowanceData).toMatchObject({
      gasFee: '7000000000',
      transactionFee: '0.00035',
    });
  });
});

it.each([
  ['the allowance', fetchStakingAllowance, 'readAllowance'],
  [
    'the fee of the approval',
    fetchStakingApproveEstimationFee,
    'getEstimateFeForAllowanceApprove',
  ],
])(
  'asks for %s with the typed amount of a token without decimals',
  async (_, thunk, method) => {
    const chain = {[method]: jest.fn(async () => ({allowance: 0n}))};
    getChain.mockReturnValue(chain);
    const coin = {_id: 'c1', chain_name: 'ethereum', decimal: 0};
    await thunk({amount: '5'})(
      () => {},
      () => ({
        staking: stakingSlice.getInitialState(),
        wallets: {
          allWallets: [{clientId: 'w1', selectedCoin: 'c1', coins: [coin]}],
          currentWalletClientId: 'w1',
        },
        customRpc: {},
      }),
      undefined,
    );
    expect(chain[method].mock.calls[0][0].amountInWei).toBe(5n);
  },
);

// An empty page would say that this network has no validators.
it.each([
  ['nothing', undefined, 1, false],
  ['an empty list', [], 1, false],
  ['only the own votes', [{validatorAddress: 'a'}], 1, true],
  ['validators', [{validatorAddress: 'a'}], 0, false],
])(
  'says when the node gives %s',
  async (_, validators, toasts, isIncomplete) => {
    showToast.mockClear();
    getChain.mockReturnValue({
      getStakingValidators: async () => ({
        validators,
        selectedVotes: {},
        isIncomplete,
      }),
    });
    await fetchValidatorByChain({chain_name: 'tron'})(
      () => {},
      () => ({
        staking: stakingSlice.getInitialState(),
        wallets: {allWallets: [], currentWalletClientId: 'w1'},
        customRpc: {},
      }),
      undefined,
    );
    expect(showToast).toHaveBeenCalledTimes(toasts);
  },
);

it('compares votes without their order and without empty ones', () => {
  expect(isSameVotes({T1: 3, T2: 5}, {T2: '5', T1: 3, T3: 0})).toBe(true);
  expect(isSameVotes(null, {T1: 0})).toBe(true);
  expect(isSameVotes({T1: 3}, {T1: 4})).toBe(false);
  expect(isSameVotes({T1: 3}, {T2: 3})).toBe(false);
});

it('says why an approval was not sent', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  getChain.mockReturnValue({});
  await executeApprove({})(
    jest.fn(),
    () => ({
      staking: stakingSlice.getInitialState(),
      wallets: {allWallets: [], currentWalletIndex: 0},
    }),
    undefined,
  );
  expect(showToast.mock.lastCall[0]).toMatchObject({
    type: 'errorToast',
    title: 'Approval failed',
    message: 'No private key available',
  });
});
