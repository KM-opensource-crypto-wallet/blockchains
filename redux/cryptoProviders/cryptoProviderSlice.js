import {createAsyncThunk, createSlice} from '@reduxjs/toolkit';
import {
  getBuyCryptoQuote,
  getiOSBuyCryptoCountries,
} from 'dok-wallet-blockchain-networks/service/dokApi';
import {
  debounce,
  formatExchangeArray,
  isValidObject,
} from 'dok-wallet-blockchain-networks/helper';
import {getSelectedCountry} from 'dok-wallet-blockchain-networks/redux/cryptoProviders/cryptoProvidersSelectors';
import {CHAIN_CONFIG} from 'dok-wallet-blockchain-networks/config/config';

const initialState = {
  // The providers of the country. They also decide whether the buy page is
  // offered at all, so the offers for a coin are kept apart.
  providers: [],
  // null: none asked for yet, the page lists the providers.
  offers: null,
  offersRequestId: null,
  sellCryptoProviders: [],
  tutorial_videos: [],
  shownOTC: false,
  loading: false,
  error: null,
  country: 'US',
  fetchProvider: true,
  // The user's own request for the providers of a country, while it runs.
  countryRequestId: null,
  areProvidersLoaded: false,
  messageAllowUrls: [],
  // May this app be used? The text is shown instead of the app.
  disableMessage: '',
  // The text asks for an update, a newer version may go on.
  isUpdateRequired: false,
  // The app version these two were sent to.
  statusAppVersion: null,
  // The newest versions: of the app on our site, and in the store.
  android_latest_version: '',
  storeVersion: '',
  google_analytics_key: '',
  exchangeProviders: '',
  bitcoin_fee_multiplier: {...CHAIN_CONFIG.bitcoin.fee_multiplier},
  litecoin_fee_multiplier: {...CHAIN_CONFIG.litecoin.fee_multiplier},
  dogecoin_fee_multiplier: {...CHAIN_CONFIG.dogecoin.fee_multiplier},
  bitcoin_cash_fee_multiplier: {...CHAIN_CONFIG.bitcoin_cash.fee_multiplier},
  zcash_fee_multiplier: {...CHAIN_CONFIG.zcash.fee_multiplier},
  additional_l1_fee_percentages: Object.fromEntries(
    Object.entries(CHAIN_CONFIG)
      .filter(([, chainConfig]) => chainConfig.additional_l1_fee_percentage)
      .map(([chain_name, chainConfig]) => [
        chain_name,
        chainConfig.additional_l1_fee_percentage,
      ]),
  ),
};

const toVersion = value => (typeof value === 'string' ? value : '');

/**
 * The settings of the brand, and the providers of a country.
 * `isBackground`: the app asks by itself, not the user who picked a country.
 */
export const fetchSupportedBuyCryptoCurrency = createAsyncThunk(
  'cryptoProvider/fetchSupportedBuyCryptoCurrency',
  async (payload, thunkAPI) => {
    const currentState = thunkAPI.getState();
    const country = payload?.country || getSelectedCountry(currentState);
    const fromDevice = payload?.fromDevice;
    const appVersion = payload?.appVersion;
    const resp = await getiOSBuyCryptoCountries({
      country,
      fromDevice,
      appVersion,
    });
    const data = resp?.data;
    // Not "nothing is disabled": the last known answer stays.
    if (!isValidObject(data)) {
      throw new Error('The server sent no settings');
    }
    return {
      providers: Array.isArray(data?.cryptoProviders)
        ? data?.cryptoProviders
        : [],
      sellCryptoProviders: Array.isArray(data?.sellCryptoProviders)
        ? data?.sellCryptoProviders
        : [],
      shownOTC: !!data?.shownOtc,
      messageAllowUrls: Array.isArray(data?.messageAllowUrls)
        ? data?.messageAllowUrls
        : [],
      disableMessage: data?.disableMessage,
      isUpdateRequired: data?.update_required === true,
      google_analytics_key: data?.google_analytics_key,
      exchangeProviders: data?.exchangeProviders,
      bitcoin_fee_multiplier: data?.bitcoin_fee_multiplier || {},
      litecoin_fee_multiplier: data?.litecoin_fee_multiplier || {},
      dogecoin_fee_multiplier: data?.dogecoin_fee_multiplier || {},
      bitcoin_cash_fee_multiplier: data?.bitcoin_cash_fee_multiplier || {},
      zcash_fee_multiplier: data?.zcash_fee_multiplier || {},
      additional_l1_fee_percentages: data?.additional_l1_fee_percentages || {},
      is_max_wallet_limit_reached: data?.is_max_wallet_limit_reached || false,
      android_latest_version: toVersion(data?.android_latest_version),
      tutorial_videos: Array.isArray(data?.tutorial_videos)
        ? data?.tutorial_videos
        : [],
    };
  },
);

const internalBuyCryptoQoute = async (payload, thunkAPI) => {
  const dispatch = thunkAPI.dispatch;
  // The form can have changed meanwhile (also while the debounce waited).
  const isLatest = () =>
    thunkAPI.getState().cryptoProvider?.offersRequestId === thunkAPI.requestId;
  if (!isLatest()) {
    return;
  }
  try {
    const resp = await getBuyCryptoQuote(payload);
    if (!isLatest()) {
      return;
    }
    const data = resp?.data;
    const providers = Array.isArray(data?.cryptoProviders)
      ? data?.cryptoProviders
      : [];
    dispatch(setBuyCryptoOffers(providers));
  } catch (e) {
    console.error('Error in getBuyQuote', e);
    if (isLatest()) {
      dispatch(setCryptoProviderError(e?.message));
    }
  }
};

export const debounuceInternalBuyCryptoQoute = debounce(
  internalBuyCryptoQoute,
  800,
);

export const fetchBuyCryptoQuote = createAsyncThunk(
  'cryptoProvider/fetchBuyCryptoQuote',
  internalBuyCryptoQoute,
);

export const debounceFetchBuyCryptoQuote = createAsyncThunk(
  'cryptoProvider/debounceFetchBuyCryptoQuote',
  debounuceInternalBuyCryptoQoute,
);

export const cryptoProviderSlice = createSlice({
  name: 'cryptoProvider',
  initialState,
  reducers: {
    setCryptoProviderLoading(state, {payload}) {
      state.loading = payload;
    },
    setBuyCryptoOffers(state, {payload}) {
      state.offers = payload;
      state.loading = false;
      state.error = null;
    },
    setCryptoProviderError(state, {payload}) {
      state.error = payload;
      state.loading = false;
    },
    // The form is incomplete: no offer belongs to it. `isNew`: the page was
    // opened again and lists the providers.
    clearBuyCryptoOffers(state, {payload}) {
      state.offers = payload?.isNew ? null : [];
      state.offersRequestId = null;
      state.loading = false;
      state.error = null;
    },
    setCountry(state, {payload}) {
      state.country = payload;
    },
    setStoreVersion(state, {payload}) {
      state.storeVersion = toVersion(payload);
    },
  },
  extraReducers: builder => {
    // Nothing of the coin, currency or amount before stays while an answer is
    // on its way, or when it fails.
    const startOffers = (state, {meta}) => {
      state.offers = [];
      state.offersRequestId = meta.requestId;
      state.loading = true;
      state.error = null;
    };
    builder
      .addCase(fetchBuyCryptoQuote.pending, startOffers)
      .addCase(debounceFetchBuyCryptoQuote.pending, startOffers);
    // The button of the country page waits for its own request, not for one the
    // app makes meanwhile.
    const endCountryRequest = (state, {meta}) => {
      if (state.countryRequestId === meta.requestId) {
        state.countryRequestId = null;
      }
      state.fetchProvider = !!state.countryRequestId;
    };
    builder.addCase(
      fetchSupportedBuyCryptoCurrency.pending,
      (state, {meta}) => {
        if (!meta.arg?.isBackground) {
          state.countryRequestId = meta.requestId;
          state.fetchProvider = true;
        }
      },
    );
    builder.addCase(
      fetchSupportedBuyCryptoCurrency.fulfilled,
      (state, action) => {
        const {payload, meta} = action;
        endCountryRequest(state, action);
        state.disableMessage = payload?.disableMessage?.toString() || '';
        state.isUpdateRequired = payload?.isUpdateRequired;
        state.statusAppVersion = meta.arg?.appVersion ?? null;
        state.android_latest_version = payload?.android_latest_version;
        // Asked for again only to learn the status above: the rest belongs to
        // the country, and the user can have picked another one meanwhile.
        if (meta.arg?.isBackground && state.areProvidersLoaded) {
          return;
        }
        state.areProvidersLoaded = true;
        state.providers = payload?.providers;
        state.sellCryptoProviders = payload?.sellCryptoProviders;
        state.shownOTC = payload?.shownOTC;
        state.messageAllowUrls = payload?.messageAllowUrls;
        state.google_analytics_key = payload?.google_analytics_key?.toString();
        state.bitcoin_fee_multiplier = {
          ...state.bitcoin_fee_multiplier,
          ...payload?.bitcoin_fee_multiplier,
        };
        state.litecoin_fee_multiplier = {
          ...state.litecoin_fee_multiplier,
          ...payload?.litecoin_fee_multiplier,
        };
        state.dogecoin_fee_multiplier = {
          ...state.dogecoin_fee_multiplier,
          ...payload?.dogecoin_fee_multiplier,
        };
        state.bitcoin_cash_fee_multiplier = {
          ...state.bitcoin_cash_fee_multiplier,
          ...payload?.bitcoin_cash_fee_multiplier,
        };
        state.zcash_fee_multiplier = {
          ...state.zcash_fee_multiplier,
          ...payload?.zcash_fee_multiplier,
        };
        state.additional_l1_fee_percentages = {
          ...state.additional_l1_fee_percentages,
          ...payload?.additional_l1_fee_percentages,
        };
        state.exchangeProviders = formatExchangeArray(
          payload?.exchangeProviders,
        );
        state.is_max_wallet_limit_reached =
          payload?.is_max_wallet_limit_reached;
        state.tutorial_videos = Array.isArray(payload?.tutorial_videos)
          ? payload?.tutorial_videos
          : [];
      },
    );
    builder.addCase(
      fetchSupportedBuyCryptoCurrency.rejected,
      (state, action) => {
        if (!action.meta.arg?.isBackground) {
          state.error = action.payload;
        }
        endCountryRequest(state, action);
      },
    );
  },
});

export const {
  setCryptoProviderLoading,
  setBuyCryptoOffers,
  clearBuyCryptoOffers,
  setCryptoProviderError,
  setCountry,
  setStoreVersion,
} = cryptoProviderSlice.actions;
