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
import BigNumber from 'bignumber.js';

const initialState = {
  providers: [],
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
    providerName: null,
    providerDisplayName: null,
    selectedFromAsset: null,
    selectedFromWallet: null,
  },
};

const internalSellCryptoQuote = async (payload, thunkAPI) => {
  const dispatch = thunkAPI.dispatch;
  try {
    dispatch(setSellCryptoLoading(true));
    dispatch(clearTransferAndRequestDetails());
    const resp = await getSellCryptoQuote(payload);
    const data = resp?.data;
    const providers = Array.isArray(data?.cryptoProviders)
      ? data?.cryptoProviders
      : [];
    dispatch(setSellCryptoData(providers));
  } catch (e) {
    console.error('Error in internalSellCryptoQuote', e);
    dispatch(setSellCryptoError(e?.message));
  } finally {
    dispatch(setSellCryptoLoading(false));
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
// it from the live wallet.
const resolveLiveSellContext = (state, requestDetails) => {
  const storedWallet = requestDetails?.selectedFromWallet;
  const storedAsset = requestDetails?.selectedFromAsset;
  const liveWallet = state.wallets?.allWallets?.find(
    wallet => wallet?.clientId && wallet.clientId === storedWallet?.clientId,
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

// A backend from before the MoonPay lookup answers this, and only this, for
// MoonPay. Any other failure (network, 5xx, rate limit) is not taken as it.
const isLookupMissingOnBackend = (error, providerName) =>
  error?.response?.status === 400 &&
  error?.response?.data?.message === `Invalid provider name: ${providerName}`;

const textOrNull = value =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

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

const detailsFromLink = link => ({
  depositAddress: link?.depositWalletAddress,
  depositAmount: link?.baseCurrencyAmount,
  memo: link?.depositWalletAddressTag || null,
});

/**
 * A MoonPay return link names the order and repeats its deposit details. The
 * details used are the backend's (from MoonPay's signed webhook); a link that
 * says otherwise is refused. A backend without the lookup keeps the link's
 * details, as before.
 */
const getMoonPayReturnDetails = async (link, requestDetails) => {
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
      if (isLookupMissingOnBackend(e, MOONPAY)) {
        return detailsFromLink(link);
      }
      // A refusal from the backend (another wallet's order, one that no
      // longer takes a deposit) is shown as it is.
      const refusal =
        e?.response?.status === 400 && textOrNull(e?.response?.data?.message);
      throw new Error(
        refusal
          ? `${refusal.replace(/\.?$/, '.')} Nothing was sent.`
          : SELL_DETAILS_FAILED_MESSAGE,
      );
    }
    if (order?.ready === false) {
      if (attempt >= SELL_DETAILS_ATTEMPTS) {
        throw new Error(SELL_DETAILS_NOT_READY_MESSAGE);
      }
      await wait(SELL_DETAILS_RETRY_MS);
      continue;
    }
    if (!textOrNull(order?.depositAddress) || !order?.amount) {
      throw new Error(SELL_DETAILS_FAILED_MESSAGE);
    }
    if (!linkMatchesOrder(link, order)) {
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
  const resp = await getSellCryptoPaymentDetails({
    requestId: requestDetails?.requestId,
    providerName: requestDetails?.providerName,
  });
  return {
    depositAddress: resp?.data?.depositAddress,
    depositAmount: resp?.data?.amount,
    memo: resp?.data?.memo || null,
  };
};

/**
 * Fills transferDetails for the sale the user just finished on the provider's
 * page. `link` is the return link's query for a MoonPay return (it names a
 * transactionId), otherwise undefined. Resolves {ok, error}; nothing is filled
 * in when ok is false.
 */
const getPaymentDetails = async (link, thunkAPI) => {
  const dispatch = thunkAPI.dispatch;
  const currentState = thunkAPI.getState();
  const requestDetails = currentState.sellCrypto.requestDetails;
  try {
    dispatch(setSellCryptoError(null));
    dispatch(setSellCryptoLoading(true));
    const details = link?.transactionId
      ? await getMoonPayReturnDetails(link, requestDetails)
      : await getBackendDetails(requestDetails);
    dispatch(setTransferDetails(details));
    return {ok: true};
  } catch (e) {
    console.error('Error in getPaymentDetails', e?.message);
    dispatch(setTransferDetails({...initialState.transferDetails}));
    dispatch(setSellCryptoError(e?.message));
    return {ok: false, error: e?.message};
  } finally {
    dispatch(setSellCryptoLoading(false));
  }
};

// The id our backend puts in a MoonPay sell link (externalTransactionId).
const externalTransactionIdOf = url => {
  const match =
    typeof url === 'string' && url.match(/[?&]externalTransactionId=([^&#]+)/);
  return match ? decodeURIComponent(match[1]) : null;
};

const getUrl = async (payload, thunkAPI) => {
  const dispatch = thunkAPI.dispatch;
  try {
    dispatch(clearTransferAndRequestDetails());
    const resp = await getSellCryptoUrl(payload);
    dispatch(
      setRequestDetails({
        externalTransactionId: externalTransactionIdOf(resp?.data),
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
    clearTransferAndRequestDetails(state) {
      state.transferDetails = {...initialState.transferDetails};
      state.requestDetails = {...initialState.requestDetails};
    },
    setTransferDetails(state, {payload}) {
      state.transferDetails = payload;
    },
    setRequestDetails(state, {payload}) {
      state.requestDetails = {
        ...state.requestDetails,
        ...payload,
      };
    },
  },
});

export const {
  setSellCryptoLoading,
  setSellCryptoData,
  setSellCryptoError,
  clearTransferAndRequestDetails,
  setTransferDetails,
  setRequestDetails,
} = sellCryptoSlice.actions;
