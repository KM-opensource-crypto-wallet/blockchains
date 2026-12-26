/**
 * Late answers of the approval for staking: the newest request counts, and a
 * fee the user chose is not replaced by an answer asked for before.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/staking/stakingSlice.late.test.js
 */
import {
  fetchStakingAllowance,
  fetchStakingApproveEstimationFee,
  fetchValidatorByChain,
  stakingSlice,
  updateApproveFees,
} from 'dok-wallet-blockchain-networks/redux/staking/stakingSlice';
import {getChain} from 'dok-wallet-blockchain-networks/cryptoChain';
import {showToast} from 'utils/toast';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/wallet.service', () => ({
  getNativeCoin: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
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
