/**
 * Only listed fields go to our server (config/requestFields.js). The real axios
 * instance is used; its adapter records what would leave the device.
 */
import fs from 'fs';
import path from 'path';
import {DokApi} from 'dok-wallet-blockchain-networks/config/dokApi';
import {
  ELECTRUM_FIELDS,
  REQUEST_FIELDS,
  pickListedFields,
} from 'dok-wallet-blockchain-networks/config/requestFields';
import {SECRET_FIELD_NAMES} from 'dok-wallet-blockchain-networks/redux/wallets/secretFieldNames';
import * as api from 'dok-wallet-blockchain-networks/service/dokApi';

jest.mock('uuid', () => ({v4: () => 'uuid'}));
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
  isWeb: false,
  config: {DOK_WALLET_BASE_URL: 'https://server.invalid'},
}));
jest.mock('utils/common', () => ({
  generateSHA256ForCoins: jest.fn(async () => ['id-1', 'id-2']),
}));
jest.mock('utils/localStorageData', () => ({
  getAIDFromLocalStorage: jest.fn(() => null),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  isEVMChain: jest.fn(),
}));

const KEY = 'THE-PRIVATE-KEY';
const PATH = "m/84'/0'/0'/0/0";

let sent;
let answer;
let warn;

beforeEach(() => {
  sent = [];
  answer = {};
  DokApi.defaults.adapter = async config => {
    sent.push({
      call: `${config.method.toUpperCase()} ${config.url}`,
      body: config.data === undefined ? undefined : JSON.parse(config.data),
      params: config.params,
      raw: `${config.url} ${config.data} ${JSON.stringify(config.params)}`,
    });
    return {status: 200, data: answer, headers: {}, config};
  };
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

const swapOrder = {
  coinFrom: 'ETH',
  coinTo: 'USDT',
  fromChainName: 'ethereum',
  toChainName: 'tron',
  fromContractAddress: undefined,
  toContractAddress: 'TContract',
  fromDecimals: 18,
  toDecimals: 6,
  fromAddress: '0xfrom',
  fromAddresses: undefined,
  withdrawalAddress: 'Treceiver',
  slippage: 0.5,
  supportsBtcMemo: true,
  amount: '1.5',
  refundAddress: '0xfrom',
  extraData: {quote: {steps: [{id: 1}]}, rate_id: 'r1'},
  providerName: 'relay',
  walletClientId: 'client-1',
};

const buyOrder = {
  provider_name: 'transak',
  selectedCoin: {
    symbol: 'BTC',
    chain_name: 'bitcoin',
    walletAddress: 'bc1qown',
    type: 'coin',
  },
  fiatCurrency: 'EUR',
  amount: '100',
  toAmount: 0.001,
  extraData: {amount: '100', toAmount: 0.001},
  payment_method: 'credit_card',
  appVersion: '1.2.3',
};

const sellOrder = {
  providerName: 'paybis',
  selectedCoin: {symbol: 'BTC', chain_name: 'bitcoin'},
  amount: 0.1,
  fiatCurrency: 'EUR',
  quoteId: 'q1',
  return_host: 'app.dokwallet.com',
};

describe('the lists', () => {
  const source = fs.readFileSync(path.join(__dirname, 'dokApi.js'), 'utf8');
  const calls = [
    ...source.matchAll(
      /DokApi\.(get|post|put|patch|delete|request)\(\s*(['`])([^'`]+)\2/g,
    ),
  ].map(
    ([, method, , url]) =>
      `${method.toUpperCase()} ${url.replace(/\$\{[^}]+\}/g, ':id')}`,
  );

  it('has one for every call of the service', () => {
    expect(calls.length).toBe(source.match(/DokApi\.[a-z]+\(/g).length);
    expect(calls.length).toBeGreaterThan(29);
    expect(calls.filter(call => !REQUEST_FIELDS[call])).toEqual([]);
  });

  it('names no field that can hold a key, a phrase or a code', () => {
    const namesOf = rule => [
      ...(rule.required || []),
      ...(rule.optional || []),
      ...Object.values(rule.inside || {}).flatMap(namesOf),
    ];
    const names = [
      ...Object.values(REQUEST_FIELDS),
      ...Object.values(ELECTRUM_FIELDS),
    ].flatMap(namesOf);
    expect(names.length).toBeGreaterThan(60);
    expect(names.filter(name => SECRET_FIELD_NAMES.includes(name))).toEqual([]);
    expect(
      names.filter(name => /key|phrase|mnemonic|seed|secret/i.test(name)),
      // The name of a news page.
    ).toEqual(['key']);
  });

  it('refuses a call without a list', async () => {
    await expect(DokApi.post('/new-call', {address: 'a'})).rejects.toThrow(
      'No list of request fields for POST /new-call',
    );
    expect(sent).toEqual([]);
  });
});

describe('what leaves the device', () => {
  it('leaves out a field that is not listed, and says its name only', async () => {
    await DokApi.post('/get-white-label', {domain: 'a.b', privateKey: KEY});
    await DokApi.get('/exchange-transactions', {
      params: {walletClientId: 'c', phrase: KEY},
    });
    await DokApi.delete('/notification-subscriptions', {
      params: {userId: 'u', privateKey: KEY},
    });
    expect(sent.map(({body, params}) => body ?? params)).toEqual([
      {domain: 'a.b'},
      {walletClientId: 'c'},
      {userId: 'u'},
    ]);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('privateKey');
    expect(logged).not.toContain(KEY);
  });

  it('takes no object where one plain value belongs', async () => {
    await DokApi.post('/get-white-label', {domain: {privateKey: KEY}});
    await DokApi.post('/register', {walletIds: ['a', {privateKey: KEY}]});
    // eslint-disable-next-line no-undef
    await DokApi.post('/get-news-key', {key: Buffer.from(KEY)});
    await DokApi.post('/get-news-key', {key: new Uint8Array([1, 2, 3])});
    expect(sent.map(({body}) => body)).toEqual([{}, {}, {}, {}]);
  });

  it('leaves out a key inside a listed object', async () => {
    const list = [{address: 'bc1qa', derivePath: PATH, privateKey: KEY}];
    await DokApi.post('/get-blockchair-api', {
      type: 'get_bitcoin_balances',
      derive_addresses: list,
    });
    expect(sent[0].body).toEqual({
      type: 'get_bitcoin_balances',
      derive_addresses: [{address: 'bc1qa'}],
    });
    // The list of the wallet itself keeps both.
    expect(list[0]).toEqual({
      address: 'bc1qa',
      derivePath: PATH,
      privateKey: KEY,
    });
  });

  it('is filtered before the phone signs the request', async () => {
    let signed;
    const id = DokApi.interceptors.request.use(config => {
      signed = JSON.stringify(config.data);
      return config;
    });
    await DokApi.post('/get-white-label', {domain: 'a.b', phrase: KEY});
    DokApi.interceptors.request.eject(id);
    expect(signed).toBe('{"domain":"a.b"}');
    expect(sent[0].raw).toContain(signed);
  });

  it('keeps the options of a call', async () => {
    const seen = [];
    const id = DokApi.interceptors.request.use(config => {
      seen.push(config.timeout);
      return config;
    });
    await DokApi.post('/get-white-label', {domain: 'a'}, {timeout: 1234});
    await DokApi.get('/exchange-transactions', {params: {page: 1}, timeout: 5});
    await DokApi.post('/rpc/session');
    DokApi.interceptors.request.eject(id);
    expect(seen).toEqual([1234, 5, 30000]);
    expect(sent[2]).toMatchObject({call: 'POST /rpc/session', body: undefined});
  });
});

describe('orders', () => {
  it.each([
    ['swap', () => api.createExchange(swapOrder), swapOrder],
    ['buy', () => api.getBuyCryptoUrl(buyOrder), buyOrder],
    ['sell', () => api.getSellCryptoUrl(sellOrder), sellOrder],
  ])('sends a complete %s order unchanged', async (_, order, payload) => {
    await order();
    expect(sent).toHaveLength(1);
    const {is_sandbox, ...body} = sent[0].body;
    expect(body).toEqual(JSON.parse(JSON.stringify(payload)));
    expect(warn).not.toHaveBeenCalled();
  });

  it('names the token of a sale, from the price to the payment', async () => {
    const token = {
      symbol: 'USDC',
      chain_name: 'polygon',
      contractAddress: '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174',
    };
    await api.getSellCryptoQuote({...token, amount: 1, fiatCurrency: 'EUR'});
    await api.getSellCryptoUrl({...sellOrder, selectedCoin: token});
    await api.getSellCryptoPaymentDetails({
      providerName: 'paybis',
      requestId: 'r1',
      selectedCoin: token,
    });
    expect(sent.map(({body}) => body)).toMatchObject([
      {crypto_payload: token},
      {selectedCoin: token},
      {selectedCoin: token},
    ]);
    // A coin has none.
    for (const contractAddress of [undefined, null, '']) {
      await api.getSellCryptoUrl({
        ...sellOrder,
        selectedCoin: {...sellOrder.selectedCoin, contractAddress},
      });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  const without = (order, name) => ({...order, [name]: undefined});

  it.each([
    'providerName',
    'coinFrom',
    'coinTo',
    'fromChainName',
    'toChainName',
    'amount',
    'fromAddress',
    'withdrawalAddress',
    'refundAddress',
  ])('stops a swap without %s', async name => {
    for (const value of [undefined, null, '', '  ']) {
      await expect(
        api.createExchange({...swapOrder, [name]: value}),
      ).rejects.toThrow(/^The order was not started, .* Nothing was paid\./);
    }
    expect(sent).toEqual([]);
  });

  it('stops a purchase that does not say where the coins go', async () => {
    await expect(
      api.getBuyCryptoUrl({
        ...buyOrder,
        selectedCoin: without(buyOrder.selectedCoin, 'walletAddress'),
      }),
    ).rejects.toThrow('the address that gets the coins is missing');
    await expect(
      api.getBuyCryptoUrl(without(buyOrder, 'selectedCoin')),
    ).rejects.toThrow('Nothing was paid');
    await expect(
      api.getSellCryptoUrl(without(sellOrder, 'fiatCurrency')),
    ).rejects.toThrow('Nothing was paid');
    expect(sent).toEqual([]);
  });

  it('stops an order with a field that is not listed: a tag must not get lost', async () => {
    const orders = [
      () => api.createExchange({...swapOrder, destinationTag: '123'}),
      () => api.createExchange({...swapOrder, privateKey: KEY}),
      () =>
        api.createExchange({
          ...swapOrder,
          extraData: {quote: {steps: [{privateKey: KEY}]}},
        }),
      () =>
        api.getBuyCryptoUrl({
          ...buyOrder,
          selectedCoin: {...buyOrder.selectedCoin, privateKey: KEY},
        }),
    ];
    for (const order of orders) {
      const error = await order().catch(e => e);
      expect(error.message).toMatch(/Nothing was paid/);
      expect(error.message).not.toContain(KEY);
    }
    expect(sent).toEqual([]);
  });

  it('sends the quote of the provider back as it came', async () => {
    const extraData = {
      step: {
        action: {fromAmount: '1', toToken: {address: '0x', tags: [null, 1]}},
        nothing: null,
        isIt: false,
        empty: {},
        list: [],
      },
    };
    await api.createExchange({...swapOrder, extraData});
    expect(sent[0].body.extraData).toEqual(extraData);
  });
});

describe('the calls of the app lose nothing the server reads', () => {
  it.each([
    [
      () =>
        api.registerUserAPI({coins: [], clientId: 'c', masterClientId: 'm'}),
      {
        walletIds: ['id-1', 'id-2'],
        clientId: 'c',
        masterClientId: 'm',
        is_app: true,
      },
    ],
    [
      () => api.fetchCurrenciesAPI({search: 'btc', status: true}),
      {
        orderBy: 'order',
        order: 1,
        page: 1,
        limit: 20,
        status: true,
        search: 'btc',
      },
    ],
    [
      () => api.fetchCoinByChainAPI({chain_name: 'bitcoin_cash'}),
      {
        limit: 20,
        orderBy: 'order',
        order: 1,
        page: 1,
        type: 'coin',
        search: 'bitcoin',
      },
    ],
    [
      () => api.getStakingByChain({chain_name: 'solana'}),
      {payload: {chain_name: 'solana'}},
    ],
    [
      () =>
        api.getBuyCryptoQuote({
          fiatCurrency: 'EUR',
          amount: '100',
          payment_method: 'apple_pay',
          chain_name: 'bitcoin',
          type: 'coin',
          symbol: 'BTC',
          walletAddress: 'bc1q',
          from_device: 'ios',
          currentCountry: 'DE',
          fromDevice: 'ios',
        }),
      {
        country_code: 'DE',
        from_device: 'ios',
        is_sandbox: false,
        crypto_payload: {
          fiatCurrency: 'EUR',
          amount: '100',
          chain_name: 'bitcoin',
          symbol: 'BTC',
          payment_method: 'apple_pay',
          type: 'coin',
          walletAddress: 'bc1q',
        },
      },
    ],
    [
      () =>
        api.getSellCryptoQuote({
          fiatCurrency: 'EUR',
          amount: '0.1',
          chain_name: 'bitcoin',
          type: 'coin',
          symbol: 'BTC',
          walletAddress: 'bc1q',
          from_device: 'web',
        }),
      {
        is_sandbox: false,
        crypto_payload: {
          fiatCurrency: 'EUR',
          amount: '0.1',
          chain_name: 'bitcoin',
          symbol: 'BTC',
        },
      },
    ],
    [
      // Paybis checks a signature our server makes of these fields in this
      // order, so neither may change.
      () =>
        api.getSellCryptoPaymentDetails({
          requestId: 'r',
          providerName: 'paybis',
          selectedCoin: {symbol: 'BTC', chain_name: 'bitcoin'},
        }),
      {
        is_sandbox: false,
        requestId: 'r',
        providerName: 'paybis',
        selectedCoin: {symbol: 'BTC', chain_name: 'bitcoin'},
      },
    ],
    [
      () =>
        api.reportExchangeTransactionHash('id1', {
          walletClientId: 'c',
          from_tx_hash: '0xhash',
          status: 'completed',
        }),
      {walletClientId: 'c', from_tx_hash: '0xhash', status: 'completed'},
    ],
    [
      () =>
        api.createSubscription({
          userId: 'u',
          walletId: 'w',
          oneSignalPlayerId: 'p',
          wallet: '0xa',
          coin: {
            symbol: 'USDT',
            chain_name: 'ethereum',
            chain_display_name: null,
            isNative: false,
            decimal: 6,
            contractAddress: '0xc',
          },
          direction: 'both',
          minAmount: null,
        }),
      {
        userId: 'u',
        walletId: 'w',
        oneSignalPlayerId: 'p',
        wallet: '0xa',
        coin: {
          symbol: 'USDT',
          chain_name: 'ethereum',
          chain_display_name: null,
          isNative: false,
          decimal: 6,
          contractAddress: '0xc',
        },
        direction: 'both',
        minAmount: null,
      },
    ],
    [
      () => api.updateSubscription('id', {userId: 'u', newUserId: 'n'}),
      {userId: 'u', newUserId: 'n'},
    ],
    [
      () =>
        api.getAllBlockchairAPI({
          type: 'getTransaction',
          chain: 'ltc',
          transactionId: 't',
          address: 'L',
          derive_addresses: ['L', 'M'],
          isNew: true,
        }),
      {
        type: 'getTransaction',
        chain: 'ltc',
        transactionId: 't',
        address: 'L',
        derive_addresses: ['L', 'M'],
        isNew: true,
      },
    ],
    [
      () =>
        api.addOTC({
          fullName: 'n',
          email: 'e',
          address1: 'a',
          address2: 'b',
          city: 'c',
          postCode: 'p',
          country: 'DE',
          fundSource: 's',
          chain: 'ethereum',
          asset: 'USDT',
          walletAddress: '0x',
          type: 'buy',
          amount: '1 EUR',
        }),
      {
        fullName: 'n',
        email: 'e',
        address1: 'a',
        address2: 'b',
        city: 'c',
        postCode: 'p',
        country: 'DE',
        fundSource: 's',
        chain: 'ethereum',
        asset: 'USDT',
        walletAddress: '0x',
        type: 'buy',
        amount: '1 EUR',
      },
    ],
  ])('case %#', async (call, body) => {
    answer = {data: []};
    await call();
    // As text: the order of the fields counts too.
    expect(JSON.stringify(sent[0].body)).toBe(JSON.stringify(body));
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('Bitcoin: the server gets addresses, the app keeps paths and keys', () => {
  const own = [
    {address: 'bc1qa', derivePath: PATH, privateKey: KEY, isCustom: true},
    {address: 'bc1qb', derivePath: 'p1', privateKey: 'KEY-B'},
  ];

  it('balances', async () => {
    answer = {
      data: {
        totalBalance: '7',
        deriveAddresses: [
          {address: 'bc1qb', balance: '7', privateKey: 'x', derivePath: 'x'},
          {address: 'bc1qa', balance: '0'},
          {address: 'bc1qstranger', balance: '9'},
        ],
      },
    };
    const {data} = await api.fetchBitcoinBalances({derive_addresses: own});
    expect(sent[0].body).toEqual({
      is_sandbox: false,
      type: 'get_bitcoin_balances',
      derive_addresses: [{address: 'bc1qa'}, {address: 'bc1qb'}],
    });
    expect(data).toEqual({
      totalBalance: '7',
      deriveAddresses: [
        {...own[1], balance: '7'},
        {...own[0], balance: '0'},
        {address: 'bc1qstranger', balance: '9'},
      ],
    });
  });

  it('coins', async () => {
    answer = {data: [{address: 'bc1qa'}]};
    const {data} = await api.fetchBitcoinUTXO({derive_addresses: own});
    expect(sent[0].body.derive_addresses).toEqual([
      {address: 'bc1qa'},
      {address: 'bc1qb'},
    ]);
    expect(data).toEqual([{address: 'bc1qa'}]);
  });

  it('details of the coins that are spent', async () => {
    const txid = 'aa'.repeat(32);
    answer = {
      data: [
        {
          txid,
          vout: 1,
          value: 5,
          txhash: '02',
          derivePath: 'x',
          privateKey: 'x',
        },
        {txid, vout: 0, value: 4, scriptpubkey: '0014'},
      ],
    };
    const coins = [
      {
        txid,
        vout: 0,
        value: 4,
        fromAddress: 'bc1qa',
        derivePath: PATH,
        privateKey: KEY,
      },
      {
        txid,
        vout: 1,
        value: 5,
        fromAddress: 'bc1qb',
        derivePath: 'p1',
        privateKey: '',
      },
    ];
    const {data} = await api.fetchBitcoinTransactionDetails({
      transaction_data: coins,
    });
    expect(sent[0].body.transaction_data).toEqual([
      {txid, vout: 0, value: 4, fromAddress: 'bc1qa'},
      {txid, vout: 1, value: 5, fromAddress: 'bc1qb'},
    ]);
    expect(data).toEqual([
      {txid, vout: 1, value: 5, txhash: '02', derivePath: 'p1', privateKey: ''},
      {
        txid,
        vout: 0,
        value: 4,
        scriptpubkey: '0014',
        derivePath: PATH,
        privateKey: KEY,
      },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the Bitcoin route of the web app', () => {
  it('knows the same operations as the Electrum client', () => {
    const source = fs.readFileSync(path.join(__dirname, 'electrum.js'), 'utf8');
    const [, list] = source.match(/ELECTRUM_QUERIES = \{([\s\S]*?)\n\}/);
    const operations = [...list.matchAll(/^\s*(\w+):/gm)].map(([, op]) => op);
    expect(operations.length).toBeGreaterThan(5);
    expect(Object.keys(ELECTRUM_FIELDS).sort()).toEqual(operations.sort());
  });

  it('gets addresses and coins only', () => {
    expect(
      pickListedFields(ELECTRUM_FIELDS.balances, {
        derive_addresses: [{address: 'a', derivePath: PATH, privateKey: KEY}],
        extendedPrivateKey: KEY,
      }),
    ).toEqual({
      data: {derive_addresses: [{address: 'a'}]},
      left: [
        'derive_addresses.derivePath',
        'derive_addresses.privateKey',
        'extendedPrivateKey',
      ],
    });
  });
});
