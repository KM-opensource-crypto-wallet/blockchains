import {createAsyncThunk, createSlice} from '@reduxjs/toolkit';
import {
  fetchCoinGroupAPI,
  fetchCurrenciesAPI,
  getNewsAPI,
} from 'dok-wallet-blockchain-networks/service/dokApi';
import {
  selectAllCoinsWalletByMnemonic,
  selectAllCoinWithIsInWalletSymbol,
  selectUserCoins,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {
  debounce,
  generateUniqueKeyForChain,
} from 'dok-wallet-blockchain-networks/helper';
import {isCoinOfLink} from 'dok-wallet-blockchain-networks/helper/paymentLinkFields';
import {showToast} from 'utils/toast';

// For each list its flags, how many of its pages are here, and the number of
// the newest request.
const PAGED_LISTS = {
  allCoins: {loading: 'allCoinsLoading', isMore: 'isAllCoinAvailable'},
  allGroupCoins: {
    loading: 'groupCoinsLoading',
    isMore: 'isAllGroupCoinAvailable',
  },
  searchAllCoins: {
    loading: 'searchAllCoinsLoading',
    isMore: 'searchIsAllCoinAvailable',
  },
  searchAllGroupCoins: {
    loading: 'searchAllGroupCoinsLoading',
    isMore: 'searchIsAllGroupCoinAvailable',
  },
};

const initialState = {
  loading: true,
  pages: Object.fromEntries(
    Object.keys(PAGED_LISTS).map(list => [list, {number: 0, loaded: 0}]),
  ),
  currencies: [],
  error: null,
  allCoins: [],
  allGroupCoins: [],
  allCoinsLoading: true,
  groupCoinsLoading: true,
  isAllCoinAvailable: false,
  isAllGroupCoinAvailable: false,
  searchAllCoins: [],
  searchAllCoinsLoading: false,
  searchIsAllCoinAvailable: false,
  isAskedBackedUpModal: {},
  newCoins: [],
  newsModalVisible: false,
  newsMessage: '',
  searchAllGroupCoins: [],
  searchAllGroupCoinsLoading: false,
  searchIsAllGroupCoinAvailable: false,
  isAddingGroup: {},
  missingCoins: [],
};

export const fetchCurrencies = createAsyncThunk(
  'currency/fetchCurrencies',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    const {checkNewCoins, ...apiPayload} = payload || {};
    dispatch(setCurrencyLoading(true));
    const resp = await fetchCurrenciesAPI({...apiPayload, status: true});
    const currencies = resp?.data?.data;
    if (!Array.isArray(currencies)) {
      throw new Error('The server sent no coin list');
    }

    if (checkNewCoins) {
      const currentState = thunkAPI.getState();
      const allCoins = selectAllCoinsWalletByMnemonic(currentState) || [];
      if (allCoins.length) {
        const addedCoins = currencies?.filter(
          item =>
            allCoins.findIndex(
              subItem =>
                item.chain_name === subItem.chain_name &&
                item.symbol === subItem.symbol,
            ) === -1,
        );
        dispatch(setNewCoins(addedCoins));
      }
    }

    return currencies;
  },
);

// A list that is read page by page: all coins, the groups, and what a search
// found of each. The pages it has are counted here (`pages`): the screens count
// on after a page that failed, and after a refresh that starts again at 1.
const loadPage = async (thunkAPI, payload, {list, ask, toRows, setLoading}) => {
  const {dispatch, getState} = thunkAPI;
  dispatch(startPage(list));
  const {number, loaded} = getState().currency.pages[list];
  // A newer request, or a newer search text, takes over.
  const isOld = () => getState().currency.pages[list].number !== number;
  try {
    const page = payload?.page > 1 ? loaded + 1 : 1;
    const resp = await ask({...payload, page});
    if (isOld()) {
      return;
    }
    const data = resp?.data?.data;
    if (!Array.isArray(data)) {
      throw new Error('The server sent no list');
    }
    const state = getState();
    const known = page > 1 ? state.currency[list] : [];
    const rows = [...known, ...toRows(data, state)];
    dispatch(
      setPage({list, rows, page, isMore: resp.data.total > rows.length}),
    );
  } catch (e) {
    console.error(`Error in the list ${list}`, e);
    if (!isOld()) {
      // What another search text found must not stand under this one.
      if (list.startsWith('search') && !(payload?.page > 1)) {
        dispatch(setPage({list, rows: [], page: 0, isMore: false}));
      }
      dispatch(setLoading(false));
      showToast({
        type: 'errorToast',
        title: 'Coins not loaded',
        message: 'The server did not answer. Check your connection.',
      });
    }
  }
};

const markInWallet = (coins, state) => {
  const isInWalletByKey = selectAllCoinWithIsInWalletSymbol(state);
  return coins.map(item => ({
    ...item,
    isInWallet: !!isInWalletByKey[generateUniqueKeyForChain(item)],
  }));
};

export const fetchAllCoins = createAsyncThunk(
  'currency/fetchAllCoins',
  async (payload, thunkAPI) => {
    if (payload.page === 1) {
      thunkAPI.dispatch(setAllCoinsLoading(true));
    }
    await loadPage(thunkAPI, payload, {
      list: 'allCoins',
      ask: fetchCurrenciesAPI,
      toRows: markInWallet,
      setLoading: setAllCoinsLoading,
    });
  },
);

export const fetchGroupCoins = createAsyncThunk(
  'currency/fetchGroupCoins',
  async (payload, thunkAPI) => {
    if (payload.page === 1) {
      thunkAPI.dispatch(setGroupCoinsLoading(true));
    }
    await loadPage(thunkAPI, payload, {
      list: 'allGroupCoins',
      ask: fetchCoinGroupAPI,
      toRows: groups => groups,
      setLoading: setGroupCoinsLoading,
    });
  },
);

export const checkNewCoinAvailable = createAsyncThunk(
  'currency/checkNewCoinAvailable',
  async (_, thunkAPI) => {
    const resp = await fetchCurrenciesAPI({limit: 200, status: true});
    const newCoins = Array?.isArray(resp?.data?.data) ? resp?.data?.data : [];
    const currentState = thunkAPI.getState();
    const dispatch = thunkAPI.dispatch;
    const allCoins = selectAllCoinsWalletByMnemonic(currentState) || [];
    if (allCoins.length) {
      const addedCoins = newCoins?.filter(
        item =>
          allCoins.findIndex(
            subItem =>
              item.chain_name === subItem.chain_name &&
              item.symbol === subItem.symbol,
          ) === -1,
      );
      dispatch(setNewCoins(addedCoins));
    }
  },
);

export const checkNewsAvailable = createAsyncThunk(
  'currency/checkNewsAvailable',
  async (payload, thunkAPI) => {
    try {
      const key = payload?.key;
      const resp = await getNewsAPI(key);
      const data = Array?.isArray(resp?.data) ? resp?.data : [];
      const foundData = data.find(item => item.key === key);
      const message = foundData?.message;
      if (message && typeof message === 'string') {
        thunkAPI.dispatch(setNewsMessage(message));
      }
    } catch (e) {
      console.error('Error in get news', e);
    }
  },
);

const searchHandler = (payload, thunkAPI) =>
  loadPage(thunkAPI, payload, {
    list: 'searchAllCoins',
    ask: fetchCurrenciesAPI,
    toRows: markInWallet,
    setLoading: setSearchAllCoinsLoading,
  });

const debouncedSearchHandler = debounce(searchHandler, 800);

export const fetchAllSearchCoinsWithDebounce = createAsyncThunk(
  'currency/fetchAllSearchCoinsWithDebounce',
  debouncedSearchHandler,
);

export const fetchAllSearchCoins = createAsyncThunk(
  'currency/fetchAllSearchCoins',
  searchHandler,
);

const markAddedGroups = (groups, state) => {
  const allActiveCoins = selectUserCoins(state);
  return groups.map(item => ({
    ...item,
    isGroupCoinsAdded: (item?.coins || []).every(coin => {
      const key = generateUniqueKeyForChain(coin);
      return allActiveCoins.some(activeCoin => key === activeCoin?.key);
    }),
  }));
};

const searchCoinGroupHandler = (payload, thunkAPI) =>
  loadPage(thunkAPI, payload, {
    list: 'searchAllGroupCoins',
    ask: fetchCoinGroupAPI,
    toRows: markAddedGroups,
    setLoading: setSearchGroupCoinsLoading,
  });

const debouncedSearchCoinGroupHandler = debounce(searchCoinGroupHandler, 800);

export const fetchAllSearchCoinsGroupWithDebounce = createAsyncThunk(
  'currency/fetchAllSearchCoinsGroupWithDebounce',
  debouncedSearchCoinGroupHandler,
);

export const fetchAllSearchCoinsGroup = createAsyncThunk(
  'currency/fetchAllSearchCoinsGroup',
  searchCoinGroupHandler,
);

export const searchAndAddCoins = createAsyncThunk(
  'wallets/searchAndAddCoins',
  async (payload, thunkAPI) => {
    const state = thunkAPI.getState();
    const dispatch = thunkAPI.dispatch;
    try {
      const {currency, contract} = payload;
      // Only the first ":" ends the network: a symbol can hold one too.
      const [chainName, ...symbolParts] = currency?.split(':') || [];
      const symbol = symbolParts.join(':');
      // A coin-slug link ('ethereum-eth') is lower-cased, so every comparison
      // below has to be case-insensitive - uppercasing the slug would not do,
      // mixed-case symbols exist (stETH, cbETH).
      const wantChain = chainName?.toLowerCase();
      const wantSymbol = symbol?.toLowerCase();
      const isChain = coin => coin?.chain_name?.toLowerCase() === wantChain;
      const isSymbol = coin => coin?.symbol?.toLowerCase() === wantSymbol;
      const isToken = coin =>
        coin?.type === 'token' &&
        isSymbol(coin) &&
        isCoinOfLink(coin, contract);

      const userCoins = selectUserCoins(state).filter(isChain);

      const hasExactCoin =
        !contract &&
        userCoins.find(coin => coin.type === 'coin' && isSymbol(coin));
      if (hasExactCoin) {
        return {coinId: hasExactCoin?._id};
      }
      const ownTokens = userCoins.filter(isToken);
      if (ownTokens.length) {
        return ownTokens.length === 1
          ? {coinId: ownTokens[0]._id}
          : {isUnclear: true};
      }

      // Never into the main list: that one is the whole coin list.
      const searchCoins = async search => {
        const resp = await fetchCurrenciesAPI({search, status: true});
        return Array.isArray(resp?.data?.data) ? resp.data.data : [];
      };
      const coinsList = [];

      const hasChain = userCoins.find(coin => coin.type === 'coin');

      if (hasChain) {
        coinsList.push(hasChain);
      } else {
        const fetched = await searchCoins(chainName.replace(/_/g, ' '));
        const found = fetched.find(
          coin => isChain(coin) && coin.type === 'coin',
        );
        if (found) {
          coinsList.push(found);
        }
      }

      const listed = (await searchCoins(symbol)).filter(
        coin => isChain(coin) && isToken(coin),
      );
      // Two tokens of one symbol: the link does not say which one it means.
      if (listed.length === 1) {
        coinsList.push(listed[0]);
      }

      // Only the coin the link asks for, with the coin that pays its fee.
      // The network's own coin alone would turn an amount of an unknown
      // token into the same amount of that coin.
      const isAsked = coin =>
        isToken(coin) || (!contract && coin?.type === 'coin' && isSymbol(coin));
      dispatch(setMissingCoins(coinsList.some(isAsked) ? coinsList : []));
      throw new Error('Currency not found in the selected wallet');
    } catch (err) {
      console.error('Error in searchAndAddCoins:', err);
      throw err;
    }
  },
);

export const currencySlice = createSlice({
  name: 'currency',
  initialState,
  reducers: {
    setCurrencies(state, {payload}) {
      state.currencies = payload;
      state.loading = false;
      state.error = null;
    },
    setCurrencyError(state, {payload}) {
      state.error = payload;
      state.loading = false;
    },
    setCurrencyLoading(state, {payload}) {
      state.loading = payload;
    },
    startPage(state, {payload: list}) {
      state.pages[list].number += 1;
    },
    setPage(state, {payload: {list, rows, page, isMore}}) {
      state[list] = rows;
      state.pages[list].loaded = page;
      state[PAGED_LISTS[list].isMore] = isMore;
      state[PAGED_LISTS[list].loading] = false;
    },
    setAllCoinsLoading(state, {payload}) {
      state.allCoinsLoading = payload;
    },
    setGroupCoinsLoading(state, {payload}) {
      state.groupCoinsLoading = payload;
    },
    setIsAskedBackupModal(state, {payload}) {
      state.isAskedBackedUpModal[payload] = true;
    },
    // The screens set it with every letter that is typed: what was asked for
    // the text before does not count any more.
    setSearchGroupCoinsLoading(state, {payload}) {
      state.searchAllGroupCoinsLoading = payload;
      if (payload) {
        state.pages.searchAllGroupCoins.number += 1;
      }
    },
    setSearchAllCoinsLoading(state, {payload}) {
      state.searchAllCoinsLoading = payload;
      if (payload) {
        state.pages.searchAllCoins.number += 1;
      }
    },
    setNewCoins(state, {payload}) {
      state.newCoins = payload;
    },
    setNewsMessage(state, {payload}) {
      state.newsMessage = payload;
    },
    setNewsModalVisible(state, {payload}) {
      state.newsModalVisible = payload;
    },
    setIsAddingGroup(state, {payload}) {
      state.isAddingGroup = {...state.isAddingGroup, [payload]: true};
    },
    setIsRemovingGroup(state, {payload}) {
      state.isAddingGroup = {...state.isAddingGroup, [payload]: false};
    },
    resetIsAddingGroup(state) {
      state.isAddingGroup = {};
    },
    setMissingCoins(state, {payload}) {
      state.missingCoins = payload;
    },
  },
  extraReducers: builder => {
    builder.addCase(fetchCurrencies.fulfilled, (state, {payload}) => {
      state.currencies = payload;
      state.loading = false;
      state.error = null;
    });
    builder.addCase(fetchCurrencies.rejected, (state, {payload}) => {
      state.error = payload;
      state.loading = false;
    });
    builder.addCase(searchAndAddCoins.pending, state => {
      state.loading = true;
    });
    builder.addCase(searchAndAddCoins.fulfilled, state => {
      state.loading = false;
    });
    builder.addCase(searchAndAddCoins.rejected, state => {
      state.loading = false;
    });
  },
});

export const {
  setCurrencies,
  setCurrencyError,
  setCurrencyLoading,
  startPage,
  setPage,
  setAllCoinsLoading,
  setIsAskedBackupModal,
  setSearchAllCoinsLoading,
  setNewCoins,
  setNewsMessage,
  setNewsModalVisible,
  setGroupCoinsLoading,
  setSearchGroupCoinsLoading,
  resetIsAddingGroup,
  setIsAddingGroup,
  setIsRemovingGroup,
  setMissingCoins,
} = currencySlice.actions;
