import {createAsyncThunk, createSlice, current} from '@reduxjs/toolkit';
import {debounce} from 'dok-wallet-blockchain-networks/helper';
import {getSellCryptoUrl} from 'dok-wallet-blockchain-networks/service/dokApi';
import {getSellCryptoPaymentDetails} from 'dok-wallet-blockchain-networks/service/dokApi';
import {getSellCryptoQuote} from 'dok-wallet-blockchain-networks/service/dokApi';
import {
  calculateEstimateFee,
  setCurrentTransferCustomError,
  updateCurrentTransferData,
} from '../currentTransfer/currentTransferSlice';
import {validateBigNumberStr} from 'dok-wallet-blockchain-networks/helper';
import {sanitizeSellCrypto} from 'dok-wallet-blockchain-networks/redux/storage/legacyRootMigration';
import BigNumber from 'bignumber.js';

const initialState = {
  // The offers of the newest request (offersRequestId).
  providers: [],
  offersRequestId: null,
  loading: false,
  error: null,
  transferDetails: {
    depositAddress: '',
    depositAmount: '',
    memo: null,
  },
  requestDetails: {
    requestId: null,
    // MoonPay: our id for the order, from the sell link. The backend gives the
    // deposit details only to the wallet that names it.
    externalTransactionId: null,
    // MoonPay: the coin code our backend put in the sell link. The order the
    // backend reports must be for this coin.
    currencyCode: null,
    providerName: null,
    providerDisplayName: null,
    selectedFromAsset: null,
    selectedFromWallet: null,
  },
};

const internalSellCryptoQuote = async (payload, thunkAPI) => {
  const dispatch = thunkAPI.dispatch;
  // The form can have changed meanwhile (also while the debounce waited).
  const isLatest = () =>
    thunkAPI.getState().sellCrypto?.offersRequestId === thunkAPI.requestId;
  if (!isLatest()) {
    return;
  }
  try {
    activeDetailsLookup = null;
    dispatch(clearTransferAndRequestDetails());
    const resp = await getSellCryptoQuote(payload);
    if (!isLatest()) {
      return;
    }
    const data = resp?.data;
    const providers = Array.isArray(data?.cryptoProviders)
      ? data?.cryptoProviders
      : [];
    dispatch(setSellCryptoData(providers));
  } catch (e) {
    console.error('Error in internalSellCryptoQuote', e);
    if (isLatest()) {
      dispatch(setSellCryptoError(e?.message));
    }
  }
};

const sameText = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.trim().toLowerCase() === b.trim().toLowerCase();

export const SELL_WALLET_MISSING_MESSAGE =
  'The wallet for this sell request is no longer available. Please start the sell again.';

// The persisted requestDetails copies (selectedFromWallet, selectedFromAsset)
// are stripped of their keys at rest, so after a relaunch they are keyless
// stubs. Sign with the live objects from the wallets slice. The wallet is
// never a stub: passing one down would make getNativeCoin fall back to the
// CURRENT wallet's phrase and sign from the wrong wallet, so a missing live
// wallet is `null` and the thunk refuses to continue. The coin may fall back
// to the stub (address/display fields only) because resolveWallet re-derives
// it from the live wallet. A wallet hidden meanwhile counts as gone: its keys
// are sealed.
const resolveLiveSellContext = (state, requestDetails) => {
  const storedWallet = requestDetails?.selectedFromWallet;
  const storedAsset = requestDetails?.selectedFromAsset;
  const liveWallet = state.wallets?.allWallets?.find(
    wallet =>
      wallet?.clientId &&
      wallet.clientId === storedWallet?.clientId &&
      !wallet.hideSettings?.isHidden,
  );
  const coins = Array.isArray(liveWallet?.coins) ? liveWallet.coins : [];
  const liveCoin =
    (storedAsset?._id && coins.find(coin => coin?._id === storedAsset._id)) ||
    coins.find(
      coin =>
        coin?.chain_name === storedAsset?.chain_name &&
        sameText(coin?.address, storedAsset?.address) &&
        sameText(
          coin?.contractAddress ?? '',
          storedAsset?.contractAddress ?? '',
        ),
    );
  return {
    selectedWallet: liveWallet || null,
    selectedCoin: liveCoin || storedAsset,
  };
};

const initiateTransfer = async (payload, thunkAPI) => {
  const dispatch = thunkAPI.dispatch;
  const currentState = thunkAPI.getState();
  const requestDetails = currentState.sellCrypto.requestDetails;
  const transferDetails = currentState.sellCrypto.transferDetails;
  try {
    const {selectedWallet, selectedCoin} = resolveLiveSellContext(
      currentState,
      requestDetails,
    );
    if (!selectedWallet) {
      throw new Error(SELL_WALLET_MISSING_MESSAGE);
    }
    dispatch(
      updateCurrentTransferData({
        toAddress: transferDetails?.depositAddress,
        amount: validateBigNumberStr(transferDetails?.depositAmount),
        memo: transferDetails?.memo,
        currentCoin: selectedCoin,
        isSendFunds: false,
        isOrder: true,
      }),
    );
    dispatch(
      calculateEstimateFee({
        isFetchNonce: true,
        fromAddress: selectedCoin?.address,
        toAddress: transferDetails?.depositAddress,
        amount: transferDetails?.depositAmount,
        // A deposit account that needs a memo refuses an estimate without it.
        memo: transferDetails?.memo,
        contractAddress: selectedCoin?.contractAddress,
        selectedWallet,
        selectedCoin,
      }),
    );
  } catch (e) {
    console.error('Error in initiateSellCryptoTransfer', e);
    dispatch(setSellCryptoError(e?.message));
    // Nothing of an earlier payment may stay on the confirm screen.
    dispatch(updateCurrentTransferData({currentCoin: null}));
    // Both apps navigate to the Transfer/confirm screen without awaiting this
    // thunk; that screen renders transferData.customError when the transfer
    // is not marked successful, so surface the reason there too.
    dispatch(setCurrentTransferCustomError(e?.message));
  }
};

export const SELL_DETAILS_FAILED_MESSAGE =
  'Could not load the payment details. Nothing was sent.';
export const SELL_DETAILS_NOT_READY_MESSAGE =
  'The provider has not confirmed this sale yet. Nothing was sent.';
export const SELL_DETAILS_MISMATCH_MESSAGE =
  'The payment details do not match the provider. Nothing was sent.';

// MoonPay's webhook, which the backend answers from, can reach it a little
// after the user is sent back, so "not ready" is asked again a few times.
export const SELL_DETAILS_ATTEMPTS = 10;
export const SELL_DETAILS_RETRY_MS = 2000;

const MOONPAY = 'moonpay';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// A backend from before the MoonPay lookup answers this. It fails like any
// other lookup: the return link alone never decides where the coins go.
const isLookupMissingOnBackend = (error, providerName) =>
  error?.response?.status === 400 &&
  error?.response?.data?.message === `Invalid provider name: ${providerName}`;

const textOrNull = value =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

// A refusal from the backend (another wallet's order, an order for another
// coin, one that no longer takes a deposit) is shown as it is.
const toLookupError = (error, providerName) => {
  const refusal =
    !isLookupMissingOnBackend(error, providerName) &&
    error?.response?.status === 400 &&
    textOrNull(error?.response?.data?.message);
  return new Error(
    refusal
      ? `${refusal.replace(/\.?$/, '.')} Nothing was sent.`
      : SELL_DETAILS_FAILED_MESSAGE,
  );
};

// Hex (EVM) addresses compare without case; every other address exactly.
const sameDepositAddress = (a, b) => {
  const x = textOrNull(a);
  const y = textOrNull(b);
  if (!x || !y) {
    return false;
  }
  return /^0x[0-9a-f]+$/i.test(x)
    ? x.toLowerCase() === y.toLowerCase()
    : x === y;
};

const sameAmount = (a, b) => {
  try {
    const x = new BigNumber(a);
    const y = new BigNumber(b);
    return x.isFinite() && y.isFinite() && x.isEqualTo(y);
  } catch (e) {
    return false;
  }
};

const linkMatchesOrder = (link, order) =>
  sameDepositAddress(link?.depositWalletAddress, order?.depositAddress) &&
  textOrNull(link?.depositWalletAddressTag) === textOrNull(order?.memo) &&
  sameAmount(link?.baseCurrencyAmount, order?.amount);

// The order must be for the coin the sell link was made for. Skipped when
// either side does not name one (a link or an order from before the code).
const orderIsForCoin = (requestDetails, order) => {
  const expected = textOrNull(requestDetails?.currencyCode);
  const actual = textOrNull(order?.currency);
  return (
    !expected || !actual || expected.toLowerCase() === actual.toLowerCase()
  );
};

/**
 * A MoonPay return link names the order and repeats its deposit details. The
 * details used are the backend's (from MoonPay's signed webhook); a link that
 * says otherwise, or an order for another coin, is refused.
 */
const getMoonPayReturnDetails = async (link, requestDetails, isActive) => {
  if (requestDetails?.providerName !== MOONPAY) {
    throw new Error(SELL_DETAILS_FAILED_MESSAGE);
  }
  for (let attempt = 1; ; attempt++) {
    let order;
    try {
      const resp = await getSellCryptoPaymentDetails({
        providerName: MOONPAY,
        transactionId: link.transactionId,
        externalTransactionId: requestDetails?.externalTransactionId,
      });
      order = resp?.data;
    } catch (e) {
      throw toLookupError(e, MOONPAY);
    }
    if (order?.ready === false) {
      if (attempt >= SELL_DETAILS_ATTEMPTS) {
        throw new Error(SELL_DETAILS_NOT_READY_MESSAGE);
      }
      await wait(SELL_DETAILS_RETRY_MS);
      if (!isActive()) {
        return null;
      }
      continue;
    }
    if (!textOrNull(order?.depositAddress) || !order?.amount) {
      throw new Error(SELL_DETAILS_FAILED_MESSAGE);
    }
    if (
      !linkMatchesOrder(link, order) ||
      !orderIsForCoin(requestDetails, order)
    ) {
      throw new Error(SELL_DETAILS_MISMATCH_MESSAGE);
    }
    return {
      depositAddress: order.depositAddress,
      depositAmount: order.amount,
      memo: order.memo || null,
    };
  }
};

const getBackendDetails = async requestDetails => {
  const {requestId, providerName, selectedFromAsset} = requestDetails || {};
  let resp;
  try {
    resp = await getSellCryptoPaymentDetails({
      requestId,
      providerName,
      // The backend refuses an order the provider made for another coin.
      selectedCoin: {
        symbol: selectedFromAsset?.symbol,
        chain_name: selectedFromAsset?.chain_name,
        contractAddress: selectedFromAsset?.contractAddress,
      },
    });
  } catch (e) {
    throw toLookupError(e, providerName);
  }
  if (!textOrNull(resp?.data?.depositAddress) || !resp?.data?.amount) {
    throw new Error(SELL_DETAILS_FAILED_MESSAGE);
  }
  return {
    depositAddress: resp?.data?.depositAddress,
    depositAmount: resp?.data?.amount,
    memo: resp?.data?.memo || null,
  };
};

export const SELL_PAGE_LEFT_MESSAGE =
  'You left the page before the details of your sale were loaded. Nothing was sent. Please start the sale again.';

// The newest payment details lookup. An older one that ends later changes
// nothing: it neither replaces nor clears what the newest one stored. A new
// sale ends it too: its details are of the sale before. So does leaving the
// sell page: the answer would open the sale over the page the user went to.
const PAGE_LEFT = 'page_left';
let activeDetailsLookup = null;
export const endDetailsLookup = () => {
  activeDetailsLookup = PAGE_LEFT;
};

/**
 * Fills transferDetails for the sale the user just finished on the provider's
 * page. `link` is the return link's query for a MoonPay return (it names a
 * transactionId), otherwise undefined. Resolves {ok, error}; nothing is filled
 * in when ok is false. A lookup a newer one replaced resolves
 * {ok: false, superseded: true} and changes nothing. One that ended because
 * the user left the page says so, unless they started something new since.
 */
const getPaymentDetails = async (link, thunkAPI) => {
  const dispatch = thunkAPI.dispatch;
  const currentState = thunkAPI.getState();
  const requestDetails = currentState.sellCrypto.requestDetails;
  const lookupId = thunkAPI.requestId;
  activeDetailsLookup = lookupId;
  const isActive = () => activeDetailsLookup === lookupId;
  const endedResult = () => {
    // A new price request can still wait for its debounce here.
    const {offersRequestId} = thunkAPI.getState().sellCrypto;
    const isNewRequest =
      !!offersRequestId &&
      offersRequestId !== currentState.sellCrypto.offersRequestId;
    if (activeDetailsLookup !== PAGE_LEFT || isNewRequest) {
      return {ok: false, superseded: true};
    }
    dispatch(setSellCryptoLoading(false));
    return {ok: false, error: SELL_PAGE_LEFT_MESSAGE};
  };
  try {
    dispatch(setSellCryptoError(null));
    dispatch(setSellCryptoLoading(true));
    const details = link?.transactionId
      ? await getMoonPayReturnDetails(link, requestDetails, isActive)
      : await getBackendDetails(requestDetails);
    if (!isActive()) {
      return endedResult();
    }
    dispatch(setTransferDetails(details));
    return {ok: true};
  } catch (e) {
    console.error('Error in getPaymentDetails', e?.message);
    if (!isActive()) {
      return endedResult();
    }
    dispatch(setTransferDetails({...initialState.transferDetails}));
    dispatch(setSellCryptoError(e?.message));
    return {ok: false, error: e?.message};
  } finally {
    if (isActive()) {
      dispatch(setSellCryptoLoading(false));
    }
  }
};

// A value our backend puts in a MoonPay sell link: externalTransactionId (our
// id for the order) and baseCurrencyCode (the coin sold).
const sellLinkParam = (url, name) => {
  const match =
    typeof url === 'string' && url.match(new RegExp(`[?&]${name}=([^&#]+)`));
  return match ? decodeURIComponent(match[1]) : null;
};

const getUrl = async (payload, thunkAPI) => {
  const dispatch = thunkAPI.dispatch;
  try {
    activeDetailsLookup = null;
    dispatch(clearTransferAndRequestDetails());
    const resp = await getSellCryptoUrl(payload);
    dispatch(
      setRequestDetails({
        externalTransactionId: sellLinkParam(
          resp?.data,
          'externalTransactionId',
        ),
        currencyCode: sellLinkParam(resp?.data, 'baseCurrencyCode'),
      }),
    );
    return resp?.data;
  } catch (e) {
    console.error('Error in getSellCryptoUrl', e);
    dispatch(setSellCryptoError(e?.message));
  }
};

export const debounceInternalSellCryptoQuote = debounce(
  internalSellCryptoQuote,
  800,
);

export const initiateSellCryptoTransfer = createAsyncThunk(
  'sellCrypto/initiateSellCryptoTransfer',
  initiateTransfer,
);

export const fetchSellCryptoPaymentDetails = createAsyncThunk(
  'sellCrypto/fetchSellCryptoPaymentDetails',
  getPaymentDetails,
);

export const fetchSellCryptoQuote = createAsyncThunk(
  'sellCrypto/fetchSellCryptoQuote',
  internalSellCryptoQuote,
);

export const fetchSellCryptoUrl = createAsyncThunk(
  'sellCrypto/fetchSellCryptoUrl',
  getUrl,
);

export const debounceFetchSellCryptoQuote = createAsyncThunk(
  'sellCrypto/debounceFetchSellCryptoQuote',
  debounceInternalSellCryptoQuote,
);

export const sellCryptoSlice = createSlice({
  name: 'sellCrypto',
  initialState,
  reducers: {
    setSellCryptoLoading(state, {payload}) {
      state.loading = payload;
    },
    setSellCryptoData(state, {payload}) {
      state.providers = payload;
      state.loading = false;
      state.error = null;
    },
    setSellCryptoError(state, {payload}) {
      state.error = payload;
      state.loading = false;
    },
    // The form is empty, incomplete or new: no offer belongs to it.
    clearSellCryptoOffers(state) {
      state.providers = [];
      state.offersRequestId = null;
      state.loading = false;
      state.error = null;
    },
    clearTransferAndRequestDetails(state) {
      state.transferDetails = {...initialState.transferDetails};
      state.requestDetails = {...initialState.requestDetails};
    },
    setTransferDetails(state, {payload}) {
      state.transferDetails = payload;
    },
    setRequestDetails(state, {payload}) {
      // Without keys, in memory too: the live wallet and coin sign.
      state.requestDetails = sanitizeSellCrypto({
        requestDetails: {...state.requestDetails, ...payload},
      }).requestDetails;
    },
  },
  extraReducers: builder => {
    // Nothing of the coin, currency or amount before stays while an answer is
    // on its way, or when it fails.
    const startOffers = (state, {meta}) => {
      state.providers = [];
      state.offersRequestId = meta.requestId;
      state.loading = true;
      state.error = null;
    };
    builder
      .addCase(fetchSellCryptoQuote.pending, startOffers)
      .addCase(debounceFetchSellCryptoQuote.pending, startOffers);
  },
});

export const {
  setSellCryptoLoading,
  setSellCryptoData,
  setSellCryptoError,
  clearSellCryptoOffers,
  clearTransferAndRequestDetails,
  setTransferDetails,
  setRequestDetails,
} = sellCryptoSlice.actions;
