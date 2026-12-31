import {createAsyncThunk, createSlice} from '@reduxjs/toolkit';
import {selectCurrentWallet} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {
  BALANCES_UNKNOWN_MESSAGE,
  fetchBatchTransactionBalances,
  getNativeCoin,
} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {showToast} from 'utils/toast';
import BigNumber from 'bignumber.js';
import {
  getBatchTransactions,
  getBatchTransactionsBalances,
} from './batchTransactionSelectors';
import {
  createBalanceKey,
  getCustomizePublicAddress,
} from 'dok-wallet-blockchain-networks/helper';
import {getPrice} from 'dok-wallet-blockchain-networks/service/coinMarketCap';
import {getLocalCurrency} from 'dok-wallet-blockchain-networks/redux/settings/settingsSelectors';
import structuredClone from '@ungap/structured-clone';
import {BATCH_MAX_CALLS} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {NETWORK_NOT_AVAILABLE_MESSAGE} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {getSwapCoinKey} from 'dok-wallet-blockchain-networks/helper/exchangeHelpers';

const initialState = {
  transactions: {},
  pendingAmounts: {},
  ui: {
    selectedChain: '',
    selectedAddress: '',
    isSelectionMode: false,
    selectedItems: [],
  },
  filteredData: {
    filteredTransactions: [],
    uniqueChains: [],
    uniqueAddresses: [],
    loading: false,
    error: null,
    // The wallet the list belongs to, and its newest request.
    walletId: null,
    requestId: null,
  },
  balances: {},
  isValid: true,
  invalid_reason: '',
  // requestId -> {batchKey, transactionId} of every addBatchTransaction still
  // running, so concurrent additions count each other against BATCH_MAX_CALLS
  // and one transfer is never added twice. Set by the pending action, cleared
  // by fulfilled/rejected; reset on rehydrate.
  addsInFlight: {},
};

// One batch: every transfer on one chain from one address of one wallet.
const getBatchKey = (wallet_id, coin) =>
  `${wallet_id}_${coin?.chain_name}_${coin?.address}`;

// The list, its filter and what is ticked belong to one wallet.
const clearList = state => {
  state.filteredData.filteredTransactions = [];
  state.filteredData.uniqueChains = [];
  state.filteredData.uniqueAddresses = [];
  state.ui = {...initialState.ui};
  state.isValid = false;
  state.invalid_reason = '';
};

export const initializeFilters = createAsyncThunk(
  'batchTransaction/initializeFilters',
  async (payload, thunkAPI) => {
    try {
      let isValid = true;
      let invalid_reason = '';
      let priceObj = {};
      const currentState = thunkAPI.getState();
      const {transactions} = payload || {};
      let balances = getBatchTransactionsBalances(currentState);
      let allWalletTransactions = transactions;
      const currentWallet = selectCurrentWallet(currentState);
      if (!allWalletTransactions || !allWalletTransactions?.length) {
        const allTransactions = getBatchTransactions(currentState);
        const walletId = currentWallet?.clientId;
        allWalletTransactions = allTransactions[walletId] || [];
      }

      // Get unique chains
      const chainObj = {};
      allWalletTransactions?.forEach(transaction => {
        const chainName = transaction?.coinInfo?.chain_name;
        if (chainName && !chainObj[chainName]) {
          chainObj[chainName] = {
            label: transaction.coinInfo.chain_display_name || chainName,
            value: chainName,
          };
        }
      });
      const uniqueChains = Object.values(chainObj);

      // The filter counts only when a payment of this wallet matches it:
      // another wallet's one, or one whose last payment was removed, would
      // show an empty list.
      const matching = (chain, address) =>
        allWalletTransactions?.find(
          ({coinInfo} = {}) =>
            (!chain || coinInfo?.chain_name === chain) &&
            (!address || coinInfo?.address === address),
        );
      const {selectedChain, selectedAddress} = payload || {};
      const first =
        matching(selectedChain, selectedAddress) ??
        matching(selectedChain) ??
        allWalletTransactions?.[0];
      const finalSelectedChain =
        first?.coinInfo?.chain_name || first?.chain_name || '';
      const finalSelectedAddress = first?.coinInfo?.address || '';

      // Get unique addresses for selected chain
      const addressObj = {};

      allWalletTransactions?.forEach(transaction => {
        const address = transaction?.coinInfo?.address;
        if (
          transaction?.coinInfo?.chain_name === finalSelectedChain &&
          address &&
          !addressObj[address]
        ) {
          addressObj[address] = {
            label: getCustomizePublicAddress(address),
            value: address,
          };
        }
      });

      const uniqueAddresses = Object.values(addressObj);

      // Filter transactions
      const filteredTransactions =
        allWalletTransactions?.filter(transaction => {
          const chainMatch =
            !finalSelectedChain ||
            transaction?.coinInfo?.chain_name === finalSelectedChain;
          const addressMatch =
            !finalSelectedAddress ||
            transaction?.coinInfo?.address === finalSelectedAddress;
          return chainMatch && addressMatch;
        }) || [];
      if (payload?.isFetchDetails) {
        let fetchedBalances = {};
        try {
          fetchedBalances = await fetchBatchTransactionBalances(
            filteredTransactions,
            currentState,
          );
        } catch (e) {
          console.error('Error in the balances of the batch', e);
          isValid = false;
          invalid_reason = BALANCES_UNKNOWN_MESSAGE;
        }
        const allSymbols = [
          ...new Set(
            filteredTransactions
              ?.map(item => item?.coinInfo?.symbol)
              ?.filter(Boolean),
          ),
        ]?.join(',');
        const localCurrency = getLocalCurrency(currentState) || 'USD';
        if (allSymbols) {
          // Without prices only the fiat values are missing.
          priceObj =
            (await getPrice(allSymbols, localCurrency).catch(() => null)) ?? {};
        }

        balances = {...balances, ...fetchedBalances};
      }
      const tempBalances = {};
      const finalFilterTransactions = filteredTransactions.map(item => {
        const tempItem = structuredClone(item);
        const key = createBalanceKey(tempItem?.coinInfo);
        const availableBalance = new BigNumber(
          tempBalances[key] || balances[key] || '0',
        );
        const amount = new BigNumber(tempItem?.transferData.amount || 0);
        const extra = {};
        if (
          invalid_reason !== BALANCES_UNKNOWN_MESSAGE &&
          amount.gt(availableBalance)
        ) {
          extra.is_exceed_balance = true;
          extra.require_amount = amount.minus(availableBalance).toString();
          isValid = false;
          invalid_reason = ` 'Your transaction(s) exceed the available balance. Please remove specific transaction(s) or add funds.
          Note: Gas fees are not included in this check and will be calculated separately`;
        }
        const leftBalance = availableBalance.minus(amount);
        tempBalances[key] = leftBalance.toString();
        const coinSymbol = tempItem.coinInfo?.symbol || '';
        // No fiat value from the ticker for a token marked as unverified. A
        // payment added by an older version does not have the mark itself.
        const isUnverifiedTicker =
          tempItem.coinInfo?.isUnverifiedTicker ||
          currentWallet?.coins?.some(
            coin =>
              coin?.isUnverifiedTicker &&
              getSwapCoinKey(coin) === getSwapCoinKey(tempItem.coinInfo),
          );
        if (isUnverifiedTicker) {
          tempItem.transferData = {...tempItem.transferData, fiatAmount: '0'};
        } else if (priceObj[coinSymbol]) {
          const priceBN = new BigNumber(priceObj[coinSymbol] || '0');
          const amountBN = new BigNumber(tempItem?.transferData.amount || 0);
          const fiatAmount = priceBN.multipliedBy(amountBN).toFixed(2);
          tempItem.transferData = {...tempItem.transferData, fiatAmount};
        }
        return {...tempItem, ...extra};
      });

      return {
        filteredTransactions: finalFilterTransactions,
        uniqueChains,
        uniqueAddresses,
        selectedChain: finalSelectedChain,
        selectedAddress: finalSelectedAddress,
        balances,
        isValid,
        invalid_reason,
      };
    } catch (error) {
      console.error('Error in initializeFilters', error);
      return thunkAPI.rejectWithValue(error.message);
    }
  },
  {
    // Read by the pending reducer, which drops the list of another wallet.
    getPendingMeta: (_, {getState}) => ({
      walletId: selectCurrentWallet(getState())?.clientId,
    }),
  },
);

export const addBatchTransaction = createAsyncThunk(
  'batchTransaction/addBatchTransaction',
  async (payload, thunkAPI) => {
    try {
      const currentState = thunkAPI.getState();
      const currentWallet = selectCurrentWallet(currentState);
      const wallet_id = currentWallet?.clientId;

      // Check if adding this transaction would exceed the limit of 3
      const existingTransactions =
        currentState.batchTransaction.transactions[wallet_id] || [];
      const othersInFlight = Object.entries(
        currentState.batchTransaction.addsInFlight || {},
      )
        .filter(([requestId]) => requestId !== thunkAPI.requestId)
        .map(([, addition]) => addition);
      if (
        [...existingTransactions, ...othersInFlight].some(
          item => item?.transactionId === payload?.transactionId,
        )
      ) {
        showToast({
          type: 'errorToast',
          title: 'Transaction already added',
          message: 'Check in home screen',
        });
        return thunkAPI.rejectWithValue('Transaction already added');
      }
      if (existingTransactions.length >= 980) {
        showToast({
          type: 'errorToast',
          title: 'Transaction limit reached.',
          message: 'Maximum 980 transactions can be added',
        });
        return thunkAPI.rejectWithValue('Transaction limit reached');
      }
      const selectedCoin = payload.selectedCoin;
      const chain_name = selectedCoin?.chain_name;
      // One batch is every transfer on one chain from one address, sent as
      // one execute() call, and the batch contract takes at most
      // BATCH_MAX_CALLS calls. Additions still running for the same batch
      // count too: this check and this addition's own pending entry happen
      // in one tick, before the first await, so two concurrent additions can
      // never both take the last place.
      const batchKey = getBatchKey(wallet_id, selectedCoin);
      const sameBatchCount =
        existingTransactions.filter(
          item =>
            item?.coinInfo?.chain_name === chain_name &&
            item?.coinInfo?.address === selectedCoin?.address,
        ).length +
        othersInFlight.filter(item => item?.batchKey === batchKey).length;
      if (sameBatchCount >= BATCH_MAX_CALLS) {
        showToast({
          type: 'errorToast',
          title: 'Batch is full',
          message: `This batch already has ${sameBatchCount} transfers; at most ${BATCH_MAX_CALLS} can be sent together. Send it first, then add more.`,
        });
        return thunkAPI.rejectWithValue('Batch is full');
      }
      const nativeCoin = await getNativeCoin(
        currentState,
        selectedCoin,
        currentWallet,
      );
      if (!nativeCoin) {
        throw new Error(NETWORK_NOT_AVAILABLE_MESSAGE);
      }
      const transferData = payload?.transferData;
      let calls;
      if (payload?.isERC20Token) {
        calls = await nativeCoin.createTokenCall(transferData);
      } else {
        calls = await nativeCoin.createCall(transferData);
      }
      const transaction = {
        transactionId: payload?.transactionId,
        transferData,
        calls,
        // No key: findBatchPayer takes it from the wallet when it is needed.
        coinInfo: {
          _id: selectedCoin?._id,
          chain_name: selectedCoin?.chain_name,
          chain_display_name: selectedCoin?.chain_display_name,
          chain_symbol: selectedCoin?.chain_symbol,
          type: selectedCoin?.type,
          token_type: selectedCoin?.token_type,
          name: selectedCoin?.name,
          icon: selectedCoin?.icon,
          symbol: selectedCoin?.symbol,
          contractAddress: selectedCoin?.contractAddress,
          decimal: selectedCoin?.decimal,
          status: selectedCoin?.status,
          isInWallet: selectedCoin?.isInWallet,
          address: selectedCoin?.address,
          totalCourse: selectedCoin?.totalCourse,
          currencyRate: selectedCoin?.currencyRate,
          totalAmount: selectedCoin?.totalAmount,
          totalBalanceCourse: selectedCoin?.totalBalanceCourse,
          totalBalance: selectedCoin?.totalBalance,
          // No price of the coin whose ticker it copies.
          isUnverifiedTicker: selectedCoin?.isUnverifiedTicker,
        },
        chain_name,
        wallet_id,
      };
      const navigation = payload?.navigation;
      const router = payload?.router;
      if (navigation) {
        navigation.popTo('Sidebar', {
          screen: 'Home',
        });
      } else if (router) {
        router.replace('/home');
      }
      return {
        wallet_id,
        chain_name,
        transaction,
      };
    } catch (e) {
      console.error('Error in addBatchTransaction', e);
      showToast({
        type: 'errorToast',
        title: 'Not added to batch',
        message: e?.message,
      });
      return thunkAPI.rejectWithValue(e?.message);
    }
  },
  {
    // Read by the pending reducer, which reserves the transfer's place.
    getPendingMeta: ({arg}, {getState}) => ({
      batchKey: getBatchKey(
        selectCurrentWallet(getState())?.clientId,
        arg?.selectedCoin,
      ),
      transactionId: arg?.transactionId,
    }),
  },
);

export const batchTransactionSlice = createSlice({
  name: 'batchTransaction',
  initialState,
  reducers: {
    removeBatchTransaction: (state, {payload}) => {
      const {transactionIds, wallet_id} = payload;

      if (state.transactions?.[wallet_id]) {
        const transactions = state.transactions[wallet_id];
        const transactionIdsSet = new Set(transactionIds);

        // Reverse loop + splice is efficient for removal
        for (let i = transactions.length - 1; i >= 0; i--) {
          if (transactionIdsSet.has(transactions[i].transactionId)) {
            const transactionToRemove = transactions[i];
            const {chain_name} = transactionToRemove;
            // Direct mutation is fine in RTK
            transactions.splice(i, 1);

            // Update pending amounts immediately
            const key = `${wallet_id}_${chain_name}_${transactionToRemove?.coinInfo?.symbol}_${transactionToRemove?.coinInfo?.address}`;
            if (state.pendingAmounts?.[key]) {
              const currentPending = new BigNumber(
                state.pendingAmounts[key] || '0',
              );
              const transactionAmount = new BigNumber(
                transactionToRemove?.transferData?.amount || '0',
              );
              const newPending = currentPending.minus(transactionAmount);

              if (newPending.isLessThanOrEqualTo(0)) {
                delete state.pendingAmounts[key];
              } else {
                state.pendingAmounts[key] = newPending.toString();
              }
            }
          }
        }
      }
    },
    clearAllBatchTransactions: (state, {payload}) => {
      const {wallet_id} = payload;

      if (wallet_id) {
        if (state.transactions?.[wallet_id]) {
          delete state.transactions[wallet_id];
        }
        Object.keys(state.pendingAmounts).forEach(key => {
          if (key.startsWith(`${wallet_id}_`)) {
            delete state.pendingAmounts[key];
          }
        });
      }
      state.ui.selectedChain = '';
      state.ui.selectedAddress = '';
    },
    clearTransactionsForSelectedChain: (state, {payload}) => {
      const {wallet_id, chain_name, address} = payload;
      if (state.transactions?.[wallet_id]) {
        const transactions = state.transactions[wallet_id];

        // Reverse loop + splice is efficient for removal
        for (let i = transactions.length - 1; i >= 0; i--) {
          const transactionToRemove = transactions[i];
          if (
            transactionToRemove?.coinInfo?.chain_name === chain_name &&
            transactionToRemove?.coinInfo?.address === address
          ) {
            // Direct mutation is fine in RTK
            transactions.splice(i, 1);

            // Update pending amounts immediately
            const key = `${wallet_id}_${chain_name}_${transactionToRemove?.coinInfo?.symbol}_${transactionToRemove?.coinInfo?.address}`;
            if (state.pendingAmounts?.[key]) {
              const currentPending = new BigNumber(
                state.pendingAmounts[key] || '0',
              );
              const transactionAmount = new BigNumber(
                transactionToRemove?.transferData?.amount || '0',
              );
              const newPending = currentPending.minus(transactionAmount);

              if (newPending.isLessThanOrEqualTo(0)) {
                delete state.pendingAmounts[key];
              } else {
                state.pendingAmounts[key] = newPending.toString();
              }
            }
          }
        }
      }
      state.ui.selectedChain = '';
      state.ui.selectedAddress = '';
    },
    setSelectedChain: (state, {payload}) => {
      state.ui.selectedChain = payload;
    },
    setSelectedAddress: (state, {payload}) => {
      state.ui.selectedAddress = payload;
    },
    setIsSelectionMode: (state, {payload}) => {
      state.ui.isSelectionMode = payload;
    },
    setSelectedItems: (state, {payload}) => {
      state.ui.selectedItems = payload;
    },
    toggleSelectedItem: (state, {payload}) => {
      const transactionId = payload;
      const index = state.ui.selectedItems.indexOf(transactionId);
      if (index >= 0) {
        state.ui.selectedItems.splice(index, 1);
      } else {
        state.ui.selectedItems.push(transactionId);
      }
    },
    clearSelectedItems: state => {
      state.ui.selectedItems = [];
    },
    resetBatchTransactions: () => {
      return initialState;
    },
  },
  extraReducers: builder => {
    builder
      .addCase(initializeFilters.pending, (state, {meta}) => {
        if (state.filteredData.walletId !== meta.walletId) {
          clearList(state);
        }
        state.filteredData.walletId = meta.walletId;
        state.filteredData.requestId = meta.requestId;
        state.filteredData.loading = true;
        state.filteredData.error = null;
      })
      .addCase(initializeFilters.fulfilled, (state, {payload, meta}) => {
        if (state.filteredData.requestId !== meta.requestId) {
          return;
        }
        state.filteredData.loading = false;
        state.filteredData.filteredTransactions = payload.filteredTransactions;
        state.filteredData.uniqueChains = payload.uniqueChains;
        state.filteredData.uniqueAddresses = payload.uniqueAddresses;
        state.ui.selectedChain = payload.selectedChain;
        state.ui.selectedAddress = payload.selectedAddress;
        state.filteredData.error = null;
        state.balances = {...state.balances, ...(payload?.balances || {})};
        state.isValid = payload?.isValid;
        state.invalid_reason = payload?.invalid_reason;
      })
      .addCase(initializeFilters.rejected, (state, {payload, meta}) => {
        if (state.filteredData.requestId !== meta.requestId) {
          return;
        }
        // Not the payments of an earlier list: Next would send them.
        clearList(state);
        state.filteredData.loading = false;
        state.filteredData.error = payload || 'Failed to initialize filters';
        state.invalid_reason =
          'The transactions of this batch could not be loaded. Close this window and open it again.';
      })
      .addCase(addBatchTransaction.pending, (state, {meta}) => {
        state.addsInFlight ??= {};
        state.addsInFlight[meta.requestId] = {
          batchKey: meta.batchKey,
          transactionId: meta.transactionId,
        };
      })
      .addCase(addBatchTransaction.rejected, (state, {meta}) => {
        delete state.addsInFlight?.[meta.requestId];
      })
      .addCase(addBatchTransaction.fulfilled, (state, {payload, meta}) => {
        // Released in the same update that adds the transfer, so it is never
        // counted twice or not at all.
        delete state.addsInFlight?.[meta.requestId];
        const {wallet_id, chain_name, transaction} = payload;
        if (!state.transactions) {
          state.transactions = {};
        }
        if (!state.transactions[wallet_id]) {
          state.transactions[wallet_id] = [];
        }
        const key = `${wallet_id}_${chain_name}_${transaction?.coinInfo?.symbol}_${transaction?.coinInfo?.address}`;
        const currentPending = new BigNumber(state.pendingAmounts[key] || '0');
        const transactionAmount = new BigNumber(
          transaction?.transferData?.amount || '0',
        );
        const newPending = currentPending.plus(transactionAmount);
        state.pendingAmounts[key] = newPending.toString();
        state.transactions[wallet_id].push(transaction);
      });
  },
});

export const {
  removeBatchTransaction,
  clearAllBatchTransactions,
  setSelectedChain,
  setSelectedAddress,
  setIsSelectionMode,
  setSelectedItems,
  toggleSelectedItem,
  clearSelectedItems,
  clearTransactionsForSelectedChain,
  resetBatchTransactions,
} = batchTransactionSlice.actions;
