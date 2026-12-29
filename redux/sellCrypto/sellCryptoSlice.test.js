// initiateSellCryptoTransfer signs with the LIVE coin: the persisted
// requestDetails copies (selectedFromWallet, selectedFromAsset) are stripped of
// their keys at rest, so after a relaunch they are keyless stubs.
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  getSellCryptoUrl: jest.fn(),
  getSellCryptoPaymentDetails: jest.fn(),
  getSellCryptoQuote: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice',
  () => ({
    calculateEstimateFee: payload => ({type: 'test/estimate', payload}),
    updateCurrentTransferData: payload => ({type: 'test/update', payload}),
    setCurrentTransferCustomError: payload => ({
      type: 'test/customError',
      payload,
    }),
  }),
);

import {
  clearSellCryptoOffers,
  endDetailsLookup,
  SELL_PAGE_LEFT_MESSAGE,
  debounceFetchSellCryptoQuote,
  fetchSellCryptoQuote,
  sellCryptoSlice,
  setRequestDetails,
  setTransferDetails,
  initiateSellCryptoTransfer,
  fetchSellCryptoPaymentDetails,
  fetchSellCryptoUrl,
  SELL_WALLET_MISSING_MESSAGE,
  SELL_DETAILS_FAILED_MESSAGE,
  SELL_DETAILS_MISMATCH_MESSAGE,
  SELL_DETAILS_NOT_READY_MESSAGE,
  SELL_DETAILS_ATTEMPTS,
  SELL_DETAILS_RETRY_MS,
} from 'dok-wallet-blockchain-networks/redux/sellCrypto/sellCryptoSlice';
import {configureStore} from '@reduxjs/toolkit';
import {
  getSellCryptoOffersNote,
  getSellCryptoProviders,
} from 'dok-wallet-blockchain-networks/redux/sellCrypto/sellCryptoSelectors';
import {
  getSellCryptoPaymentDetails,
  getSellCryptoQuote,
  getSellCryptoUrl,
} from 'dok-wallet-blockchain-networks/service/dokApi';

const HEX = i => `0x${String(i).padStart(2, '0').repeat(32)}`;

const liveCoin = {
  _id: 'c1',
  chain_name: 'ethereum',
  symbol: 'USDT',
  address: '0xA0',
  contractAddress: '0xToken',
  privateKey: HEX(1),
};
const strippedAsset = {
  _id: 'c1',
  chain_name: 'ethereum',
  symbol: 'USDT',
  address: '0xa0',
  contractAddress: '0xtoken',
};

const run = async ({asset, wallets, memo = null}) => {
  const dispatched = [];
  const getState = () => ({
    wallets: {allWallets: wallets},
    sellCrypto: {
      requestDetails: {
        selectedFromWallet: {clientId: 'w1', walletName: 'Main'},
        selectedFromAsset: asset,
      },
      transferDetails: {
        depositAddress: '0xdep',
        depositAmount: '1',
        memo,
      },
    },
  });
  await initiateSellCryptoTransfer()(
    a => dispatched.push(a),
    getState,
    undefined,
  );
  return {
    dispatched,
    update: dispatched.find(a => a.type === 'test/update')?.payload,
    estimate: dispatched.find(a => a.type === 'test/estimate')?.payload,
  };
};

describe('initiateSellCryptoTransfer', () => {
  it('uses the live coin (matched by _id) and the live wallet', async () => {
    const wallet = {
      clientId: 'w1',
      walletName: 'Main',
      phrase: 'm',
      coins: [liveCoin],
    };
    const {update, estimate} = await run({
      asset: strippedAsset,
      wallets: [wallet],
    });
    expect(update.currentCoin).toBe(liveCoin);
    expect(estimate.selectedCoin).toBe(liveCoin);
    expect(estimate.selectedWallet).toBe(wallet);
    expect(estimate.fromAddress).toBe('0xA0');
    expect(estimate.toAddress).toBe('0xdep');
  });

  // A memo-required deposit account (Stellar) refuses an estimate without
  // the memo, so the estimate gets the same memo as the transfer.
  it('gives the estimate the deposit memo', async () => {
    const wallet = {clientId: 'w1', coins: [liveCoin]};
    const {update, estimate} = await run({
      asset: strippedAsset,
      wallets: [wallet],
      memo: '4815162342',
    });
    expect(update.memo).toBe('4815162342');
    expect(estimate.memo).toBe('4815162342');
  });

  // Without the mark the fee is taken off, and the provider gets too little.
  it('marks the payment as an order, so its amount is never lowered', async () => {
    const {update} = await run({
      asset: strippedAsset,
      wallets: [{clientId: 'w1', coins: [liveCoin]}],
    });
    expect(update).toMatchObject({amount: '1', isOrder: true});
  });

  it('falls back to chain + address + contract when the id differs', async () => {
    const renamed = {...liveCoin, _id: 'other'};
    const wallet = {
      clientId: 'w1',
      coins: [{...liveCoin, _id: 'x', contractAddress: '0xOther'}, renamed],
    };
    const {estimate} = await run({asset: strippedAsset, wallets: [wallet]});
    expect(estimate.selectedCoin).toBe(renamed);
  });

  it('falls back to the stored coin stub when the live wallet has no match', async () => {
    const wallet = {
      clientId: 'w1',
      phrase: 'm',
      coins: [{...liveCoin, _id: 'x', contractAddress: '0xOther'}],
    };
    const {update, estimate} = await run({
      asset: strippedAsset,
      wallets: [wallet],
    });
    expect(update.currentCoin).toBe(strippedAsset);
    expect(estimate.selectedCoin).toBe(strippedAsset);
    expect(estimate.selectedWallet).toBe(wallet);
  });

  it.each([
    ['is gone', []],
    [
      'was hidden meanwhile',
      [{clientId: 'w1', coins: [liveCoin], hideSettings: {isHidden: true}}],
    ],
  ])('refuses to continue when the live wallet %s', async (_, wallets) => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const {dispatched, update, estimate} = await run({
      asset: strippedAsset,
      wallets,
    });
    spy.mockRestore();
    // The confirm screen opens all the same: no earlier payment may be on it.
    expect(update).toEqual({currentCoin: null});
    expect(estimate).toBeUndefined();
    expect(dispatched).toEqual(
      expect.arrayContaining([
        {
          type: 'sellCrypto/setSellCryptoError',
          payload: SELL_WALLET_MISSING_MESSAGE,
        },
        {type: 'test/customError', payload: SELL_WALLET_MISSING_MESSAGE},
      ]),
    );
  });
});

// A MoonPay return link names the order and repeats its deposit details. The
// wallet sends to the details the backend has from MoonPay's signed webhook,
// and refuses a link that says otherwise.
describe('fetchSellCryptoPaymentDetails', () => {
  const link = {
    transactionId: 'tx-1',
    baseCurrencyCode: 'eth',
    baseCurrencyAmount: '0.5',
    depositWalletAddress: '0xAbCdef0000000000000000000000000000000001',
  };
  const order = {
    ready: true,
    amount: '0.50',
    depositAddress: '0xabcdef0000000000000000000000000000000001',
    memo: null,
    currency: 'eth',
    network: 'ethereum',
    status: 'waitingForDeposit',
  };
  const moonpayRequest = {
    requestId: '',
    externalTransactionId: 'ext-1',
    providerName: 'moonpay',
  };
  const httpError = (status, message) =>
    Object.assign(new Error(`Request failed with status code ${status}`), {
      response: {status, data: {status: 'failure', message}},
    });

  const runDetails = async (arg, requestDetails = moonpayRequest) => {
    const dispatched = [];
    const action = await fetchSellCryptoPaymentDetails(arg)(
      a => dispatched.push(a),
      () => ({sellCrypto: {requestDetails}}),
      undefined,
    );
    const details = dispatched
      .filter(a => a.type === 'sellCrypto/setTransferDetails')
      .pop()?.payload;
    return {result: action.payload, details};
  };

  let errorSpy;
  beforeEach(() => {
    getSellCryptoPaymentDetails.mockReset();
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
    jest.useRealTimers();
  });

  it('sends to the backend details when the link agrees with them', async () => {
    getSellCryptoPaymentDetails.mockResolvedValue({status: 200, data: order});
    const {result, details} = await runDetails(link);
    expect(getSellCryptoPaymentDetails).toHaveBeenCalledWith({
      providerName: 'moonpay',
      transactionId: 'tx-1',
      externalTransactionId: 'ext-1',
    });
    expect(result).toEqual({ok: true});
    expect(details).toEqual({
      depositAddress: order.depositAddress,
      depositAmount: '0.50',
      memo: null,
    });
  });

  it.each([
    [
      'address',
      {depositWalletAddress: '0xabcdef0000000000000000000000000000000002'},
    ],
    ['amount', {baseCurrencyAmount: '0.6'}],
    ['tag', {depositWalletAddressTag: '7'}],
    ['address (none)', {depositWalletAddress: undefined}],
  ])('refuses a link with a different %s', async (_, change) => {
    getSellCryptoPaymentDetails.mockResolvedValue({status: 200, data: order});
    const {result, details} = await runDetails({...link, ...change});
    expect(result).toEqual({ok: false, error: SELL_DETAILS_MISMATCH_MESSAGE});
    expect(details).toEqual({
      depositAddress: '',
      depositAmount: '',
      memo: null,
    });
  });

  it('compares tags and non-hex addresses exactly', async () => {
    const xrpOrder = {...order, depositAddress: 'rDeposit', memo: '42'};
    getSellCryptoPaymentDetails.mockResolvedValue({
      status: 200,
      data: xrpOrder,
    });
    const same = {
      ...link,
      depositWalletAddress: 'rDeposit',
      depositWalletAddressTag: '42',
    };
    expect((await runDetails(same)).details).toEqual({
      depositAddress: 'rDeposit',
      depositAmount: '0.50',
      memo: '42',
    });
    const otherCase = {...same, depositWalletAddress: 'rdeposit'};
    expect((await runDetails(otherCase)).result.ok).toBe(false);
  });

  it('asks again while the backend has not heard from MoonPay yet', async () => {
    jest.useFakeTimers();
    getSellCryptoPaymentDetails
      .mockResolvedValueOnce({status: 200, data: {ready: false}})
      .mockResolvedValueOnce({status: 200, data: {ready: false}})
      .mockResolvedValue({status: 200, data: order});
    const pending = runDetails(link);
    await jest.advanceTimersByTimeAsync(SELL_DETAILS_RETRY_MS * 2);
    const {result, details} = await pending;
    expect(getSellCryptoPaymentDetails).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ok: true});
    expect(details.depositAddress).toBe(order.depositAddress);
  });

  it('gives up when the order never shows up', async () => {
    jest.useFakeTimers();
    getSellCryptoPaymentDetails.mockResolvedValue({
      status: 200,
      data: {ready: false},
    });
    const pending = runDetails(link);
    await jest.advanceTimersByTimeAsync(
      SELL_DETAILS_RETRY_MS * SELL_DETAILS_ATTEMPTS,
    );
    const {result} = await pending;
    expect(getSellCryptoPaymentDetails).toHaveBeenCalledTimes(
      SELL_DETAILS_ATTEMPTS,
    );
    expect(result).toEqual({ok: false, error: SELL_DETAILS_NOT_READY_MESSAGE});
  });

  // The return link alone is never trusted for where the coins go.
  it('fails with a backend that has no MoonPay lookup', async () => {
    getSellCryptoPaymentDetails.mockRejectedValue(
      httpError(400, 'Invalid provider name: moonpay'),
    );
    const {result, details} = await runDetails({
      ...link,
      depositWalletAddressTag: '9',
    });
    expect(result).toEqual({ok: false, error: SELL_DETAILS_FAILED_MESSAGE});
    expect(details).toEqual({
      depositAddress: '',
      depositAmount: '',
      memo: null,
    });
  });

  it('refuses an order for another coin than the sale was started with', async () => {
    getSellCryptoPaymentDetails.mockResolvedValue({status: 200, data: order});
    const {result} = await runDetails(link, {
      ...moonpayRequest,
      currencyCode: 'usdt',
    });
    expect(result).toEqual({ok: false, error: SELL_DETAILS_MISMATCH_MESSAGE});
  });

  it('compares the coin without case, and skips it when a side is unknown', async () => {
    getSellCryptoPaymentDetails.mockResolvedValue({status: 200, data: order});
    const withCode = {...moonpayRequest, currencyCode: 'ETH'};
    expect((await runDetails(link, withCode)).result).toEqual({ok: true});
    getSellCryptoPaymentDetails.mockResolvedValue({
      status: 200,
      data: {...order, currency: undefined},
    });
    expect((await runDetails(link, withCode)).result).toEqual({ok: true});
  });

  // Only the newest lookup fills in the details: an older one that ends
  // later neither replaces nor clears them.
  it('keeps the newest lookup when an older one ends later', async () => {
    jest.useFakeTimers();
    const dispatched = [];
    const getState = () => ({sellCrypto: {requestDetails: moonpayRequest}});
    const lookup = () =>
      fetchSellCryptoPaymentDetails(link)(
        a => dispatched.push(a),
        getState,
        undefined,
      );
    getSellCryptoPaymentDetails
      .mockResolvedValueOnce({status: 200, data: {ready: false}})
      .mockResolvedValueOnce({status: 200, data: order})
      .mockRejectedValueOnce(httpError(500, 'Server error'));
    const older = lookup();
    await jest.advanceTimersByTimeAsync(0);
    const newer = await lookup();
    const afterNewer = dispatched.length;
    await jest.advanceTimersByTimeAsync(SELL_DETAILS_RETRY_MS);
    const olderResult = (await older).payload;
    expect(newer.payload).toEqual({ok: true});
    expect(olderResult).toEqual({ok: false, superseded: true});
    expect(dispatched.slice(afterNewer)).toEqual([
      expect.objectContaining({
        type: 'sellCrypto/fetchSellCryptoPaymentDetails/fulfilled',
      }),
    ]);
    const details = dispatched
      .filter(a => a.type === 'sellCrypto/setTransferDetails')
      .pop()?.payload;
    expect(details.depositAddress).toBe(order.depositAddress);
  });

  it.each([
    ['a network error', Object.assign(new Error('Network Error'), {})],
    ['a server error', httpError(500, 'Invalid provider name: moonpay')],
    ['a rate limit', httpError(429, 'Too many requests')],
    ['another provider name', httpError(400, 'Invalid provider name: paybis')],
  ])('fails on %s', async (_, error) => {
    getSellCryptoPaymentDetails.mockRejectedValue(error);
    const {result} = await runDetails(link);
    expect(result.ok).toBe(false);
    expect(result.error).not.toBe(undefined);
  });

  it('shows the backend refusal', async () => {
    getSellCryptoPaymentDetails.mockRejectedValue(
      httpError(400, 'This sale was not started from this wallet.'),
    );
    const {result} = await runDetails(link);
    expect(result).toEqual({
      ok: false,
      error: 'This sale was not started from this wallet. Nothing was sent.',
    });
  });

  it('refuses a MoonPay return for a sale started with another provider', async () => {
    const {result} = await runDetails(link, {
      ...moonpayRequest,
      providerName: 'paybis',
    });
    expect(getSellCryptoPaymentDetails).not.toHaveBeenCalled();
    expect(result).toEqual({ok: false, error: SELL_DETAILS_FAILED_MESSAGE});
  });

  it('refuses a backend answer without a deposit address', async () => {
    getSellCryptoPaymentDetails.mockResolvedValue({
      status: 200,
      data: {ready: true, amount: '0.5'},
    });
    const {result} = await runDetails(link);
    expect(result).toEqual({ok: false, error: SELL_DETAILS_FAILED_MESSAGE});
  });

  const paybisRequest = {
    requestId: 'req-1',
    providerName: 'paybis',
    selectedFromAsset: {
      symbol: 'USDT',
      chain_name: 'tron',
      address: 'Towner',
      totalAmount: '5',
    },
  };

  // Paybis lets the user pick another coin on its own page.
  it('shows why the backend refuses an order of another provider', async () => {
    getSellCryptoPaymentDetails.mockRejectedValue(
      httpError(400, 'This sale is for BTC, not for the USDT you picked.'),
    );
    const {result} = await runDetails(undefined, paybisRequest);
    expect(result).toEqual({
      ok: false,
      error:
        'This sale is for BTC, not for the USDT you picked. Nothing was sent.',
    });
  });

  it.each([
    ['address', {amount: '1'}],
    ['amount', {depositAddress: 'Tdeposit'}],
  ])('refuses an answer without a deposit %s', async (_, data) => {
    getSellCryptoPaymentDetails.mockResolvedValue({status: 200, data});
    const {result} = await runDetails(undefined, paybisRequest);
    expect(result).toEqual({ok: false, error: SELL_DETAILS_FAILED_MESSAGE});
  });

  it('asks the backend by request id for other providers, as before', async () => {
    getSellCryptoPaymentDetails.mockResolvedValue({
      status: 200,
      data: {amount: '1', depositAddress: 'bc1qdeposit', memo: undefined},
    });
    const {result, details} = await runDetails(undefined, paybisRequest);
    expect(getSellCryptoPaymentDetails).toHaveBeenCalledWith({
      requestId: 'req-1',
      providerName: 'paybis',
      selectedCoin: {symbol: 'USDT', chain_name: 'tron'},
    });
    expect(result).toEqual({ok: true});
    expect(details).toEqual({
      depositAddress: 'bc1qdeposit',
      depositAmount: '1',
      memo: null,
    });
  });
});

describe('fetchSellCryptoUrl', () => {
  it('keeps the order id our backend put in a MoonPay link', async () => {
    getSellCryptoUrl.mockResolvedValue({
      status: 200,
      data: 'https://sell.moonpay.com?apiKey=pk&baseCurrencyCode=eth&externalTransactionId=3f1c7a2e-0000-4000-8000-000000000001',
    });
    const dispatched = [];
    await fetchSellCryptoUrl({providerName: 'moonpay'})(
      a => dispatched.push(a),
      () => ({}),
      undefined,
    );
    expect(dispatched).toContainEqual({
      type: 'sellCrypto/setRequestDetails',
      payload: {
        externalTransactionId: '3f1c7a2e-0000-4000-8000-000000000001',
        currencyCode: 'eth',
      },
    });
  });

  it('keeps none for a link without one', async () => {
    getSellCryptoUrl.mockResolvedValue({
      status: 200,
      data: 'https://widget.paybis.com?requestId=abc',
    });
    const dispatched = [];
    await fetchSellCryptoUrl({providerName: 'paybis'})(
      a => dispatched.push(a),
      () => ({}),
      undefined,
    );
    expect(dispatched).toContainEqual({
      type: 'sellCrypto/setRequestDetails',
      payload: {externalTransactionId: null, currencyCode: null},
    });
  });

  it('leaves nothing of the sale before, also when its details come late', async () => {
    let answerDetails;
    getSellCryptoPaymentDetails.mockReset().mockReturnValue(
      new Promise(resolve => {
        answerDetails = resolve;
      }),
    );
    getSellCryptoUrl.mockResolvedValue({data: 'https://widget.paybis.com'});
    const store = configureStore({
      reducer: {sellCrypto: sellCryptoSlice.reducer},
      middleware: get => get({serializableCheck: false}),
    });
    const before = {depositAddress: 'Told', depositAmount: '1', memo: '7'};
    store.dispatch(setTransferDetails(before));
    store.dispatch(
      setRequestDetails({requestId: 'r1', providerName: 'paybis'}),
    );
    const lookup = store.dispatch(fetchSellCryptoPaymentDetails());

    await store.dispatch(fetchSellCryptoUrl({providerName: 'paybis'}));
    answerDetails({data: {amount: '1', depositAddress: 'Told'}});
    expect((await lookup).payload).toEqual({ok: false, superseded: true});

    const {transferDetails, requestDetails} = store.getState().sellCrypto;
    expect(transferDetails.depositAddress).toBe('');
    expect(requestDetails.requestId).toBeNull();
  });
});

// The rows must belong to what the form says now.
describe('the offers', () => {
  let store;
  let answers;
  const rows = () =>
    getSellCryptoProviders(store.getState()).map(({title}) => title);
  const note = () => getSellCryptoOffersNote(store.getState());
  const isLoading = () => store.getState().sellCrypto.loading;
  const answer = (index, ...titles) =>
    answers[index].resolve({
      data: {cryptoProviders: titles.map(title => ({title}))},
    });
  const ask = amount => store.dispatch(fetchSellCryptoQuote({amount}));

  beforeEach(() => {
    answers = [];
    getSellCryptoQuote
      .mockReset()
      .mockImplementation(
        () => new Promise((resolve, reject) => answers.push({resolve, reject})),
      );
    jest.spyOn(console, 'error').mockImplementation(() => {});
    store = configureStore({
      reducer: {sellCrypto: sellCryptoSlice.reducer},
      middleware: get => get({serializableCheck: false}),
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('go when the form changes, and an older answer brings none back', async () => {
    const first = ask('1');
    answer(0, 'for 1');
    await first;
    expect(rows()).toEqual(['for 1']);

    const second = ask('2');
    expect(rows()).toEqual([]);
    const third = ask('3');
    answer(2, 'for 3');
    await third;
    answer(1, 'for 2');
    await second;
    expect(rows()).toEqual(['for 3']);
    expect(isLoading()).toBe(false);
  });

  it('keep loading while only an older answer is there', async () => {
    const first = ask('1');
    ask('2');
    answers[0].reject(new Error('Network Error'));
    await first;
    expect(isLoading()).toBe(true);
    expect(note()).toBe('');
  });

  it('say when they could not be loaded, and when there are none', async () => {
    const first = ask('1');
    answers[0].reject(new Error('Network Error'));
    await first;
    expect(note()).toBe(
      'The offers could not be loaded. Check your connection and try again.',
    );
    const second = ask('1');
    expect(note()).toBe('');
    answer(1);
    await second;
    expect(note()).toBe(
      'There are no offers for this coin and amount. Try another amount or coin.',
    );
  });

  it('stay away once the amount is cleared, also from a waiting request', async () => {
    jest.useFakeTimers();
    store.dispatch(debounceFetchSellCryptoQuote({amount: '1'}));
    expect(isLoading()).toBe(true);
    store.dispatch(clearSellCryptoOffers());
    await jest.advanceTimersByTimeAsync(10000);
    expect(getSellCryptoQuote).not.toHaveBeenCalled();
    const asked = ask('2');
    await jest.advanceTimersByTimeAsync(0);
    store.dispatch(clearSellCryptoOffers());
    answer(0, 'for 2');
    await asked;
    expect(rows()).toEqual([]);
    expect(isLoading()).toBe(false);
    expect(note()).toBe('');
  });

  // The details of the sale before must not end up in the new one.
  it('end the lookup of the sale before', async () => {
    let answerDetails;
    getSellCryptoPaymentDetails.mockReset().mockReturnValue(
      new Promise(resolve => {
        answerDetails = resolve;
      }),
    );
    store.dispatch(
      setRequestDetails({requestId: 'r1', providerName: 'paybis'}),
    );
    const lookup = store.dispatch(fetchSellCryptoPaymentDetails());
    const asked = ask('2');
    answerDetails({data: {amount: '1', depositAddress: 'Told'}});
    expect((await lookup).payload).toEqual({ok: false, superseded: true});
    answer(0, 'for 2');
    await asked;
    expect(store.getState().sellCrypto.transferDetails.depositAddress).toBe('');
    expect(rows()).toEqual(['for 2']);
  });

  it('end the lookup when the page is left', async () => {
    let answerDetails;
    getSellCryptoPaymentDetails.mockReset().mockReturnValue(
      new Promise(resolve => {
        answerDetails = resolve;
      }),
    );
    store.dispatch(
      setRequestDetails({requestId: 'r1', providerName: 'paybis'}),
    );
    const lookup = store.dispatch(fetchSellCryptoPaymentDetails());
    endDetailsLookup();
    answerDetails({data: {amount: '1', depositAddress: 'Told'}});
    // The user sold at the provider: a sale that ends here is not silent.
    expect((await lookup).payload).toEqual({
      ok: false,
      error: SELL_PAGE_LEFT_MESSAGE,
    });
    expect(store.getState().sellCrypto.transferDetails.depositAddress).toBe('');
    // The page can still be there, under the one that was opened over it.
    expect(isLoading()).toBe(false);
  });

  it('keeps loading while a new price request waits for the last key', async () => {
    let answerDetails;
    getSellCryptoPaymentDetails.mockReset().mockReturnValue(
      new Promise(resolve => {
        answerDetails = resolve;
      }),
    );
    store.dispatch(
      setRequestDetails({requestId: 'r1', providerName: 'paybis'}),
    );
    const lookup = store.dispatch(fetchSellCryptoPaymentDetails());
    endDetailsLookup();
    store.dispatch(debounceFetchSellCryptoQuote({amount: '2'}));
    answerDetails({data: {amount: '1', depositAddress: 'Told'}});
    expect((await lookup).payload).toEqual({ok: false, superseded: true});
    expect(isLoading()).toBe(true);
    store.dispatch(clearSellCryptoOffers());
    await jest.advanceTimersByTimeAsync(10000);
  });

  it('says nothing of a sale that was left when a new one is asked', async () => {
    let answerDetails;
    getSellCryptoPaymentDetails.mockReset().mockReturnValue(
      new Promise(resolve => {
        answerDetails = resolve;
      }),
    );
    store.dispatch(
      setRequestDetails({requestId: 'r1', providerName: 'paybis'}),
    );
    const lookup = store.dispatch(fetchSellCryptoPaymentDetails());
    endDetailsLookup();
    const asked = ask('2');
    answerDetails({data: {amount: '1', depositAddress: 'Told'}});
    expect((await lookup).payload).toEqual({ok: false, superseded: true});
    expect(isLoading()).toBe(true);
    answer(0, 'for 2');
    await asked;
  });
});
