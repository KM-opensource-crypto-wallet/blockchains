import {selectCurrentCoin} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {validateNumber} from 'dok-wallet-blockchain-networks/helper';

// Stable fallback: a fresh []/{} per call makes useSelector warn and rerender.
// Read-only - shared by every caller.
const EMPTY_ARRAY = [];

export const getStakingLoading = state => state.staking.loading;
export const getStakingAllowance = state => state.staking.allowanceData;
export const getStakingAllowanceLoading = state =>
  state.staking.allowanceLoading;
export const getApproveLoading = state => state.staking.approveLoading;
export const getStakingError = state => state.staking.error;
export const getStakingValidatorsByChain = state => {
  const validators = state.staking.validators;
  const currentCoin = selectCurrentCoin(state);
  return validators[currentCoin?.chain_name] || EMPTY_ARRAY;
};

export const getSelectedVotes = state => {
  return state.staking.selectedVotes;
};

/** Whether two sets of votes are the same; 0 votes count as none. */
export const isSameVotes = (first, second) => {
  const read = votes =>
    Object.entries(votes ?? {})
      .map(([address, count]) => [address, validateNumber(count) || 0])
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify(read(first)) === JSON.stringify(read(second));
};

export const countSelectedVotes = state => {
  const selectedVotes = getSelectedVotes(state);
  const allVotes = selectedVotes ? Object.values(selectedVotes) : [];
  let totalNumber = 0;
  allVotes.forEach(item => {
    const number = validateNumber(item) || 0;
    totalNumber += number;
  });
  return totalNumber;
};
