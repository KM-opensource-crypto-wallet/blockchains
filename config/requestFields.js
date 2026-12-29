import {SECRET_FIELD_NAMES} from 'dok-wallet-blockchain-networks/redux/wallets/secretFieldNames';

/*
 * What may be sent to our server, call by call. config/dokApi.js applies these
 * lists to every call, before the phone signs the request. A new call needs a
 * list here, else it is refused.
 *
 *  - `required`, `optional`: the fields the server reads, each one plain value
 *    or a list of plain values. An object in such a field is not sent.
 *  - `inside`: the fields of an object, or of each object in a list.
 *  - `asReceived`: goes back as our server gave it (the quote of a provider).
 *  - `isOrder`: money follows. The order stops when a required field is
 *    missing, and also when it holds a field that is not listed: dropping a
 *    payment tag in silence would lose the coins.
 *
 * Everything else is left out, and only its name is logged. Never list a field
 * that can hold a key, a phrase or a code.
 */

const COIN = {required: ['symbol', 'chain_name']};
// The server refuses a sale of a token that only shares the symbol.
const SOLD_COIN = {...COIN, optional: ['contractAddress']};
const ADDRESS_ITEMS = {required: ['address']};
const COINS_TO_SPEND = {
  required: ['txid', 'vout'],
  optional: ['value', 'fromAddress'],
};
const LIST_PAGE = ['orderBy', 'order', 'page', 'limit', 'search'];

const SWAP = {
  required: [
    'coinFrom',
    'coinTo',
    'fromChainName',
    'toChainName',
    'amount',
    'fromAddress',
    'withdrawalAddress',
  ],
  optional: [
    'fromContractAddress',
    'toContractAddress',
    'fromDecimals',
    'toDecimals',
    'fromAddresses',
    'slippage',
    'supportsBtcMemo',
  ],
};

const QUOTE = {
  required: ['crypto_payload'],
  optional: ['country_code', 'from_device', 'is_sandbox'],
};
const QUOTE_COIN = ['fiatCurrency', 'amount', 'chain_name', 'symbol'];

export const REQUEST_FIELDS = {
  'POST /register': {
    required: ['walletIds', 'clientId'],
    optional: [
      'masterClientId',
      'merchantId',
      'is_create_wallet',
      'is_imported',
      'is_app',
    ],
  },
  'POST /list-crypto': {optional: [...LIST_PAGE, 'status', 'type']},
  'POST /list-crypto-group': {optional: LIST_PAGE},
  'POST /list-staking': {
    optional: ['payload'],
    inside: {payload: {optional: ['chain_name']}},
  },
  'POST /get-news-key': {required: ['key']},
  'POST /get-white-label': {required: ['domain']},
  'POST /get-rpc-url': {optional: ['is_sandbox']},
  'POST /rpc/session': {},
  'POST /get-ios-buy-crypto-country': {
    optional: ['country_code', 'from_device', 'app_version', 'is_sandbox'],
  },
  'POST /sign-url': {required: ['type', 'url']},
  'POST /add-otc': {
    required: [
      'type',
      'fullName',
      'email',
      'address1',
      'city',
      'postCode',
      'country',
      'chain',
      'asset',
      'amount',
      'walletAddress',
      'fundSource',
    ],
    optional: ['address2'],
  },

  // Buying and selling.
  'POST /get-buy-crypto-quote': {
    ...QUOTE,
    inside: {
      crypto_payload: {
        required: QUOTE_COIN,
        optional: ['payment_method', 'type', 'walletAddress'],
      },
    },
  },
  'POST /get-sell-crypto-quote': {
    ...QUOTE,
    inside: {
      crypto_payload: {
        required: QUOTE_COIN,
        optional: ['contractAddress'],
      },
    },
  },
  'POST /get-buy-crypto-url': {
    isOrder: true,
    required: ['provider_name', 'selectedCoin', 'amount', 'fiatCurrency'],
    optional: [
      'toAmount',
      'payment_method',
      'appVersion',
      'is_sandbox',
      'extraData',
    ],
    inside: {
      selectedCoin: {
        required: [...COIN.required, 'walletAddress'],
        optional: ['type'],
      },
    },
    asReceived: ['extraData'],
  },
  'POST /get-sell-crypto-url': {
    isOrder: true,
    required: ['providerName', 'selectedCoin', 'amount', 'fiatCurrency'],
    optional: ['quoteId', 'return_host', 'is_sandbox'],
    inside: {selectedCoin: SOLD_COIN},
  },
  // Our server signs these fields for Paybis, so they go out as they are.
  'POST /get-sell-crypto-payment-details': {
    required: ['providerName'],
    optional: [
      'requestId',
      'selectedCoin',
      'transactionId',
      'externalTransactionId',
      'is_sandbox',
    ],
    inside: {selectedCoin: SOLD_COIN},
  },

  // Swaps.
  'POST /exchange-quote': {
    ...SWAP,
    optional: [...SWAP.optional, 'isFetchMinimum'],
  },
  'POST /create-exchange': {
    isOrder: true,
    required: [...SWAP.required, 'refundAddress', 'providerName'],
    optional: [...SWAP.optional, 'extraData', 'walletClientId'],
    asReceived: ['extraData'],
  },
  'GET /exchange-transactions': {
    required: ['walletClientId'],
    optional: ['page', 'limit', 'status'],
  },
  'GET /exchange-transactions/:id': {required: ['walletClientId']},
  'PATCH /exchange-transactions/:id': {
    required: ['walletClientId'],
    optional: ['from_tx_hash', 'status'],
  },

  // Transaction notifications.
  'POST /notification-subscriptions': {
    required: ['userId', 'walletId', 'oneSignalPlayerId', 'wallet', 'coin'],
    optional: ['direction', 'minAmount'],
    inside: {
      coin: {
        required: COIN.required,
        optional: [
          'chain_display_name',
          'isNative',
          'decimal',
          'contractAddress',
        ],
      },
    },
  },
  'PATCH /notification-subscriptions/:id': {
    required: ['userId'],
    optional: ['newUserId', 'direction', 'minAmount', 'oneSignalPlayerId'],
  },
  'DELETE /notification-subscriptions/:id': {optional: ['userId']},
  'DELETE /notification-subscriptions': {optional: ['userId', 'walletId']},
  'GET /notification-subscriptions/:id': {},

  // Bitcoin-type networks: addresses only, paths and keys stay in the app.
  'POST /get-blockchair-api': {
    required: ['type'],
    optional: ['is_sandbox', 'derive_addresses', 'transaction_data'],
    inside: {derive_addresses: ADDRESS_ITEMS, transaction_data: COINS_TO_SPEND},
  },
  'POST /get-all-blockchair-api': {
    required: ['type', 'chain'],
    optional: [
      'address',
      'derive_addresses',
      'transactionData',
      'transactionId',
      'txHex',
      'isNew',
    ],
    inside: {transactionData: COINS_TO_SPEND},
  },

  // Support chat of the web app.
  'GET /support-chat': {required: ['v'], optional: ['path']},
  'POST /support-chat': {
    required: ['v', 'type'],
    optional: ['entryId', 'message', 'history'],
  },
};

// The web app's own Bitcoin route (/api/bitcoin), by Electrum operation.
export const ELECTRUM_FIELDS = {
  balances: {inside: {derive_addresses: ADDRESS_ITEMS}},
  utxo: {inside: {derive_addresses: ADDRESS_ITEMS}},
  txdetails: {inside: {transaction_data: COINS_TO_SPEND}},
  transactions: {optional: ['address', 'derive_addresses']},
  transaction: {
    required: ['transactionId'],
    optional: ['address', 'derive_addresses'],
  },
  addressusage: {required: ['addresses']},
  broadcast: {required: ['txHex']},
  feerate: {optional: ['blocks']},
};

const isObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isPlain = value =>
  Array.isArray(value)
    ? value.every(item => item === null || typeof item !== 'object')
    : value === null || typeof value !== 'object';

// A number object writes itself as text, as in JSON.
const asJson = value =>
  typeof value?.toJSON === 'function' ? value.toJSON() : value;

const withoutSecrets = (value, at, left) => {
  if (Array.isArray(value)) {
    return value.map(item => withoutSecrets(item, at, left));
  }
  if (!isObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, inner]) => {
      if (SECRET_FIELD_NAMES.includes(name)) {
        left.add(`${at}.${name}`);
        return [];
      }
      return [[name, withoutSecrets(inner, at, left)]];
    }),
  );
};

const pickFields = (rule, data, left, prefix = '') => {
  const listed = [...(rule.required || []), ...(rule.optional || [])];
  const out = {};
  // In the order of the request: one provider's signature depends on it.
  Object.keys(data).forEach(name => {
    const value = asJson(data[name]);
    const at = `${prefix}${name}`;
    const inner = rule.inside?.[name];
    if (rule.asReceived?.includes(name)) {
      out[name] = withoutSecrets(value, at, left);
    } else if (inner && Array.isArray(value)) {
      out[name] = value
        .filter(isObject)
        .map(item => pickFields(inner, item, left, `${at}.`));
    } else if (inner && isObject(value)) {
      out[name] = pickFields(inner, value, left, `${at}.`);
    } else if (listed.includes(name) && isPlain(value)) {
      out[name] = value;
    } else if (value !== undefined && value !== null) {
      left.add(at);
    }
  });
  return out;
};

const isMissing = value =>
  value === undefined ||
  value === null ||
  (typeof value === 'string' && !value.trim());

const findMissing = (rule, data) =>
  (rule.required || []).find(name => isMissing(data?.[name])) ||
  Object.entries(rule.inside || {})
    .map(([name, inner]) => findMissing(inner, data?.[name]))
    .find(Boolean);

const ORDER_WORDS = {
  amount: 'the amount',
  walletAddress: 'the address that gets the coins',
  withdrawalAddress: 'the address that gets the coins',
  refundAddress: 'your address for a refund',
  fromAddress: 'your own address',
  fiatCurrency: 'the currency',
  providerName: 'the provider',
  provider_name: 'the provider',
};

const stoppedOrder = (why, extra) =>
  Object.assign(
    new Error(`The order was not started, because ${why}. Nothing was paid.`),
    {isOrderStopped: true, ...extra},
  );

/**
 * @param rule an entry of the lists above
 * @returns {{data: object, left: string[]}} what may be sent, and the names of
 *   the fields that were left out. An order that is not complete throws.
 */
export const pickListedFields = (rule, data) => {
  const left = new Set();
  const picked = isObject(data) ? pickFields(rule, data, left) : undefined;
  if (rule.isOrder) {
    const missing = findMissing(rule, picked);
    if (missing) {
      throw stoppedOrder(`${ORDER_WORDS[missing] || 'the coin'} is missing`, {
        field: missing,
      });
    }
    if (left.size) {
      throw stoppedOrder('it holds a detail that cannot be sent', {
        field: [...left].join(', '),
      });
    }
  }
  return {data: picked, left: [...left]};
};

/** @returns [name of the call, its list]; throws for a call without one. */
export const getRequestRule = (method, url) => {
  const exact = `${method} ${url}`;
  const call = REQUEST_FIELDS[exact]
    ? exact
    : exact.replace(/\/[^/]+$/, '/:id');
  const rule = REQUEST_FIELDS[call];
  if (!rule) {
    throw new Error(`No list of request fields for ${exact}`);
  }
  return [call, rule];
};
