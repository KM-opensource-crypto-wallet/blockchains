import {DokApi} from 'dok-wallet-blockchain-networks/config/dokApi';
import {
  sanitizeCatalogCoin,
  sanitizeCatalogCoins,
  sanitizeCatalogGroup,
  sanitizeCatalogResponse,
} from 'dok-wallet-blockchain-networks/helper/catalogCoin';
import {v4} from 'uuid';
import {IS_SANDBOX, isWeb} from 'dok-wallet-blockchain-networks/config/config';
import {generateSHA256ForCoins} from 'utils/common';
import {getAIDFromLocalStorage} from 'utils/localStorageData';
import {isEVMChain} from 'dok-wallet-blockchain-networks/helper';
import {describeApiError} from 'dok-wallet-blockchain-networks/helper/apiError';

export const addOTC = async payload => {
  try {
    const resp = await DokApi.post('/add-otc', payload);
    return {status: resp?.status, data: resp?.data};
  } catch (e) {
    console.error('Error in add OTP', describeApiError(e));
    const {status, data} = e?.response ?? {};
    return {
      status,
      // The server says which field it does not take (400).
      error:
        status === 400 && typeof data?.message === 'string' && data.message
          ? data.message
          : 'Your request could not be sent. Check your connection and try again.',
    };
  }
};

export const registerUserAPI = async payload => {
  try {
    const sshData = await generateSHA256ForCoins(payload.coins, isEVMChain);
    const finalPayload = {
      walletIds: sshData,
      clientId: payload?.clientId || v4(),
    };
    if (payload?.masterClientId) {
      finalPayload.masterClientId = payload?.masterClientId;
    }
    const aid = getAIDFromLocalStorage();
    if (aid) {
      finalPayload.merchantId = aid;
    }
    if (payload?.is_create_wallet) {
      finalPayload.is_create_wallet = true;
    }
    if (payload?.is_imported) {
      finalPayload.is_imported = true;
    }
    if (!isWeb) {
      finalPayload.is_app = true;
    }
    const resp = await DokApi.post('/register', finalPayload);
    return {status: resp?.status, data: resp?.data};
  } catch (e) {
    console.error('Error in register user API', describeApiError(e));
  }
};

export const fetchCurrenciesAPI = async ({
  limit,
  page,
  order,
  orderBy,
  status,
  search,
  ignoreLimit,
}) => {
  try {
    const payload = {
      orderBy: orderBy || 'order',
      order: order || 1,
      page: page || 1,
    };
    if (!ignoreLimit) {
      payload.limit = limit || 20;
    }
    if (
      status !== undefined &&
      status !== null &&
      typeof status === 'boolean'
    ) {
      payload.status = status;
    }
    if (search) {
      payload.search = search;
    }
    const resp = await DokApi.post('/list-crypto', payload);
    // Entries only describe coins; anything else in them is dropped here.
    return {
      status: resp?.status,
      data: sanitizeCatalogResponse(resp?.data, sanitizeCatalogCoin),
    };
  } catch (e) {
    console.error('Error in listCurrencyAPI', describeApiError(e));
    throw e;
  }
};

export const fetchCoinGroupAPI = async ({
  limit,
  page,
  order,
  orderBy,
  status,
  search,
}) => {
  try {
    const payload = {
      limit: limit || 20,
      orderBy: orderBy || 'order',
      order: order || 1,
      page: page || 1,
    };
    if (search) {
      payload.search = search;
    }
    const resp = await DokApi.post('/list-crypto-group', payload);
    return {
      status: resp?.status,
      data: sanitizeCatalogResponse(resp?.data, sanitizeCatalogGroup),
    };
  } catch (e) {
    console.error('Error in fetchCoinGroupAPI', describeApiError(e));
    throw e;
  }
};

export const fetchCoinByChainAPI = async ({
  limit,
  page,
  order,
  orderBy,
  chain_name,
}) => {
  try {
    const search = chain_name?.split('_')[0];
    const payload = {
      limit: limit || 20,
      orderBy: orderBy || 'order',
      order: order || 1,
      page: page || 1,
      type: 'coin',
    };
    if (search) {
      payload.search = search;
    }
    const resp = await DokApi.post('/list-crypto', payload);
    const data = sanitizeCatalogCoins(resp?.data?.data);
    const foundCoin = data.find(
      item => item.chain_name === chain_name && item?.type === 'coin',
    );
    return foundCoin || null;
  } catch (e) {
    console.error('Error in fetchCoinByChainAPI', describeApiError(e));
    throw e;
  }
};

export const signMoonPayUrl = async ({url}) => {
  try {
    const payload = {
      type: IS_SANDBOX ? 'SANDBOX' : 'LIVE',
      url,
    };
    const resp = await DokApi.post('/sign-url', payload);
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in signMoonpayUrl', describeApiError(e));
    throw e;
  }
};

export const getNewsAPI = async key => {
  try {
    const resp = await DokApi.post('/get-news-key', {key});
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in getNewsAPI', describeApiError(e));
    throw e;
  }
};

export const getStakingByChain = async payload => {
  try {
    const resp = await DokApi.post('/list-staking', {payload});
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in getStakingByChain', describeApiError(e));
    throw e;
  }
};

export const getiOSBuyCryptoCountries = async payload => {
  try {
    const resp = await DokApi.post('/get-ios-buy-crypto-country', {
      country_code: payload?.country,
      from_device: payload?.fromDevice,
      // Without it the server takes a phone app for an old one, which it can
      // tell to update.
      app_version: payload?.appVersion,
      is_sandbox: IS_SANDBOX,
    });
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in getiOSBuyCryptoCountries', describeApiError(e));
    throw e;
  }
};

export const fetchRpcUrls = async countryCode => {
  try {
    const resp = await DokApi.post('/get-rpc-url', {is_sandbox: IS_SANDBOX});
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in fetchRpcUrls', describeApiError(e));
    throw e;
  }
};

export const fetchRpcSession = async () => {
  const resp = await DokApi.post('/rpc/session');
  return resp?.data;
};

export const getBuyCryptoQuote = async payload => {
  try {
    const resp = await DokApi.post('/get-buy-crypto-quote', {
      country_code: payload?.currentCountry,
      from_device: payload?.fromDevice,
      is_sandbox: IS_SANDBOX,
      crypto_payload: {...payload},
    });
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in get Buy Crypto Quote', describeApiError(e));
    throw e;
  }
};

export const getSellCryptoQuote = async payload => {
  try {
    const resp = await DokApi.post('/get-sell-crypto-quote', {
      country_code: payload?.currentCountry,
      from_device: payload?.fromDevice,
      is_sandbox: IS_SANDBOX,
      crypto_payload: {...payload},
    });
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in get Sell Crypto Quote', describeApiError(e));
    throw e;
  }
};

export const getBuyCryptoUrl = async payload => {
  try {
    const resp = await DokApi.post('/get-buy-crypto-url', {
      is_sandbox: IS_SANDBOX,
      ...payload,
    });
    return {
      status: resp?.status,
      data: resp?.data?.data,
      // The delivery address the backend gave the provider, when it says so
      // (for links that carry no address). Checked before the link opens.
      deliveryAddress: resp?.data?.delivery_address,
    };
  } catch (e) {
    console.error('Error in get Buy Crypto Url', describeApiError(e));
    throw e;
  }
};

export const getSellCryptoUrl = async payload => {
  try {
    const resp = await DokApi.post('/get-sell-crypto-url', {
      is_sandbox: IS_SANDBOX,
      ...payload,
    });
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in get Sell Crypto Url', describeApiError(e));
    throw e;
  }
};

export const getSellCryptoPaymentDetails = async payload => {
  try {
    const resp = await DokApi.post('/get-sell-crypto-payment-details', {
      is_sandbox: IS_SANDBOX,
      ...payload,
    });
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in get Sell Crypto Url', describeApiError(e));
    throw e;
  }
};

export const fetchBitcoinBalances = async payload => {
  try {
    // Strip privateKey before sending to backend; keep a map to restore after
    const privateKeyMap = {};
    const sanitizedDeriveAddresses = Array.isArray(payload?.derive_addresses)
      ? payload.derive_addresses.map(item => {
          if (item?.privateKey) {
            privateKeyMap[item.address] = item.privateKey;
            const {privateKey, ...rest} = item;
            return rest;
          }
          return item;
        })
      : payload?.derive_addresses;
    const resp = await DokApi.post('/get-blockchair-api', {
      is_sandbox: IS_SANDBOX,
      type: 'get_bitcoin_balances',
      ...payload,
      derive_addresses: sanitizedDeriveAddresses,
    });

    // Restore privateKey to matching items in the response
    const data = resp?.data?.data;
    const deriveAddresses = data?.deriveAddresses;
    const hydratedDeriveAddresses = Array.isArray(deriveAddresses)
      ? deriveAddresses.map(item => {
          const pk = privateKeyMap[item?.address];
          return pk ? {...item, privateKey: pk} : item;
        })
      : deriveAddresses;
    return {
      status: resp?.status,
      data: data ? {...data, deriveAddresses: hydratedDeriveAddresses} : data,
    };
  } catch (e) {
    console.error('Error in fetchBitcoinBalances', describeApiError(e));
    throw e;
  }
};

const withoutPrivateKey = item => {
  if (!item || typeof item !== 'object') {
    return item;
  }
  const {privateKey, ...rest} = item;
  return rest;
};

export const fetchBitcoinUTXO = async payload => {
  try {
    // The backend only needs the addresses, and callers already hold the keys
    // for the UTXOs it returns, so none are sent.
    const resp = await DokApi.post('/get-blockchair-api', {
      is_sandbox: IS_SANDBOX,
      type: 'get_bitcoin_utxos',
      ...payload,
      derive_addresses: Array.isArray(payload?.derive_addresses)
        ? payload.derive_addresses.map(withoutPrivateKey)
        : payload?.derive_addresses,
    });
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in fetchBitcoinUTXO', describeApiError(e));
    throw e;
  }
};

export const fetchBitcoinTransactionDetails = async payload => {
  try {
    // Keys stay on the device: strip them from the request and put them back
    // on the response by outpoint (txid:vout), which the backend echoes.
    // A defined but empty key is kept as such: buildUTXO tells "no key field"
    // apart from "empty key".
    const privateKeyByOutpoint = {};
    const transactionData = Array.isArray(payload?.transaction_data)
      ? payload.transaction_data.map(item => {
          if (item?.privateKey !== undefined) {
            privateKeyByOutpoint[`${item.txid}:${item.vout}`] = item.privateKey;
          }
          return withoutPrivateKey(item);
        })
      : payload?.transaction_data;
    const resp = await DokApi.post('/get-blockchair-api', {
      is_sandbox: IS_SANDBOX,
      type: 'get_transaction_details',
      ...payload,
      transaction_data: transactionData,
    });
    const data = resp?.data?.data;
    return {
      status: resp?.status,
      data: Array.isArray(data)
        ? data.map(item => {
            const privateKey =
              privateKeyByOutpoint[`${item?.txid}:${item?.vout}`];
            return privateKey !== undefined
              ? {...withoutPrivateKey(item), privateKey}
              : withoutPrivateKey(item);
          })
        : data,
    };
  } catch (e) {
    console.error(
      'Error in fetchBitcoinTransactionDetails',
      describeApiError(e),
    );
    throw e;
  }
};

export const getWhiteLabelInfo = async (domain, options) => {
  try {
    const resp = await DokApi.post('/get-white-label', {domain}, options);
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in getWhiteLabelInfo', describeApiError(e));
    throw e;
  }
};
export const getExchangeQuote = async payload => {
  try {
    const resp = await DokApi.post('/exchange-quote', payload);
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in get getExchangeQuote', describeApiError(e));
    throw e;
  }
};
export const createExchange = async payload => {
  try {
    const resp = await DokApi.post('/create-exchange', payload);
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in createExchange', describeApiError(e));
    throw e;
  }
};

export const getExchangeTransactions = async ({
  walletClientId,
  page,
  limit,
  status,
}) => {
  try {
    const params = {walletClientId, page, limit};
    if (status) {
      params.status = status;
    }
    const resp = await DokApi.get('/exchange-transactions', {params});
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in getExchangeTransactions', describeApiError(e));
    throw e;
  }
};

export const getExchangeTransactionById = async (id, walletClientId) => {
  try {
    const resp = await DokApi.get(`/exchange-transactions/${id}`, {
      params: {walletClientId},
    });
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in getExchangeTransactionById', describeApiError(e));
    throw e;
  }
};

export const reportExchangeTransactionHash = async (id, payload) => {
  try {
    const resp = await DokApi.patch(`/exchange-transactions/${id}`, payload);
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error(
      'Error in reportExchangeTransactionHash',
      describeApiError(e),
    );
    throw e;
  }
};

export const createSubscription = async payload => {
  try {
    const resp = await DokApi.post('/notification-subscriptions', payload);
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in createSubscription', describeApiError(e));
    throw e;
  }
};

export const updateSubscription = async (id, payload) => {
  try {
    const resp = await DokApi.patch(
      `/notification-subscriptions/${id}`,
      payload,
    );
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in updateSubscription', describeApiError(e));
    throw e;
  }
};

export const deleteSubscription = async (id, {userId} = {}) => {
  try {
    const resp = await DokApi.delete(`/notification-subscriptions/${id}`, {
      params: userId ? {userId} : {},
    });
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in deleteSubscription', describeApiError(e));
    throw e;
  }
};

/**
 * Bulk soft-delete of subscriptions by userId (the alerts' owner) and/or
 * walletId (wallet client id) in a single call. A 404 means the filter
 * matched nothing on an older backend - treated as "nothing to delete".
 */
export const deleteSubscriptionsBulk = async ({userId, walletId}) => {
  try {
    const params = {};
    if (userId) {
      params.userId = userId;
    }
    if (walletId) {
      params.walletId = walletId;
    }
    const resp = await DokApi.delete('/notification-subscriptions', {params});
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    if (e?.response?.status === 404) {
      return {status: 200, data: {deletedCount: 0}};
    }
    console.error('Error in deleteSubscriptionsBulk', describeApiError(e));
    throw e;
  }
};

export const getSubscriptionsByUser = async userId => {
  try {
    const resp = await DokApi.get(`/notification-subscriptions/${userId}`);
    return {status: resp?.status, data: resp?.data?.data};
  } catch (e) {
    console.error('Error in getSubscriptionsByUser', describeApiError(e));
    throw e;
  }
};

export const getAllBlockchairAPI = async payload => {
  try {
    const resp = await DokApi.post('/get-all-blockchair-api', payload, {
      timeout: 30000,
    });
    if (resp?.data?.data === undefined) {
      throw new Error('Inacaccureate response from getAllBlockchairAPI');
    }
    return resp?.data?.data;
  } catch (e) {
    console.error('Error in premium blockchair API', describeApiError(e));
    throw e;
  }
};
