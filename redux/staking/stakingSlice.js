import {createAsyncThunk, createSlice} from '@reduxjs/toolkit';
import {captureError} from 'services/logger';
import {getChain} from 'dok-wallet-blockchain-networks/cryptoChain';
import {countSelectedVotes, getSelectedVotes} from './stakingSelectors';
import {approvalErrorToast} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {
  convertToSmallAmount,
  parseBalance,
  validateNumber,
} from 'dok-wallet-blockchain-networks/helper';
import {requireShownSpender} from 'dok-wallet-blockchain-networks/helper/approvalSpender';
import {applyApproveGasPrice} from 'dok-wallet-blockchain-networks/helper/approveFees';
import {
  selectCurrentCoin,
  selectCurrentWallet,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {selectCustomRpcUrlByChainAndWallet} from 'dok-wallet-blockchain-networks/redux/customRpc/customRpcSelectors';
import {ethers} from 'ethers';
import {getNativeCoin} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {EvmStakingProvider} from 'dok-wallet-blockchain-networks/service/stakingProvider';
import {showToast} from 'utils/toast';

const initialState = {
  loading: true,
  error: null,
  validators: {},
  selectedVotes: {},
  allowanceData: null,
  allowanceLoading: false,
  // The newest requests: an answer to an older one is dropped.
  allowanceRequestId: null,
  approveFeeRequestId: null,
  approveLoading: false,
};

export const fetchStakingAllowance = createAsyncThunk(
  'staking/fetchStakingAllowance',
  async (payload, thunkAPI) => {
    const currentState = thunkAPI.getState();
    const currentCoin = selectCurrentCoin(currentState);
    const currentWallet = selectCurrentWallet(currentState);
    const chain_name = currentCoin?.chain_name;
    const customRPC = selectCustomRpcUrlByChainAndWallet(
      chain_name,
      currentWallet?.clientId,
    )(currentState);
    const chain = getChain(chain_name, currentWallet?.phrase, customRPC);
    const decimals = currentCoin?.decimal ?? 18;
    const amountInWei = BigInt(
      convertToSmallAmount(payload.amount.toString(), decimals),
    );
    const {stakingProviderAddress} = await EvmStakingProvider.getStakingAddress(
      {
        contractAddress: currentCoin?.contractAddress,
        stakingProviderName: payload.stakingProviderName,
      },
    );
    const result = await chain.readAllowance({
      from: currentCoin?.address,
      contractAddress: currentCoin?.contractAddress,
      spenderAddress: stakingProviderAddress,
      amountInWei,
    });
    return {
      allowanceFormatted: parseBalance(result.allowance, decimals),
      requiredFormatted: parseBalance(result.required, decimals),
      stakeAmountFormatted: parseBalance(amountInWei, decimals),
      amountInWeiStr: amountInWei.toString(),
      isApproved: result.isApproved,
      needsReset: result.needsReset,
      decimal: currentCoin?.decimal,
      // Shown on the approval sheet; executeApprove approves only this.
      spender: stakingProviderAddress,
    };
  },
);

export const fetchStakingApproveEstimationFee = createAsyncThunk(
  'staking/fetchStakingApproveEstimationFee',
  async (payload, thunkAPI) => {
    const currentState = thunkAPI.getState();
    const currentCoin = selectCurrentCoin(currentState);
    const currentWallet = selectCurrentWallet(currentState);
    const chain_name = currentCoin?.chain_name;
    const customRPC = selectCustomRpcUrlByChainAndWallet(
      chain_name,
      currentWallet?.clientId,
    )(currentState);
    const chain = getChain(chain_name, currentWallet?.phrase, customRPC);
    const decimals = currentCoin?.decimal ?? 18;
    const amountInWei =
      payload.allowanceType === 'unlimited'
        ? ethers.MaxUint256
        : BigInt(convertToSmallAmount(payload.amount.toString(), decimals));
    const allowanceData = currentState?.staking?.allowanceData;
    const allowance = BigInt(
      convertToSmallAmount(allowanceData?.allowanceFormatted, decimals) || '0',
    );
    const {stakingProviderAddress} = await EvmStakingProvider.getStakingAddress(
      {
        contractAddress: currentCoin?.contractAddress,
        stakingProviderName: payload.stakingProviderName,
      },
    );
    const result = await chain.getEstimateFeForAllowanceApprove({
      isFetchNonce: payload.isFetchNonce,
      from: currentCoin?.address,
      contractAddress: currentCoin?.contractAddress,
      spenderAddress: stakingProviderAddress,
      amountInWei,
      feesType: payload.feesType,
      nonce: payload.nonce,
      allowance: allowance,
      // executeApprove sends a zero-first reset for these tokens, so the quote
      // has to cover both transactions. The exchange flow already passes this.
      needsReset: allowanceData?.needsReset,
    });
    return {
      gasFee: result.gasFee?.toString() ?? null,
      maxPriorityFeePerGas: result.maxPriorityFeePerGas?.toString() ?? null,
      feesOptions: result.feesOptions ?? null,
      estimateGas: result.estimateGas?.toString() ?? null,
      nonce: result.nonce ?? null,
      transactionFee: result.fee,
      l1Fees: result.l1Fees?.toString() ?? null,
      // Accurate on-chain flag from readAllowance. Storing !!result.allowance
      // here would over-double the fee on a custom gas edit for tokens that
      // have a non-zero allowance but need no reset-to-zero.
      needsReset: allowanceData?.needsReset,
    };
  },
);

export const fetchValidatorByChain = createAsyncThunk(
  'staking/fetchValidatorByChain',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    const currentState = thunkAPI.getState();
    const currentCoin = selectCurrentCoin(currentState);
    const currentWallet = selectCurrentWallet(currentState);
    dispatch(setStakingLoading(true));
    const chain_name = payload?.chain_name;
    const customRPC = selectCustomRpcUrlByChainAndWallet(
      chain_name,
      currentWallet?.clientId,
    )(currentState);
    const chain = getChain(chain_name, currentWallet?.phrase, customRPC);
    const finalPayload = {
      chain_name,
      address: currentCoin?.address,
      contractAddress: currentCoin?.contractAddress,
    };
    const {selectedVotes, validators, isIncomplete} =
      await chain.getStakingValidators(finalPayload);
    if (!validators?.length || isIncomplete) {
      showToast({
        type: 'errorToast',
        title: 'Validators not loaded',
        message:
          'The list of validators could not be loaded. Please try again later.',
      });
    }
    return {
      validators: {[chain_name]: validators},
      selectedVotes,
    };
  },
);

export const onAddVotes = createAsyncThunk(
  'staking/onAddVotes',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    const currentState = thunkAPI.getState();
    const address = payload?.address;
    const localSelectedVotes = getSelectedVotes(currentState);
    const selectedTotal = countSelectedVotes(currentState);
    const currentCoin = selectCurrentCoin(currentState);
    const availableAmount = Math.floor(
      validateNumber(currentCoin?.stakingBalance) || 0,
    );
    const tempSelectedVotes = {...localSelectedVotes};
    const previousValues = tempSelectedVotes[address] || 0;
    const newValue = 5;
    if (selectedTotal + 5 > availableAmount) {
      const newAmountAdded = availableAmount - selectedTotal;
      tempSelectedVotes[address] = Math.floor(previousValues + newAmountAdded);
    } else {
      tempSelectedVotes[address] = Math.floor(previousValues + newValue);
    }
    dispatch(setSelectedVotes(tempSelectedVotes));
  },
);

export const onMinusVotes = createAsyncThunk(
  'staking/onAddVotes',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    const currentState = thunkAPI.getState();
    const address = payload?.address;
    const localSelectedVotes = getSelectedVotes(currentState);
    const tempSelectedVotes = {...localSelectedVotes};
    const previousValues = tempSelectedVotes[address] || 0;
    const newValue = 5;
    if (previousValues - 5 < 0) {
      tempSelectedVotes[address] = 0;
    } else {
      tempSelectedVotes[address] = Math.floor(previousValues - newValue);
    }
    dispatch(setSelectedVotes(tempSelectedVotes));
  },
);

export const onChangeVotes = createAsyncThunk(
  'staking/onAddVotes',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    const currentState = thunkAPI.getState();
    const address = payload?.address;
    const value = validateNumber(payload?.value);
    const localSelectedVotes = getSelectedVotes(currentState);
    const tempSelectedVotes = {...localSelectedVotes};
    if (!value || value < 0) {
      tempSelectedVotes[address] = 0;
      dispatch(setSelectedVotes(tempSelectedVotes));
      return;
    }
    const selectedTotal = countSelectedVotes(currentState);
    const currentCoin = selectCurrentCoin(currentState);
    const availableAmount = Math.floor(
      validateNumber(currentCoin?.stakingBalance) || 0,
    );
    const previousValues = tempSelectedVotes[address] || 0;
    if (selectedTotal - previousValues + value > availableAmount) {
      return;
    } else {
      tempSelectedVotes[address] = Math.floor(value);
    }
    dispatch(setSelectedVotes(tempSelectedVotes));
  },
);

export const executeApprove = createAsyncThunk(
  'staking/executeApprove',
  async (payload, thunkAPI) => {
    try {
      const currentState = thunkAPI.getState();
      const currentCoin = selectCurrentCoin(currentState);
      const currentWallet = selectCurrentWallet(currentState);
      const chain_name = currentCoin?.chain_name;
      const customRPC = selectCustomRpcUrlByChainAndWallet(
        chain_name,
        currentWallet?.clientId,
      )(currentState);
      const chain = getChain(chain_name, currentWallet?.phrase, customRPC);
      const nativeCoin = await getNativeCoin(currentState);
      const privateKey = nativeCoin?.privateKey;
      if (!privateKey) {
        throw new Error('No private key available');
      }
      const allowanceData = currentState?.staking?.allowanceData;
      const decimals = currentCoin?.decimal;
      const allowance = BigInt(
        convertToSmallAmount(allowanceData?.allowanceFormatted, decimals) ||
          '0',
      );
      const amountInWei =
        payload.allowanceType === 'unlimited'
          ? ethers.MaxUint256
          : BigInt(allowanceData?.amountInWeiStr || '0');

      // approve() expects gasFee/maxPriorityFeePerGas as bigint (wei); the UI
      // sends them as wei strings. Coerce here so the user's selected/custom gas
      // price is actually used instead of being silently re-fetched. feesType is
      // forwarded as a fallback for the (now rare) case where gasFee is absent.
      const toWeiBigInt = value => {
        if (value == null || value === '') {
          return undefined;
        }
        try {
          return BigInt(value);
        } catch (e) {
          return undefined;
        }
      };

      const {stakingProviderAddress} =
        await EvmStakingProvider.getStakingAddress({
          contractAddress: currentCoin?.contractAddress,
          stakingProviderName: payload.stakingProviderName,
        });
      requireShownSpender(allowanceData?.spender, stakingProviderAddress);

      const {confirmTransaction} = await chain.approve({
        from: currentCoin?.address,
        contractAddress: currentCoin?.contractAddress,
        privateKey,
        spenderAddress: stakingProviderAddress,
        amountInWei,
        nonce: payload?.nonce,
        gasFee: toWeiBigInt(payload.gasFee),
        estimateGas: payload.estimateGas,
        maxPriorityFeePerGas: toWeiBigInt(payload.maxPriorityFeePerGas),
        feesType: payload.feesType,
        allowance,
        // Detected by fetchStakingAllowance via simulation. Without it, tokens
        // that revert approve() while a non-zero allowance exists (USDT-style)
        // can never be approved for staking.
        needsReset: allowanceData?.needsReset,
      });

      if (confirmTransaction === 'pending') {
        setTimeout(() => {
          showToast({
            type: 'warningToast',
            title: 'Transaction pending',
            message: 'Transaction take too long. Please check again later',
          });
        }, 500);
      } else if (confirmTransaction?.status === 'failed') {
        setTimeout(() => {
          showToast({
            type: 'errorToast',
            title: 'Transaction Failed',
            message:
              'Your transaction failed on the network. Please try again.',
          });
        }, 400);
        return thunkAPI.rejectWithValue('Transaction failed');
      } else if (confirmTransaction) {
        return {
          tx_hash: confirmTransaction?.hash || '',
        };
      }
    } catch (error) {
      captureError(error, {
        tags: {
          area: 'staking',
          op: 'approve',
          chain_name: selectCurrentCoin(thunkAPI.getState())?.chain_name,
          provider: payload?.stakingProviderName,
        },
      });
      showToast(approvalErrorToast(error));
      return thunkAPI.rejectWithValue(error?.message || 'Something went wrong');
    }
  },
);

export const stakingSlice = createSlice({
  name: 'staking',
  initialState,
  reducers: {
    setStakingLoading(state, {payload}) {
      state.loading = payload;
    },
    setSelectedVotes(state, {payload}) {
      state.selectedVotes = payload;
    },
    updateApproveFees(state, {payload}) {
      applyApproveGasPrice(state.allowanceData, payload);
      // An estimate still on its way was asked before this fee was chosen.
      state.approveFeeRequestId = null;
    },
  },
  extraReducers: builder => {
    // The newest request for the allowance and for the fee of its approval
    // counts; an answer to an older one is dropped.
    builder.addCase(fetchStakingAllowance.pending, (state, {meta}) => {
      state.allowanceLoading = true;
      state.allowanceRequestId = meta.requestId;
      state.approveFeeRequestId = null;
    });
    builder.addCase(
      fetchStakingAllowance.fulfilled,
      (state, {payload, meta}) => {
        if (state.allowanceRequestId === meta.requestId) {
          state.allowanceLoading = false;
          state.allowanceData = payload;
        }
      },
    );
    builder.addCase(fetchStakingAllowance.rejected, (state, {meta}) => {
      if (state.allowanceRequestId === meta.requestId) {
        state.allowanceLoading = false;
        state.allowanceData = null;
      }
    });
    builder.addCase(
      fetchStakingApproveEstimationFee.pending,
      (state, {meta}) => {
        state.approveFeeRequestId = meta.requestId;
      },
    );
    builder.addCase(
      fetchStakingApproveEstimationFee.fulfilled,
      (state, {payload, meta}) => {
        if (state.approveFeeRequestId === meta.requestId) {
          state.allowanceData = {...state.allowanceData, ...payload};
        }
      },
    );
    builder.addCase(
      fetchStakingApproveEstimationFee.rejected,
      (state, {meta}) => {
        if (state.approveFeeRequestId !== meta.requestId) {
          return;
        }
        state.allowanceData = {
          ...state.allowanceData,
          gasFee: null,
          maxPriorityFeePerGas: null,
          feesOptions: null,
          estimateGas: null,
          nonce: null,
          transactionFee: null,
        };
      },
    );
    builder.addCase(fetchValidatorByChain.fulfilled, (state, {payload}) => {
      const {validators, selectedVotes} = payload;
      return {
        ...state,
        selectedVotes: selectedVotes ? selectedVotes : {},
        validators: {...state.validators, ...validators},
        loading: false,
        error: null,
      };
    });
    builder.addCase(fetchValidatorByChain.rejected, (state, {payload}) => {
      console.error('fetchValidatorByChain rejected');
      state.error = payload;
      state.loading = false;
    });
    builder.addCase(executeApprove.pending, state => {
      state.approveLoading = true;
    });
    builder.addCase(executeApprove.fulfilled, state => {
      state.approveLoading = false;
    });
    builder.addCase(executeApprove.rejected, state => {
      state.approveLoading = false;
    });
  },
});

export const {setStakingLoading, setSelectedVotes, updateApproveFees} =
  stakingSlice.actions;
