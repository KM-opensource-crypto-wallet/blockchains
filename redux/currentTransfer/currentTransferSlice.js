import {createAsyncThunk, createSlice, current} from '@reduxjs/toolkit';
import {getTransferData} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSelector';
import {
  fetchBatchTransactionBalances,
  getNativeCoin,
} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {
  findBatchPayer,
  findPayingWallet,
  selectCurrentCoin,
  selectCurrentWallet,
  selectUserCoins,
  getPendingTransactions,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {
  clearsKeysOfAllWallets,
  clearsKeysOfSomeWallets,
} from 'dok-wallet-blockchain-networks/redux/wallets/keyCopies';
import {stripCoinSecrets} from 'dok-wallet-blockchain-networks/redux/wallets/walletSecrets';
import {findSavedPendingPayment} from 'dok-wallet-blockchain-networks/helper/pendingPayment';
import {MIN_FEE_RATES} from 'dok-wallet-blockchain-networks/helper/feesOptions';
import {getAvailableAmount} from 'dok-wallet-blockchain-networks/helper/availableAmount';
import {getDustLimit} from 'dok-wallet-blockchain-networks/helper/bitcoinCoins';
import {getPickedUtxos} from 'dok-wallet-blockchain-networks/helper/pickedUtxos';
import {POLKADOT_RECEIVER_MESSAGE} from 'dok-wallet-blockchain-networks/helper/polkadotMinimum';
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
  isBitcoinTypeChain,
  isEVMChain,
  isSwapBlockingError,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';

const initialUpdateTransactionData = {
  isLoading: false,
  success: false,
  transactionData: null,
  // The most a Cancel / a Speed up of transactionData can cost (null: not
  // available), and the gas limit and fee caps signed for it.
  cancelFee: null,
  speedUpFee: null,
  cancelQuoted: null,
  speedUpQuoted: null,
  error: '',
  isSubmitting: false,
  // The fetch whose answer is shown; an answer to an older one is dropped.
  requestId: null,
};

const initialState = {
  transferData: {
    isLoading: false,
    success: false,
    isRefreshing: false,
    isSubmitting: false,
    currentCoin: null,
    isSendFunds: false,
    initialAmount: 0,
    // The send form's Max: the whole available amount.
    sendsAll: false,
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
    // Batches only: what the account that pays has for the fee.
    feeBalance: null,
    isMax: false,
    customError: '',
    selectedUTXOsValue: undefined,
    selectedUTXOs: undefined,
    nonce: undefined,
    // The payment of an order (a swap by deposit address, a sale): it is sent
    // with exactly this amount or not at all.
    isOrder: false,
    // A press on this confirm page ended without an answer of the network.
    isAnswerLost: false,
    // {balance, kept, symbol} an order of a coin is paid from (helper/orderFunds)
    orderFunds: null,
    // Provider-quoted swap calldata. Only DEX aggregators return it; providers
    // that work by deposit address leave it null, and that difference is what
    // distinguishes a swap from a plain transfer throughout the transfer flow.
    swapData: null,
    // What the swap must pay out, and where, when it does so in its own
    // transaction (exchangeSlice getSwapPayout).
    swapPayout: null,
    payoutReceiver: null,
    // The memo of the swap sets no minimum: the confirm screen says so.
    hasNoSwapMinimum: false,
    // Backend ExchangeTransaction _id for this swap; the app reports the
    // broadcast tx hash against it after sendFunds.
    exchangeHistoryId: null,
    // Freshness window of the created exchange, from the provider adapter.
    // null TTL (CEX deposit addresses) means no client-side expiry; when set,
    // the Transfer screen and sendFunds block past quoteCreatedAt + TTL.
    quoteCreatedAt: null,
    quoteTtlSeconds: null,
    // The newest calculateEstimateFee for this transfer; older answers are
    // dropped.
    estimateRequestId: null,
    // {tokenFee, receiverGets} when the token itself takes a fee on a
    // transfer, else null, and the request that asked for it.
    tokenTransferFee: null,
    tokenFeeRequestId: null,
  },
  pendingTransferData: {
    isLoading: false,
    success: false,
    transactionFee: 0,
    // The gas limit and fee caps signed for transactionFee, the payment and
    // action they are for, and the request that asked for them: an answer
    // to an older request is dropped.
    quoted: null,
    quoteFor: null,
    requestId: null,
    fiatEstimateFee: 0,
    error: '',
    isSubmitting: false,
  },
  updateTransactionData: initialUpdateTransactionData,
};

// The amount a coin send signs once the fee is known. A send typed on the
// send form (`isSendFunds`) never signs more than was typed
// (`initialAmount`): it is lowered to what the balance leaves after the fee,
// and goes back up to the typed amount when the fee falls, never above it.
// Max (`sendsAll`, the form's whole available amount) is the balance as it
// is now, less the coin's reserve, so it follows the fee and the balance both
// ways. Staking keeps its amount unless it no longer fits; an order is never
// lowered (helper/orderFunds).
// `reserve` is what the balance still holds of that reserve.
// Returns {amount, isMax}; `amount` is null when it stays as it is.
const fitCoinAmount = ({transfer, balanceBN, feeBN, reserve}) => {
  const amountBN = new BigNumber(transfer?.amount);
  const maxAmountBN = balanceBN.minus(feeBN);
  if (transfer?.isSendFunds) {
    const typedBN = new BigNumber(transfer?.initialAmount);
    const hasTyped = typedBN.isFinite() && typedBN.gt(0);
    let capBN = hasTyped ? typedBN : amountBN;
    const availableBN = balanceBN.minus(new BigNumber(reserve || 0));
    if (transfer?.sendsAll && availableBN.gt(capBN)) {
      capBN = availableBN;
    }
    if (maxAmountBN.lt(capBN)) {
      return {amount: maxAmountBN, isMax: true};
    }
    return {
      amount: capBN.isFinite() && !capBN.eq(amountBN) ? capBN : null,
      isMax: false,
    };
  }
  if (amountBN.plus(feeBN).gt(balanceBN)) {
    return {amount: maxAmountBN, isMax: true};
  }
  return {amount: null, isMax: false};
};

// Whether this estimate is still the newest one for the transfer on screen.
// A newer estimate, or a new transfer (updateCurrentTransferData resets the
// id), makes an older answer out of date: writing it would put the fee and
// the amount of an earlier form under the screen the user confirms.
const isCurrentEstimate = thunkAPI =>
  getTransferData(thunkAPI.getState())?.estimateRequestId ===
  thunkAPI.requestId;

// What the confirm screen shows when the fee could not be worked out; ''
// for a reason that is not written for the user.
const getEstimateFailureReason = e => {
  const message = e?.message;
  if (message === 'polkadot_receiver_should_1_dot') {
    return POLKADOT_RECEIVER_MESSAGE;
  }
  return isSwapBlockingError(message) ||
    e?.userTitle ||
    message?.startsWith('The') ||
    message?.startsWith('Insufficient balance')
    ? message
    : '';
};

const isSameAccountCoin = (a, b) =>
  !!a && a._id === b?._id && a.address === b?.address;

const SWAP_COIN_CHANGED_MESSAGE =
  'The coin of this swap was changed after the order was made. Nothing was sent. Go back and start the swap again.';

// The wallet and the coin that pay this transfer: a fee worked out for the
// coin that is open at the moment would be signed into the payment.
const findPayer = (state, payload, transfer) => {
  if (payload?.isBatchTransaction && transfer?.transactionsData?.length) {
    return findBatchPayer(state, transfer.transactionsData[0]);
  }
  const {selectedCoin, selectedWallet} = payload || {};
  if (
    payload?.isExchange &&
    selectedCoin &&
    transfer?.currentCoin &&
    !isSameAccountCoin(selectedCoin, transfer.currentCoin)
  ) {
    throw new Error(SWAP_COIN_CHANGED_MESSAGE);
  }
  const named =
    selectedCoin ||
    payload?.currentCoin ||
    transfer?.currentCoin ||
    selectCurrentCoin(state);
  const wallet = findPayingWallet(state, named, selectedWallet);
  return {
    wallet,
    // The wallet's own copy knows the addresses and balances found since.
    coin:
      selectedCoin ||
      wallet?.coins?.find(item => isSameAccountCoin(item, named)) ||
      named,
  };
};

// What the account of a batch has for the fee. The wallet may show another of
// its accounts. null: no answer, then the screen goes by the shown one.
const readBatchFeeBalance = async (nativeCoin, {address, chain_name}) => {
  try {
    return parseBalance(
      await nativeCoin.chain.getBalance({address, chain_name}),
      18,
    );
  } catch (e) {
    console.error('Error in the balance of the batch account', e);
    return null;
  }
};

// What the server sets for the fees of a network.
export const getFeeSettings = (state, chain_name) => {
  const bitcoin = getBitcoinFeeMultiplier(state);
  const multipliers = {
    bitcoin,
    bitcoin_legacy: bitcoin,
    bitcoin_segwit: bitcoin,
    bitcoin_taproot: bitcoin,
    litecoin: getLitecoinFeeMultiplier(state),
    dogecoin: getDogecoinFeeMultiplier(state),
    bitcoin_cash: getBitcoinCashFeeMultiplier(state),
    zcash: getZcashFeeMultiplier(state),
  };
  return {
    feeMultiplier: multipliers[chain_name],
    additionalL1FeePercentage: getAdditionalL1FeePercentage(state)[chain_name],
  };
};

export const calculateEstimateFee = createAsyncThunk(
  'currentTransfer/calculateEstimateFee',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    try {
      dispatch(setCurrentTransferLoading(true));
      dispatch(setEstimateRequestId(thunkAPI.requestId));
      const currentState = thunkAPI.getState();
      const transfer = payload?.transferData || getTransferData(currentState);
      const {wallet: payingWallet, coin: currentCoin} = findPayer(
        currentState,
        payload,
        transfer,
      );
      const chain_name = currentCoin?.chain_name;
      const {feeMultiplier, additionalL1FeePercentage} = getFeeSettings(
        currentState,
        chain_name,
      );

      const isSwap = !!(payload?.isExchange && transfer?.swapData);

      if (payload?.isBatchTransaction && transfer?.transactionsData) {
        await fetchBatchTransactionBalances(
          transfer?.transactionsData,
          currentState,
          true,
        );
      }

      const nativeCoin = await getNativeCoin(
        currentState,
        currentCoin,
        payingWallet,
      );
      if (!nativeCoin) {
        // setCurrentTransferLoading(true) already ran, so returning
        // without resolving it would pin Transfer on its spinner forever
        // and make the error view unreachable.
        if (isCurrentEstimate(thunkAPI)) {
          dispatch(setCurrentTransferSuccess(false));
          dispatch(setCurrentTransferCustomError(''));
        }
        return null;
      }

      let respData;
      let feeBalance = null;
      if (payload?.isCreateStaking) {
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
      } else if (payload?.isBatchTransaction) {
        [respData, feeBalance] = await Promise.all([
          nativeCoin.getEstimateFeeForBatchTransaction({
            ...payload,
            additionalL1FeePercentage,
          }),
          readBatchFeeBalance(nativeCoin, currentCoin),
        ]);
      } else if (isSwap) {
        respData = await nativeCoin?.getEstimateSwapFee({
          ...payload,
          swapData: transfer?.swapData,
          additionalL1FeePercentage,
        });
      } else {
        respData = await nativeCoin?.getEstimateFee({
          selectedUTXOs: transfer?.selectedUTXOs,
          // Max: everything goes, so nothing is left behind (Polkadot).
          sendsAll: !!transfer?.sendsAll,
          typedAmount: transfer?.isSendFunds
            ? transfer.initialAmount
            : undefined,
          ...payload,
          // The size of the last try holds all that was left when that was too
          // little to come back; at a higher rate an order would not fit then.
          ...(transfer?.isOrder &&
            isBitcoinTypeChain(chain_name) && {estimateGas: null}),
          feeMultiplier,
          additionalL1FeePercentage,
        });
      }
      if (!isCurrentEstimate(thunkAPI)) {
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
        dispatch(setCurrentTransferCustomError(''));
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
      // What the payment can spend. A refresh that reuses the size of the
      // payment (Bitcoin) does not read the coins again. For an order it does.
      const spendableBalance =
        respData?.spendableBalance ??
        (payload?.estimateGas && !transfer?.isOrder
          ? transfer?.spendableBalance
          : null);
      const foundCoin = payingWallet?.coins?.find(
        item =>
          item?.isInWallet &&
          item?.symbol === currentCoin?.chain_symbol &&
          item?.chain_name === chain_name,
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
          // The most the network may charge, when the chain reports a cap
          // above the estimate (Tron token sends: the fee limit).
          maxNetworkFee: respData?.maxFee ?? null,
          baseFeePerGas,
          fiatEstimateFee: feeAmountBN.multipliedBy(currencyRateBN).toString(),
          gasFee,
          estimateGas,
          maxPriorityFeePerGas,
          feesOptions: finalFeesOptions,
          l1Fees,
          currencyRate,
          nonce,
          feeBalance,
          spendableBalance,
        }),
      );
      const isCoin = currentCoin?.type !== 'token';
      if (isSwap) {
        // A swap spends exactly what the provider encoded in swapData, so the
        // max-amount clamp must not rewrite it — that would desync the amount we
        // display from what the router actually pulls. isMax is still cleared
        // explicitly, because leaving a stale true behind would push
        // maxPriorityFeePerGas up to maxFeePerGas when the swap is signed.
        dispatch(
          setCurrentTransferData({
            isMax: false,
            orderFunds: isCoin
              ? {
                  balance: spendableBalance ?? getAvailableAmount(currentCoin),
                  kept: currentCoin?.minimumBalance,
                  symbol: currentCoin?.symbol,
                }
              : null,
          }),
        );
      } else if (
        !payload.isWithdrawStaking &&
        !payload.isDeactivateStaking &&
        // Rewards come in: the free balance is no limit for them.
        !payload.isStakingRewards &&
        !payload.isCreateVote
      ) {
        // The transfer as it is now, not as it was when this estimate
        // started: a fee edit may have changed the amount meanwhile.
        const latest = payload?.transferData
          ? transfer
          : getTransferData(thunkAPI.getState()) ?? transfer;
        const selectedUTXOsValue = latest?.selectedUTXOsValue;
        // A chain that reads the sender's balance while estimating (Tron)
        // returns it: the cached coin balance can predate a fee the previous
        // transaction burned, and Max would then overshoot
        // (DOKWALLET-WALLET-WEB-1J).
        const balanceBN = new BigNumber(
          selectedUTXOsValue ||
            spendableBalance ||
            latest?.currentCoin?.totalAmount,
        );
        const minimumBalance = respData?.minimumBalance;
        // A chain that reads the reserve (XRP, Stellar) has taken it off its
        // `spendableBalance`.
        const reserve = minimumBalance
          ? 0
          : latest?.currentCoin?.minimumBalance;
        const isOrder = !!latest?.isOrder;
        const fitted =
          latest?.currentCoin?.type !== 'token' && !isOrder
            ? fitCoinAmount({
                transfer: latest,
                balanceBN,
                feeBN: feeAmountBN,
                reserve,
              })
            : {amount: null, isMax: false};
        if (
          fitted.isMax &&
          Number(minimumBalance) > 0 &&
          fitted.amount.lte(0)
        ) {
          const symbol = latest?.currentCoin?.symbol;
          throw new Error(
            `The network keeps ${minimumBalance} ${symbol} in this account. You can send up to 0 ${symbol}.`,
          );
        }
        if (fitted.isMax && fitted.amount.lte(0)) {
          // The balance does not cover the fee, so there is nothing to
          // send: report it (the catch below shows "Low Balance") rather
          // than store a Max of zero or less.
          throw new Error('Insufficient balance to pay the network fee');
        }
        // The amount the fee leaves can be too small as well.
        const paidCoin = latest?.currentCoin;
        if (isBitcoinTypeChain(paidCoin?.chain_name)) {
          const smallest = parseBalance(
            getDustLimit(paidCoin.chain_name).toString(),
            paidCoin.decimal,
          );
          if (new BigNumber(fitted.amount ?? latest.amount).lt(smallest)) {
            throw new Error(
              `The smallest payment this wallet sends is ${smallest} ${paidCoin.symbol}.`,
            );
          }
        }
        dispatch(
          setCurrentTransferData({
            isMax: fitted.isMax,
            ...(fitted.amount && {amount: fitted.amount.toString()}),
            ...(isOrder && {
              orderFunds: isCoin
                ? {
                    balance: balanceBN.minus(reserve || 0).toFixed(),
                    kept: minimumBalance ?? reserve,
                    symbol: latest.currentCoin?.symbol,
                  }
                : null,
            }),
          }),
        );
      }
      dispatch(setCurrentTransferSuccess(true));
      return true;
    } catch (e) {
      console.error('Error in calculateEstimateFee', e);
      // A newer estimate owns the screen; its own answer reports.
      if (!isCurrentEstimate(thunkAPI)) {
        return null;
      }
      dispatch(setCurrentTransferSuccess(false));
      // Always the reason of this try, never the one of an earlier try.
      const reason = getEstimateFailureReason(e);
      dispatch(setCurrentTransferCustomError(reason));
      if (isSwapBlockingError(e?.message)) {
        // Expired quote caught by the fee simulation (e.g. the Transfer
        // screen's 10s poll while the user idles). Surface it on-screen and
        // rethrow — unlike other estimate errors — so awaiting flows
        // (estimateExchangeFee, the approval thunks) stop before Transfer.
        throw e;
      }
      const toastTitle =
        e?.message === 'polkadot_receiver_should_1_dot'
          ? 'Polkadot warning'
          : e?.message?.startsWith('Insufficient balance')
          ? 'Low Balance'
          : null;
      // `isRefresh`: the confirm screen asks again every 10 seconds and shows
      // the reason itself.
      if (toastTitle && !payload?.isRefresh) {
        showToast({type: 'errorToast', title: toastTitle, message: reason});
      }
    }
  },
);

// What the token itself takes on this payment, for the Transfer screen's
// "Token fee" and "Receiver gets" rows. A step of its own, once per payment:
// it never delays or fails the network fee. No clear answer, no rows.
export const fetchTokenTransferFee = createAsyncThunk(
  'currentTransfer/fetchTokenTransferFee',
  async (_, thunkAPI) => {
    const {dispatch, getState, requestId} = thunkAPI;
    dispatch(
      setCurrentTransferData({
        tokenTransferFee: null,
        tokenFeeRequestId: requestId,
      }),
    );
    const transfer = getTransferData(getState());
    const coin = transfer?.currentCoin;
    if (
      coin?.type !== 'token' ||
      !(isEVMChain(coin?.chain_name) || coin?.chain_name === 'tron') ||
      transfer?.swapData ||
      transfer?.calls
    ) {
      return null;
    }
    try {
      const nativeCoin = await getNativeCoin(
        getState(),
        coin,
        findPayingWallet(getState(), coin),
      );
      const tokenTransferFee = await nativeCoin?.getTokenTransferFee?.({
        from: coin.address,
        to: transfer.toAddress,
        amount: transfer.amount,
      });
      // A new payment on screen has its own request.
      if (getTransferData(getState())?.tokenFeeRequestId !== requestId) {
        return null;
      }
      dispatch(
        setCurrentTransferData({tokenTransferFee: tokenTransferFee ?? null}),
      );
      return tokenTransferFee ?? null;
    } catch (e) {
      console.error('Error in fetchTokenTransferFee', e);
      return null;
    }
  },
);

const NETWORK_NOT_AVAILABLE_MESSAGE =
  'This network could not be loaded. Please try again.';

export const calculateEstimateFeeForPendingTransaction = createAsyncThunk(
  'currentTransfer/calculateEstimateFeeForPendingTransaction',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    const isLatest = () =>
      thunkAPI.getState().currentTransfer?.pendingTransferData?.requestId ===
      thunkAPI.requestId;
    try {
      dispatch(setPendingTransferLoading(true));
      dispatch(
        setPendingTransferData({
          quoted: null,
          requestId: thunkAPI.requestId,
          quoteFor: {
            pendingTxHash: payload?.pendingTxHash,
            isCancelTransaction: !!payload?.isCancelTransaction,
          },
        }),
      );
      const currentState = thunkAPI.getState();
      const selectedWallet = selectCurrentWallet(currentState);
      const selectedCoin = selectCurrentCoin(currentState);
      const nativeCoin = await getNativeCoin(
        currentState,
        selectedCoin,
        selectedWallet,
      );
      if (!nativeCoin) {
        // Thrown, not returned: the catch ends the loading.
        throw new Error(NETWORK_NOT_AVAILABLE_MESSAGE);
      }

      const respData = await nativeCoin?.getEstimateFeeForPendingTransaction({
        ...payload,
        additionalL1FeePercentage:
          getAdditionalL1FeePercentage(currentState)[selectedCoin?.chain_name],
      });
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
      if (!isLatest()) {
        return;
      }

      dispatch(
        setPendingTransferData({
          transactionFee: fee,
          quoted: respData?.quoted ?? null,
          fiatEstimateFee: feeAmountBN.multipliedBy(currencyRateBN).toFixed(2),
          isLoading: false,
          error: null,
          success: true,
        }),
      );
    } catch (e) {
      console.error('Error in calculateEstimateFeeForPendingTransaction', e);
      if (!isLatest()) {
        return;
      }
      dispatch(
        setPendingTransferData({
          success: false,
          isLoading: false,
          error: e?.message,
          transactionFee: 0,
          fiatEstimateFee: 0,
        }),
      );
    }
  },
);

export const fetchTransactionData = createAsyncThunk(
  'currentTransfer/fetchTransactionData',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    // Only the payment fetched last is shown.
    const isLatest = () =>
      thunkAPI.getState().currentTransfer?.updateTransactionData?.requestId ===
      thunkAPI.requestId;
    try {
      dispatch(setUpdateTransactionLoading(true));
      dispatch(setUpdateTransactionData({requestId: thunkAPI.requestId}));
      const currentState = thunkAPI.getState();
      const selectedWallet = selectCurrentWallet(currentState);
      const selectedCoin = selectCurrentCoin(currentState);
      const nativeCoin = await getNativeCoin(
        currentState,
        selectedCoin,
        selectedWallet,
      );
      if (!nativeCoin) {
        // Thrown, not returned: the catch ends the loading.
        throw new Error(NETWORK_NOT_AVAILABLE_MESSAGE);
      }
      // The app's own record of this payment, when it sent it and saved
      // one: it is what gets shown and re-signed, not the node's copy.
      const saved = findSavedPendingPayment(
        getPendingTransactions(currentState),
        payload?.txHash,
      );
      const tx = await nativeCoin?.getTransactionForUpdate({
        ...payload,
        saved,
      });
      // The screen offers both: one fee for each, from the transaction each
      // would sign.
      const sent = tx?.extraPendingTransactionData;
      const quote = isCancelTransaction =>
        nativeCoin?.getEstimateFeeForPendingTransaction({
          fromAddress: sent?.from,
          toAddress: sent?.to,
          value: sent?.value,
          data: sent?.data,
          nonce: sent?.nonce,
          pendingTxHash: sent?.txHash,
          isCancelTransaction,
          additionalL1FeePercentage:
            getAdditionalL1FeePercentage(currentState)[
              selectedCoin?.chain_name
            ],
        });
      const [cancelQuote, speedUpQuote] = await Promise.allSettled([
        quote(true),
        quote(false),
      ]);
      if (cancelQuote.status === 'rejected') {
        throw cancelQuote.reason;
      }
      if (!isLatest()) {
        return;
      }
      dispatch(
        setUpdateTransactionData({
          transactionData: tx,
          cancelFee: cancelQuote.value?.fee ?? null,
          cancelQuoted: cancelQuote.value?.quoted ?? null,
          // A payment that would fail if sent again now has no Speed up fee;
          // it can still be cancelled.
          speedUpFee:
            speedUpQuote.status === 'fulfilled'
              ? speedUpQuote.value?.fee ?? null
              : null,
          speedUpQuoted:
            speedUpQuote.status === 'fulfilled'
              ? speedUpQuote.value?.quoted ?? null
              : null,
          isLoading: false,
          error: null,
          success: true,
        }),
      );
    } catch (e) {
      console.error('Error in fetchTransactionData', e);
      if (!isLatest()) {
        return;
      }
      dispatch(
        setUpdateTransactionData({
          transactionData: null,
          success: false,
          isLoading: false,
          error: e?.message,
          cancelFee: null,
          speedUpFee: null,
          cancelQuoted: null,
          speedUpQuoted: null,
        }),
      );
      showToast({
        type: 'errorToast',
        title: 'Error',
        message: e?.message,
      });
    }
  },
);

// A transfer that names its coin keeps only the picked coins of that coin.
const withOwnPicks = (transferData, coin) =>
  coin
    ? {...transferData, ...getPickedUtxos(coin, transferData)}
    : transferData;

// The user has chosen a fee: an estimate that is still on its way was asked
// before that, so its answer must not replace the fee on screen.
const dropRunningEstimate = transferData => {
  if (transferData.isLoading) {
    transferData.estimateRequestId = null;
    transferData.isLoading = false;
    transferData.success = true;
  }
};

export const currentTransferSlice = createSlice({
  name: 'currentTransfer',
  initialState,
  reducers: {
    setCurrentTransferData(state, {payload}) {
      state.transferData = withOwnPicks(
        {...state.transferData, ...payload},
        payload?.currentCoin,
      );
    },
    updateCurrentTransferData(state, {payload}) {
      state.transferData = withOwnPicks(
        {...initialState.transferData, ...payload},
        payload?.currentCoin,
      );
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
    setEstimateRequestId(state, {payload}) {
      state.transferData.estimateRequestId = payload;
    },
    setCurrentTransferSuccess(state, {payload}) {
      state.transferData.isLoading = false;
      state.transferData.success = payload;
      if (payload) {
        state.transferData.customError = '';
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
      state.transferData.maxNetworkFee = payload?.maxNetworkFee ?? null;
      state.transferData.isLoading = false;
      state.transferData.fiatEstimateFee = payload?.fiatEstimateFee;
      state.transferData.estimateGas = payload?.estimateGas;
      state.transferData.gasFee = payload?.gasFee;
      state.transferData.feesOptions = payload?.feesOptions;
      state.transferData.currencyRate = payload?.currencyRate;
      state.transferData.maxPriorityFeePerGas = payload?.maxPriorityFeePerGas;
      state.transferData.l1Fees = payload?.l1Fees;
      state.transferData.feeBalance = payload?.feeBalance ?? null;
      state.transferData.spendableBalance = payload?.spendableBalance ?? null;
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
    keepShownFees(state) {
      dropRunningEstimate(state.transferData);
    },
    updateFees(state, {payload}) {
      const gasPrice = payload?.gasPrice;
      const l1Fees = state.transferData?.l1Fees;
      if (!gasPrice) {
        console.error('Gas price not provided');
        return;
      }
      dropRunningEstimate(state.transferData);
      const isEVM = payload?.convertedChainName === 'ethereum';
      const gasPriceBN = BigNumber.max(
        isEVM
          ? convertToSmallAmount(gasPrice?.toString(), 9)?.toString()
          : gasPrice?.toString(),
        MIN_FEE_RATES[payload?.convertedChainName] ?? 0,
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
      // Same reasoning as in calculateEstimateFee: a swap's spend is fixed
      // inside swapData, and an order is paid with its amount or not at all,
      // so the amount must not be rewritten here. The confirm screen compares
      // both with the balance.
      if (state.transferData?.swapData || state.transferData?.isOrder) {
        state.transferData.isMax = false;
        return;
      }
      const currentCoin = state.transferData.currentCoin;
      const selectedUTXOsValue = state.transferData?.selectedUTXOsValue;
      const balanceBN = new BigNumber(
        selectedUTXOsValue ||
          state.transferData?.spendableBalance ||
          currentCoin.totalAmount ||
          0,
      );
      const fitted =
        currentCoin?.type !== 'token'
          ? fitCoinAmount({
              transfer: state.transferData,
              balanceBN,
              feeBN: transactionFeeEtherBN,
            })
          : {amount: null, isMax: false};
      if (fitted.amount) {
        state.transferData.amount = fitted.amount.toString();
      }
      state.transferData.isMax = fitted.isMax;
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
      // The screen's own state: the dialog's quote is not part of it.
      state.updateTransactionData = {
        ...state.updateTransactionData,
        ...payload,
      };
    },
    resetUpdateTransactionData(state) {
      state.updateTransactionData = initialUpdateTransactionData;
    },
  },
  extraReducers: builder => {
    builder
      .addMatcher(clearsKeysOfAllWallets, () => initialState)
      .addMatcher(clearsKeysOfSomeWallets, (state, {payload}) => {
        // The rest stays: the payment may be on its way. One not sent yet is
        // refused, because its wallet is hidden (findPayingWallet).
        const coin = state.transferData.currentCoin;
        if (coin?.address && payload?.addresses?.includes(coin.address)) {
          state.transferData.currentCoin = stripCoinSecrets(current(coin));
        }
      });
  },
});

export const {
  setCurrentTransferData,
  clearSelectedUTXOs,
  resetCurrentTransferData,
  setCurrentTransferLoading,
  setEstimateRequestId,
  setCurrentTransferRefreshing,
  setCurrentTransferSubmitting,
  setEstimateFees,
  setCurrentTransferAmount,
  setCurrentTransferSuccess,
  setCurrentTransferCustomError,
  keepShownFees,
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
