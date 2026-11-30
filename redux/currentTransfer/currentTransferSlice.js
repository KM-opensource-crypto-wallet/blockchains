import {createAsyncThunk, createSlice} from '@reduxjs/toolkit';
import {getTransferData} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSelector';
import {
  fetchBatchTransactionBalances,
  getNativeCoin,
} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {
  selectCurrentCoin,
  selectCoinsForCurrentWallet,
  selectCurrentWallet,
  selectUserCoins,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import BigNumber from 'bignumber.js';
import {showToast} from 'utils/toast';
import {
  getAdditionalL1FeePercentage,
  getBitcoinCashFeeMultiplier,
  getBitcoinFeeMultiplier,
  getDogecoinFeeMultiplier,
  getLitecoinFeeMultiplier,
  getZcashFeeMultiplier,
} from 'dok-wallet-blockchain-networks/redux/cryptoProviders/cryptoProvidersSelectors';
import {
  convertToSmallAmount,
  SPONSOR_EMPTY_CODE,
  isSwapBlockingError,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';

const initialUpdateTransactionData = {
  isLoading: false,
  success: false,
  transactionData: null,
  transactionFee: 0,
  fiatEstimateFee: 0,
  error: '',
  isSubmitting: false,
};

const initialState = {
  transferData: {
    isLoading: false,
    success: false,
    isRefreshing: false,
    isSubmitting: false,
    currentCoin: null,
    selectedNFT: null,
    isSendFunds: false,
    initialAmount: 0,
    amount: 0,
    toAddress: '',
    transactionFee: 0,
    // EIP-1559 only: gasLimit * min(baseFee + tip, maxFee) — what the sender
    // will actually pay; `transactionFee` is the reserved maximum.
    estimatedFee: 0,
    baseFeePerGas: null,
    fiatEstimateFee: 0,
    feesOptions: [],
    l1Fees: 0,
    currencyRate: 0,
    estimateGas: null,
    gasFee: null,
    maxPriorityFeePerGas: null,
    isMax: false,
    customError: '',
    customErrorCode: '',
    selectedUTXOsValue: undefined,
    selectedUTXOs: undefined,
    nonce: undefined,
    // Provider-quoted swap calldata. Only DEX aggregators return it; providers
    // that work by deposit address leave it null, and that difference is what
    // distinguishes a swap from a plain transfer throughout the transfer flow.
    swapData: null,
    // Backend ExchangeTransaction _id for this swap; the app reports the
    // broadcast tx hash against it after sendFunds.
    exchangeHistoryId: null,
    // Freshness window of the created exchange, from the provider adapter.
    // null TTL (CEX deposit addresses) means no client-side expiry; when set,
    // the Transfer screen and sendFunds block past quoteCreatedAt + TTL.
    quoteCreatedAt: null,
    quoteTtlSeconds: null,
    payGasWithToken: false,
    gasTokenSymbol: null,
    gasTokenContractAddress: null,
    sponsoredQuote: null,
    // requestId of the latest calculateEstimateFee; older results are dropped.
    estimateRequestId: null,
  },
  pendingTransferData: {
    isLoading: false,
    success: false,
    transactionFee: 0,
    fiatEstimateFee: 0,
    error: '',
    isSubmitting: false,
  },
  updateTransactionData: initialUpdateTransactionData,
};

// A newer estimate or draft replaced this one while it ran.
const isSupersededEstimate = thunkAPI =>
  getTransferData(thunkAPI.getState())?.estimateRequestId !==
  thunkAPI.requestId;

export const calculateEstimateFee = createAsyncThunk(
  'currentTransfer/calculateEstimateFee',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    try {
      dispatch(setCurrentTransferLoading(true));
      const currentState = thunkAPI.getState();
      const transfer = payload?.transferData || getTransferData(currentState);
      const currentCoin =
        payload?.currentCoin || selectCurrentCoin(currentState);
      const chain_name = currentCoin?.chain_name;
      const bitcoinFeeMultiplier = getBitcoinFeeMultiplier(currentState);
      const litecoinFeeMultiplier = getLitecoinFeeMultiplier(currentState);
      const dogecoinFeeMultiplier = getDogecoinFeeMultiplier(currentState);
      const additionalL1FeePercentage =
        getAdditionalL1FeePercentage(currentState);
      const bitcoinCashFeeMultiplier =
        getBitcoinCashFeeMultiplier(currentState);
      const zcashFeeMultiplier = getZcashFeeMultiplier(currentState);
      const selectedWallet = payload?.selectedWallet;
      const selectedCoin = payload?.selectedCoin;

      const isSwap = !!(payload?.isExchange && transfer?.swapData);

      const isSponsoredGas =
        !isSwap &&
        !!(transfer?.payGasWithToken && transfer?.gasTokenContractAddress);
      const multiplier = {
        bitcoin: bitcoinFeeMultiplier,
        bitcoin_legacy: bitcoinFeeMultiplier,
        bitcoin_segwit: bitcoinFeeMultiplier,
        bitcoin_taproot: bitcoinFeeMultiplier,
        litecoin: litecoinFeeMultiplier,
        dogecoin: dogecoinFeeMultiplier,
        bitcoin_cash: bitcoinCashFeeMultiplier,
        zcash: zcashFeeMultiplier,
      };
      if (payload?.isBatchTransaction && transfer?.transactionsData) {
        await fetchBatchTransactionBalances(
          transfer?.transactionsData,
          currentState,
          true,
        );
      }

      const nativeCoin = await getNativeCoin(
        currentState,
        selectedCoin || currentCoin,
        selectedWallet,
      );
      if (!nativeCoin) {
        // setCurrentTransferLoading(true) already ran, so returning
        // without resolving it would pin Transfer on its spinner forever
        // and make the error view unreachable.
        dispatch(setCurrentTransferSuccess(false));
        return null;
      }

      let respData;
      if (payload?.isNFT) {
        respData = await nativeCoin?.getNFTEstimateFee({
          ...payload,
          additionalL1FeePercentage: additionalL1FeePercentage[chain_name],
        });
      } else if (payload?.isCreateStaking) {
        respData = await nativeCoin?.getEstimateFeeForStaking({
          ...payload,
          contractAddress:
            payload.contractAddress ?? currentCoin?.contractAddress,
          decimals: payload.decimals ?? currentCoin?.decimal,
        });
      } else if (payload?.isCreateVote) {
        respData = await nativeCoin?.estimateFeesForStakeValidators(payload);
      } else if (payload?.isDeactivateStaking) {
        respData = await nativeCoin?.getEstimateFeeForDeactivateStaking(
          payload,
        );
      } else if (payload?.isWithdrawStaking) {
        respData = await nativeCoin?.getEstimateFeeForWithdrawStaking(payload);
      } else if (payload?.isStakingRewards) {
        respData = await nativeCoin?.getEstimateFeeForStakingRewards(payload);
      } else if (isSponsoredGas) {
        const sponsoredCalls = payload?.isBatchTransaction
          ? payload?.calls
          : [
              await nativeCoin?.createTokenCall({
                contractAddress: transfer?.currentCoin?.contractAddress,
                toAddress: transfer?.toAddress,
                amount: transfer?.amount,
                decimals: transfer?.currentCoin?.decimal,
              }),
            ];
        // The app's own prices, to check the rate the worker quotes before signing it.
        // Hidden coins keep their prices and the fee picker offers them, so look in the whole wallet.
        const walletCoins = selectCoinsForCurrentWallet(currentState);
        const nativeRate = walletCoins.find(
          item =>
            item?.symbol === transfer?.currentCoin?.chain_symbol &&
            item?.chain_name === chain_name,
        )?.currencyRate;
        const feeTokenCoin = walletCoins.find(
          item =>
            item?.chain_name === chain_name &&
            item?.contractAddress?.toLowerCase() ===
              transfer?.gasTokenContractAddress?.toLowerCase(),
        );
        const feeTokenRate = feeTokenCoin?.currencyRate;
        respData = await nativeCoin?.getSponsoredGasFees({
          calls: sponsoredCalls,
          feeTokenAddress: transfer?.gasTokenContractAddress,
          feeTokenDecimals: feeTokenCoin?.decimal,
          tokenPerNative:
            Number(nativeRate) > 0 && Number(feeTokenRate) > 0
              ? Number(nativeRate) / Number(feeTokenRate)
              : null,
        });
      } else if (payload?.isBatchTransaction) {
        respData = await nativeCoin?.getEstimateFeeForBatchTransaction(payload);
      } else if (isSwap) {
        respData = await nativeCoin?.getEstimateSwapFee({
          ...payload,
          swapData: transfer?.swapData,
          additionalL1FeePercentage: additionalL1FeePercentage[chain_name],
        });
      } else {
        respData = await nativeCoin?.getEstimateFee({
          selectedUTXOs: transfer?.selectedUTXOs,
          ...payload,
          feeMultiplier: multiplier[chain_name],
          additionalL1FeePercentage: additionalL1FeePercentage[chain_name],
        });
      }
      if (isSupersededEstimate(thunkAPI)) {
        return null;
      }
      // A chain that resolves without a fee has failed even though it did not
      // throw. Without this the thunk prices the transaction off
      // `new BigNumber(undefined)` -- NaN, silently -- and reports success, so
      // Transfer renders the form instead of its error view. `== null` is
      // deliberate: a real fee of 0 / '0' must still go through.
      if (!respData || respData.fee == null) {
        console.error('Estimate returned no fee', {chain_name, respData});
        dispatch(setCurrentTransferSuccess(false));
        return null;
      }
      const estimateGas = respData?.estimateGas;
      const gasFee = respData?.gasFee;
      const maxPriorityFeePerGas = respData?.maxPriorityFeePerGas;
      const fee = respData?.fee;
      const estimatedFee = respData?.estimatedFee ?? fee;
      const baseFeePerGas = respData?.baseFeePerGas ?? null;
      const nonce = respData?.nonce;
      const feesOptions = respData?.feesOptions;
      const l1Fees = respData?.l1Fees || 0;
      const allUserCoins = selectUserCoins(currentState);
      const foundCoin = isSponsoredGas
        ? selectCoinsForCurrentWallet(currentState).find(
            item =>
              item?.chain_name === transfer?.currentCoin?.chain_name &&
              item?.contractAddress?.toLowerCase() ===
                transfer?.gasTokenContractAddress?.toLowerCase(),
          )
        : allUserCoins.find(
            item =>
              item?.symbol === transfer?.currentCoin?.chain_symbol &&
              item?.chain_name === transfer?.currentCoin?.chain_name,
          );
      const currencyRate = foundCoin?.currencyRate || '0';
      const currencyRateBN = new BigNumber(currencyRate);
      const feeAmountBN = new BigNumber(fee);
      const finalFeesOptions = Array.isArray(feesOptions)
        ? feesOptions?.map(item => {
            const etherAmount = new BigNumber(item.gasPrice).dividedBy(
              new BigNumber(1000000000),
            );
            return {
              ...item,
              fiatGasPrice: etherAmount.multipliedBy(currencyRateBN).toFixed(2),
            };
          })
        : [];
      dispatch(
        setEstimateFees({
          transactionFee: fee,
          estimatedFee,
          baseFeePerGas,
          fiatEstimateFee: feeAmountBN.multipliedBy(currencyRateBN).toString(),
          gasFee,
          estimateGas,
          maxPriorityFeePerGas,
          feesOptions: finalFeesOptions,
          l1Fees,
          currencyRate,
          nonce,
          sponsoredQuote: respData?.sponsoredQuote || null,
        }),
      );
      if (isSponsoredGas) {
        // The user pays no native gas here, so the max-amount clamp must not rewrite the amount.
        const isFeeTokenBeingSent =
          transfer?.currentCoin?.contractAddress?.toLowerCase() ===
          transfer?.gasTokenContractAddress?.toLowerCase();
        const transferAmountBN = new BigNumber(transfer?.amount);
        const balanceBN = new BigNumber(
          transfer?.currentCoin?.totalAmount || 0,
        );
        const exceedsBalance =
          isFeeTokenBeingSent &&
          transferAmountBN.plus(feeAmountBN).gt(balanceBN);
        if (
          (isFeeTokenBeingSent && feeAmountBN.gte(balanceBN)) ||
          (exceedsBalance && payload?.isClampRequote)
        ) {
          dispatch(
            setCurrentTransferCustomError(
              `Not enough ${transfer?.currentCoin?.symbol} to cover the network fee`,
            ),
          );
          dispatch(setCurrentTransferSuccess(false));
          return null;
        }
        if (exceedsBalance) {
          dispatch(
            setCurrentTransferData({
              amount: balanceBN.minus(feeAmountBN).toString(),
              isMax: true,
            }),
          );
          return dispatch(
            calculateEstimateFee({...payload, isClampRequote: true}),
          ).unwrap();
        }
        dispatch(setCurrentTransferData({isMax: !!payload?.isClampRequote}));
      } else if (isSwap) {
        // A swap spends exactly what the provider encoded in swapData, so the
        // max-amount clamp must not rewrite it — that would desync the amount we
        // display from what the router actually pulls. isMax is still cleared
        // explicitly, because leaving a stale true behind would push
        // maxPriorityFeePerGas up to maxFeePerGas when the swap is signed.
        dispatch(setCurrentTransferData({isMax: false}));
      } else if (
        !payload?.isNFT &&
        !payload.isWithdrawStaking &&
        !payload.isDeactivateStaking &&
        !payload.isCreateVote
      ) {
        const transferAmountBN = new BigNumber(transfer?.amount);
        const totalAmountBN = transferAmountBN.plus(feeAmountBN);
        const selectedUTXOsValue = transfer?.selectedUTXOsValue;
        // A chain that reads the sender's balance while estimating (Tron)
        // returns it: the cached coin balance can predate a fee the previous
        // transaction burned, and Max would then overshoot
        // (DOKWALLET-WALLET-WEB-1J).
        const balanceBN = new BigNumber(
          selectedUTXOsValue ||
            respData?.spendableBalance ||
            transfer?.currentCoin?.totalAmount,
        );
        const initialAmountBN = new BigNumber(transfer?.initialAmount);
        if (
          transfer?.currentCoin?.type !== 'token' &&
          (totalAmountBN.gt(balanceBN) ||
            (transfer?.isSendFunds && !initialAmountBN.eq(transferAmountBN)))
        ) {
          const maxAmountBN = balanceBN.minus(feeAmountBN);
          if (maxAmountBN.lte(0)) {
            // The balance does not cover the fee, so there is nothing to
            // send: report it (the catch below shows "Low Balance") rather
            // than store a Max of zero or less.
            throw new Error('Insufficient balance to pay the network fee');
          }
          dispatch(
            setCurrentTransferData({
              amount: maxAmountBN.toString(),
              isMax: true,
            }),
          );
        } else {
          dispatch(
            setCurrentTransferData({
              isMax: false,
            }),
          );
        }
      }
      dispatch(setCurrentTransferSuccess(true));
      return true;
    } catch (e) {
      if (isSupersededEstimate(thunkAPI)) {
        return null;
      }
      dispatch(setCurrentTransferSuccess(false));
      console.error('Error in calculateEstimateFee', e);
      if (isSwapBlockingError(e?.message)) {
        // Expired quote caught by the fee simulation (e.g. the Transfer
        // screen's 10s poll while the user idles). Surface it on-screen and
        // rethrow — unlike other estimate errors — so awaiting flows
        // (estimateExchangeFee, the approval thunks) stop before Transfer.
        dispatch(setCurrentTransferCustomError(e?.message));
        throw e;
      }
      if (e?.code === SPONSOR_EMPTY_CODE) {
        dispatch(setCurrentTransferCustomError(e?.message));
        dispatch(setCurrentTransferCustomErrorCode(e.code));
      }
      if (e?.message?.startsWith('The')) {
        dispatch(setCurrentTransferCustomError(e?.message));
      }
      if (e?.message === 'polkadot_receiver_should_1_dot') {
        showToast({
          type: 'errorToast',
          title: 'Polkadot warning',
          message: 'Receiver address should have minimum 1 DOT',
        });
      }
      if (e?.message?.startsWith('Insufficient balance')) {
        showToast({
          type: 'errorToast',
          title: 'Low Balance',
          message: e?.message,
        });
      }
    }
  },
);

export const calculateEstimateFeeForPendingTransaction = createAsyncThunk(
  'currentTransfer/calculateEstimateFeeForPendingTransaction',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    try {
      dispatch(setPendingTransferLoading(true));
      const currentState = thunkAPI.getState();
      const selectedWallet = selectCurrentWallet(currentState);
      const selectedCoin = selectCurrentCoin(currentState);
      const nativeCoin = await getNativeCoin(
        currentState,
        selectedCoin,
        selectedWallet,
      );
      if (!nativeCoin) {
        return null;
      }

      const respData = await nativeCoin?.getEstimateFeeForPendingTransaction(
        payload,
      );
      const fee = respData?.fee;
      const allUserCoins = selectUserCoins(currentState);
      const foundCoin = allUserCoins.find(
        item =>
          item?.symbol === selectedCoin?.chain_symbol &&
          item?.chain_name === selectedCoin?.chain_name,
      );
      const currencyRate = foundCoin?.currencyRate || '0';
      const currencyRateBN = new BigNumber(currencyRate);
      const feeAmountBN = new BigNumber(fee);

      dispatch(
        setPendingTransferData({
          transactionFee: fee,
          fiatEstimateFee: feeAmountBN.multipliedBy(currencyRateBN).toFixed(2),
          isLoading: false,
          error: null,
          success: true,
        }),
      );
    } catch (e) {
      dispatch(
        setPendingTransferData({
          success: false,
          isLoading: false,
          error: e?.message,
          transactionFee: 0,
          fiatEstimateFee: 0,
        }),
      );
      console.error('Error in calculateEstimateFeeForPendingTransaction', e);
    }
  },
);

export const fetchTransactionData = createAsyncThunk(
  'currentTransfer/fetchTransactionData',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    try {
      dispatch(setUpdateTransactionLoading(true));
      const currentState = thunkAPI.getState();
      const selectedWallet = selectCurrentWallet(currentState);
      const selectedCoin = selectCurrentCoin(currentState);
      const nativeCoin = await getNativeCoin(
        currentState,
        selectedCoin,
        selectedWallet,
      );
      if (!nativeCoin) {
        return null;
      }
      const tx = await nativeCoin?.getTransactionForUpdate(payload);
      const txPayload = {
        fromAddress: tx?.extraPendingTransactionData?.from,
        toAddress: tx?.extraPendingTransactionData?.from,
        value: tx?.extraPendingTransactionData?.value,
        data: tx?.extraPendingTransactionData?.data,
        nonce: tx?.extraPendingTransactionData?.nonce,
      };
      const respData = await nativeCoin?.getEstimateFeeForPendingTransaction(
        txPayload,
      );
      const fee = respData?.fee;
      const allUserCoins = selectUserCoins(currentState);
      const foundCoin = allUserCoins.find(
        item =>
          item?.symbol === selectedCoin?.chain_symbol &&
          item?.chain_name === selectedCoin?.chain_name,
      );
      const currencyRate = foundCoin?.currencyRate || '0';
      const currencyRateBN = new BigNumber(currencyRate);
      const feeAmountBN = new BigNumber(fee);

      dispatch(
        setUpdateTransactionData({
          transactionData: tx,
          transactionFee: fee,
          fiatEstimateFee: feeAmountBN.multipliedBy(currencyRateBN).toFixed(2),
          isLoading: false,
          error: null,
          success: true,
        }),
      );
    } catch (e) {
      dispatch(
        setUpdateTransactionData({
          transactionData: null,
          success: false,
          isLoading: false,
          error: e?.message,
          transactionFee: 0,
          fiatEstimateFee: 0,
        }),
      );
      console.error('Error in fetchTransactionData', e);
      showToast({
        type: 'errorToast',
        title: 'Error',
        message: e?.message,
      });
    }
  },
);

export const currentTransferSlice = createSlice({
  name: 'currentTransfer',
  initialState,
  reducers: {
    setCurrentTransferData(state, {payload}) {
      state.transferData = {...state.transferData, ...payload};
    },
    updateCurrentTransferData(state, {payload}) {
      state.transferData = {...initialState.transferData, ...payload};
    },
    clearSelectedUTXOs(state) {
      state.transferData.selectedUTXOsValue = undefined;
      state.transferData.selectedUTXOs = undefined;
    },
    resetCurrentTransferData() {
      return initialState;
    },
    setCurrentTransferLoading(state, {payload}) {
      state.transferData.isLoading = payload;
      state.transferData.success = false;
    },
    setCurrentTransferSuccess(state, {payload}) {
      state.transferData.isLoading = false;
      state.transferData.success = payload;
      if (payload) {
        state.transferData.customError = '';
        state.transferData.customErrorCode = '';
      }
    },
    setCurrentTransferRefreshing(state, {payload}) {
      state.transferData.isRefreshing = payload;
    },
    setCurrentTransferSubmitting(state, {payload}) {
      state.transferData.isSubmitting = payload;
    },
    setEstimateFees(state, {payload}) {
      state.transferData.transactionFee = payload?.transactionFee;
      state.transferData.estimatedFee =
        payload?.estimatedFee ?? payload?.transactionFee;
      state.transferData.baseFeePerGas = payload?.baseFeePerGas ?? null;
      state.transferData.isLoading = false;
      state.transferData.fiatEstimateFee = payload?.fiatEstimateFee;
      state.transferData.estimateGas = payload?.estimateGas;
      state.transferData.gasFee = payload?.gasFee;
      state.transferData.feesOptions = payload?.feesOptions;
      state.transferData.currencyRate = payload?.currencyRate;
      state.transferData.maxPriorityFeePerGas = payload?.maxPriorityFeePerGas;
      state.transferData.l1Fees = payload?.l1Fees;
      state.transferData.sponsoredQuote = payload?.sponsoredQuote || null;
      if (payload?.nonce != null) {
        state.transferData.nonce = payload?.nonce;
      }
    },
    setCurrentTransferAmount(state, {payload}) {
      state.transferData.amount = payload;
    },
    setCurrentTransferCustomError(state, {payload}) {
      state.transferData.customError = payload;
    },
    setCurrentTransferCustomErrorCode(state, {payload}) {
      state.transferData.customErrorCode = payload;
    },
    updateFees(state, {payload}) {
      const gasPrice = payload?.gasPrice;
      const l1Fees = state.transferData?.l1Fees;
      if (!gasPrice) {
        console.error('Gas price not provided');
        return;
      }
      const isEVM = payload?.convertedChainName === 'ethereum';
      const gasPriceBN = new BigNumber(
        isEVM
          ? convertToSmallAmount(gasPrice?.toString(), 9)?.toString()
          : gasPrice?.toString(),
      );
      const estimateGasBN = new BigNumber(state.transferData.estimateGas);
      const l1FeesBn = new BigNumber(l1Fees || 0);
      const transactionFeeBN = gasPriceBN
        .multipliedBy(estimateGasBN)
        .plus(l1FeesBn);
      const transactionFee = parseBalance(
        transactionFeeBN?.toString(),
        isEVM ? 18 : 8,
      );

      const transactionFeeEtherBN = new BigNumber(transactionFee);
      const currencyBN = new BigNumber(state?.transferData?.currencyRate);
      // Rounded to an integer before BigInt(): a non-EVM gasPrice is a
      // whole-unit rate (sat/vByte, zat/action), but BigInt() throws on any
      // decimal string, and nothing upstream guarantees an integer input.
      state.transferData.gasFee = BigInt(gasPriceBN.integerValue().toString());
      state.transferData.transactionFee = transactionFee;
      // Optional custom tip (gwei, EVM only). A tip above the cap is
      // meaningless under EIP-1559 (the node would reject it), so clamp to the
      // cap the same way EVMChain.validatePriorityFee does at signing time.
      const customPriorityFee = payload?.maxPriorityFeePerGas;
      if (isEVM && customPriorityFee != null && customPriorityFee !== '') {
        const tipBN = new BigNumber(
          convertToSmallAmount(customPriorityFee.toString(), 9)?.toString(),
        );
        if (tipBN.isFinite() && !tipBN.isNegative()) {
          const clampedTipBN = tipBN.gt(gasPriceBN) ? gasPriceBN : tipBN;
          state.transferData.maxPriorityFeePerGas = BigInt(
            clampedTipBN.toFixed(0),
          );
        }
      }
      // Custom cap changes what is reserved; what is paid stays
      // min(baseFee + tip, cap) on EIP-1559 chains.
      let estimatedFee = transactionFee;
      const baseFeePerGas = state.transferData?.baseFeePerGas;
      const maxPriorityFeePerGas = state.transferData?.maxPriorityFeePerGas;
      if (isEVM && baseFeePerGas != null && maxPriorityFeePerGas != null) {
        const marketPriceBN = new BigNumber(baseFeePerGas.toString()).plus(
          new BigNumber(maxPriorityFeePerGas.toString()),
        );
        const effectiveBN = marketPriceBN.lt(gasPriceBN)
          ? marketPriceBN
          : gasPriceBN;
        estimatedFee = parseBalance(
          effectiveBN.multipliedBy(estimateGasBN).plus(l1FeesBn).toString(),
          18,
        );
      }
      state.transferData.estimatedFee = estimatedFee;
      state.transferData.fiatEstimateFee = currencyBN
        .multipliedBy(transactionFeeEtherBN)
        .toFixed(2);
      // Same reasoning as the clamp in calculateEstimateFee: a swap's spend is
      // fixed inside swapData, so the amount must not be rewritten here.
      if (state.transferData?.swapData) {
        state.transferData.isMax = false;
        return;
      }
      const currentCoin = state.transferData.currentCoin;
      const selectedUTXOsValue = state.transferData?.selectedUTXOsValue;
      const balanceBN = new BigNumber(
        selectedUTXOsValue || currentCoin.totalAmount || 0,
      );
      const initialAmount = new BigNumber(
        state.transferData?.initialAmount || 0,
      );
      const amountBN = new BigNumber(state.transferData?.amount || 0);
      const isSendFunds = state.transferData?.isSendFunds;
      const totalAmount = amountBN.plus(transactionFeeEtherBN);
      if (
        (totalAmount.gt(balanceBN) ||
          (!initialAmount.eq(amountBN) && isSendFunds)) &&
        currentCoin?.type !== 'token'
      ) {
        state.transferData.amount = balanceBN
          .minus(transactionFeeEtherBN)
          .toString();
        state.transferData.isMax = true;
      } else {
        state.transferData.isMax = false;
      }
    },
    setPendingTransferLoading(state, {payload}) {
      state.pendingTransferData.isLoading = payload;
    },
    setPendingTransferSubmitting(state, {payload}) {
      state.pendingTransferData.isSubmitting = payload;
    },
    setPendingTransferData(state, {payload}) {
      state.pendingTransferData = {...state.pendingTransferData, ...payload};
    },
    setUpdateTransactionLoading(state, {payload}) {
      state.updateTransactionData.isLoading = payload;
    },
    setUpdateTransactionSubmitting(state, {payload}) {
      state.updateTransactionData.isSubmitting = payload;
    },
    setUpdateTransactionData(state, {payload}) {
      state.updateTransactionData = {...state.pendingTransferData, ...payload};
    },
    resetUpdateTransactionData(state) {
      state.updateTransactionData = initialUpdateTransactionData;
    },
  },
  extraReducers: builder => {
    builder.addCase(calculateEstimateFee.pending, (state, action) => {
      state.transferData.estimateRequestId = action.meta.requestId;
    });
  },
});

export const {
  setCurrentTransferData,
  clearSelectedUTXOs,
  resetCurrentTransferData,
  setCurrentTransferLoading,
  setCurrentTransferRefreshing,
  setCurrentTransferSubmitting,
  setEstimateFees,
  setCurrentTransferAmount,
  setCurrentTransferSuccess,
  setCurrentTransferCustomError,
  setCurrentTransferCustomErrorCode,
  updateFees,
  setPendingTransferData,
  setPendingTransferLoading,
  setPendingTransferSubmitting,
  setUpdateTransactionData,
  setUpdateTransactionLoading,
  setUpdateTransactionSubmitting,
  resetUpdateTransactionData,
  updateCurrentTransferData,
} = currentTransferSlice.actions;
