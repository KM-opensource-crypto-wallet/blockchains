/**
 * sendFunds: what the user is told after a send. A broadcast whose answer was
 * lost may still have reached the network, so it is never called failed; a
 * refusal before signing shows its own text; the success message names the
 * amount that was signed.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.sendFunds.test.js
 */
import {logger} from 'services/logger';
import {combineReducers, configureStore} from '@reduxjs/toolkit';
import {ethers} from 'ethers';
import {thunk} from 'redux-thunk';
import configureMockStore from 'redux-mock-store';
import {
  addPendingTransactions,
  revokeDelegation,
  searchCoinFromCurrency,
  sendFunds,
  sendPendingTransactions,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {
  BATCH_ACCOUNT_MISSING_MESSAGE,
  PAYING_WALLET_MISSING_MESSAGE,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {getChain, getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {currentTransferSlice} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice';
import {
  calculateExchange,
  exchangeSlice,
  setExchangeFields,
} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSlice';
import {
  createExchange,
  reportExchangeTransactionHash,
} from 'dok-wallet-blockchain-networks/service/dokApi';
import {MainNavigation} from 'utils/navigation';
import {showToast} from 'utils/toast';
import {
  MAYBE_SENT_MESSAGE,
  MAYBE_SENT_TITLE,
  NETWORK_NOT_AVAILABLE_MESSAGE,
  alreadySentError,
  markMaybeSent,
  notSentError,
  TOKEN_NOT_MOVED_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {SWAP_QUOTE_EXPIRED_ERROR} from 'dok-wallet-blockchain-networks/helper';
import {getOrderForm} from 'dok-wallet-blockchain-networks/helper/orderFunds';
import {rememberLocallySignedEvmTransaction} from 'dok-wallet-blockchain-networks/helper/pendingPayment';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
  getHashString: jest.fn(v => v),
}));
jest.mock('myWallet/wallet.service', () => ({
  addCustomDeriveAddressToWallet: jest.fn(),
  addDeriveAddresses: jest.fn(),
  generateMnemonics: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  createExchange: jest.fn(),
  fetchCoinByChainAPI: jest.fn(),
  fetchCurrenciesAPI: jest.fn(),
  registerUserAPI: jest.fn(() => Promise.resolve()),
  reportExchangeTransactionHash: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(() => Promise.resolve({})),
}));
jest.mock('dok-wallet-blockchain-networks/service/walletconnect', () => ({
  getWalletConnect: jest.fn(),
  recordIssuedBatch: jest.fn(),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn(() => 'toast-1')}));
jest.mock('utils/scheduledPaymentNotifications', () => ({
  requestLocalNotificationPermission: jest.fn(),
  createScheduledPaymentNotification: jest.fn(),
  getPaymentIdsWithDisplayedReminders: jest.fn(),
  reconcileScheduledPaymentNotifications: jest.fn(),
}));

const FROM = '0x2222222222222222222222222222222222222222';
const TO = '0x1111111111111111111111111111111111111111';
const HASH = `0x${'cd'.repeat(32)}`;

const ethCoin = {
  _id: 'eth',
  chain_name: 'ethereum',
  type: 'coin',
  address: FROM,
  symbol: 'ETH',
  chain_symbol: 'ETH',
};
const atomCoin = {
  _id: 'atom',
  chain_name: 'cosmos',
  type: 'coin',
  address: 'cosmos1sender',
  symbol: 'ATOM',
};
const wallet = {clientId: 'client1', phrase: 'x', coins: [ethCoin, atomCoin]};

// The payment of a swap whose form is still the one it was made from.
const ORDER = {orderForm: getOrderForm()};

const makeStore = () =>
  configureMockStore([thunk])({
    wallets: {allWallets: [wallet], currentWalletClientId: 'client1'},
    settings: {localCurrency: 'USD'},
    currentTransfer: {transferData: {}},
    customRpc: {},
  });

const send = (store, coin, nativeCoin) => {
  getCoin.mockResolvedValue(nativeCoin);
  return store.dispatch(
    sendFunds({
      currentCoin: coin,
      currentWallet: wallet,
      to: TO,
      amount: '1',
      from: coin.address,
    }),
  );
};

const titles = () => showToast.mock.calls.map(([arg]) => arg?.title);
const failedRecorded = store =>
  store.getActions().some(a => a.type === 'wallets/setFailedTransaction');

describe('sendFunds messages', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
    console.log.mockRestore();
  });

  it.each([
    ['an EVM chain', ethCoin],
    ['another chain', atomCoin],
  ])(
    'says a payment may have been sent when its broadcast failed on %s',
    async (_, coin) => {
      const store = makeStore();
      await send(store, coin, {
        send: jest.fn(async () => {
          throw markMaybeSent(new Error('request timeout'));
        }),
      });
      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: MAYBE_SENT_TITLE,
          message: MAYBE_SENT_MESSAGE,
        }),
      );
      expect(titles()).not.toContain('Something Went wrong');
      expect(titles()).not.toContain('request timeout');
    },
  );

  it('keeps the record that warns about a second try of an EVM payment that may have been sent', async () => {
    const store = makeStore();
    await send(store, ethCoin, {
      send: jest.fn(async () => {
        throw markMaybeSent(new Error('request timeout'));
      }),
    });
    expect(failedRecorded(store)).toBe(true);
  });

  it('shows an EVM refusal before signing as it is, without a failed record', async () => {
    const store = makeStore();
    await send(store, ethCoin, {
      send: jest.fn(async () => {
        throw notSentError('Your balance no longer covers this amount.');
      }),
    });
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Transaction not sent',
        message: 'Your balance no longer covers this amount.',
      }),
    );
    expect(failedRecorded(store)).toBe(false);
  });

  it('shows why an EVM payment failed in the message, under a short title', async () => {
    const reason = 'insufficient funds for intrinsic transaction cost';
    const store = makeStore();
    await send(store, ethCoin, {
      send: jest.fn(async () => {
        throw new Error(reason);
      }),
    });
    expect(showToast).toHaveBeenCalledWith({
      type: 'errorToast',
      title: 'Transaction failed',
      message: reason,
    });
    expect(failedRecorded(store)).toBe(true);
  });

  it('says a swap was not sent when its quote ran out while sending', async () => {
    const store = makeStore();
    await send(store, ethCoin, {
      send: jest.fn(async () => {
        throw new Error(SWAP_QUOTE_EXPIRED_ERROR);
      }),
    });
    expect(showToast).toHaveBeenCalledWith({
      type: 'errorToast',
      title: 'Swap not sent',
      message: SWAP_QUOTE_EXPIRED_ERROR,
    });
  });

  it('says a swap was not sent when its quote was already too old', async () => {
    const store = configureMockStore([thunk])({
      ...makeStore().getState(),
      currentTransfer: {
        transferData: {quoteCreatedAt: Date.now() - 60000, quoteTtlSeconds: 30},
      },
    });
    const swap = jest.fn();
    getCoin.mockResolvedValue({swap, send: swap});
    await store.dispatch(
      sendFunds({
        currentCoin: ethCoin,
        currentWallet: wallet,
        to: TO,
        amount: '1',
        from: FROM,
        isExchange: true,
      }),
    );
    expect(swap).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith({
      type: 'errorToast',
      title: 'Swap not sent',
      message: SWAP_QUOTE_EXPIRED_ERROR,
    });
  });

  it('names the amount that was signed in the success message', async () => {
    rememberLocallySignedEvmTransaction({
      hash: HASH,
      from: FROM,
      to: TO,
      value: 979000000000000000n,
      data: '0x',
      nonce: 3,
    });
    const store = makeStore();
    await send(store, ethCoin, {
      send: jest.fn(async () => HASH),
      waitForConfirmation: jest.fn(async () => ({status: 'success'})),
    });
    const success = showToast.mock.calls
      .map(([arg]) => arg)
      .find(arg => arg?.type === 'successToast');
    expect(success?.message).toBe(
      'Your transaction completed successfully. You just sent: 0.979 ETH',
    );
  });
});

describe('sendFunds after the payment is out', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ['error', 'log', 'warn'].forEach(method =>
      jest.spyOn(console, method).mockImplementation(() => {}),
    );
  });
  afterEach(() => jest.restoreAllMocks());

  const sendAndWait = async (coin, waitForConfirmation) => {
    const store = makeStore();
    const {payload} = await send(store, coin, {
      send: jest.fn(async () => HASH),
      waitForConfirmation: jest.fn(waitForConfirmation),
    });
    return {store, payload};
  };
  const lostAnswer = async () => {
    throw new Error('Request failed with status code 429');
  };

  it.each([
    ['an EVM chain', ethCoin],
    ['another chain', atomCoin],
  ])(
    'says "pending", never failed, when its status cannot be read on %s',
    async (_, coin) => {
      const {store, payload} = await sendAndWait(coin, lostAnswer);
      expect(titles()).toContain('Transaction pending');
      expect(titles()).not.toContain('Transaction failed');
      expect(titles()).not.toContain('Something Went wrong');
      expect(failedRecorded(store)).toBe(false);
      expect(payload).toEqual({tx_hash: HASH, status: 2});
    },
  );

  it('ends the "in progress" message when nobody can say what became of it', async () => {
    const {payload} = await sendAndWait(atomCoin, async () => null);
    expect(titles()).toContain('Transaction pending');
    expect(payload.status).toBe(2);
  });

  it('still says when the network failed it', async () => {
    const {payload} = await sendAndWait(atomCoin, async () => ({
      status: 'failed',
    }));
    expect(titles()).toContain('Transaction Failed');
    expect(payload.status).toBe(1);
  });

  it('gives the reason of a token that did not move', async () => {
    const {payload} = await sendAndWait(ethCoin, async () => ({
      status: 'failed',
      hash: HASH,
      message: TOKEN_NOT_MOVED_MESSAGE,
    }));
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Transaction Failed',
        message: TOKEN_NOT_MOVED_MESSAGE,
      }),
    );
    expect(payload.status).toBe(1);
  });

  it('still says when the user cancelled it', async () => {
    await sendAndWait(ethCoin, async () => {
      throw Object.assign(new Error('transaction was cancelled'), {
        isOutcome: true,
      });
    });
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({message: 'transaction was cancelled'}),
    );
  });

  describe('a payment that may have been sent', () => {
    const lost = coin => {
      const store = makeStore();
      return send(store, coin, {
        send: jest.fn(async () => {
          throw markMaybeSent(new Error('request timeout'), HASH);
        }),
      }).then(() => store);
    };
    const pendingSaved = store =>
      store
        .getActions()
        .filter(action => action.type === 'wallets/addPendingTransactions')
        .map(action => action.payload.value.hash);

    it('is in the history of an EVM coin', async () => {
      expect(pendingSaved(await lost(ethCoin))).toEqual([HASH]);
    });

    it('is saved with the contract of its token', async () => {
      const saved = async coin =>
        (await lost(coin))
          .getActions()
          .find(({type}) => type === 'wallets/addPendingTransactions').payload
          .value.contractAddress;
      expect(await saved(ethCoin)).toBeNull();
      expect(
        await saved({...ethCoin, type: 'token', contractAddress: '0xAAA'}),
      ).toBe('0xAAA');
    });

    it.each([
      ['an EVM chain', ethCoin],
      ['another chain', atomCoin],
    ])('can be opened from the message on %s', async (_, coin) => {
      await lost(coin);
      const shown = showToast.mock.calls
        .map(([arg]) => arg)
        .find(arg => arg.title === MAYBE_SENT_TITLE);
      expect(shown.props.onViewTransaction).toEqual(expect.any(Function));
    });

    it('has nothing to open when its id is not known', async () => {
      const store = makeStore();
      await send(store, ethCoin, {
        send: jest.fn(async () => {
          throw markMaybeSent(new Error('request timeout'));
        }),
      });
      expect(pendingSaved(store)).toEqual([]);
    });
  });
});

describe('sendPendingTransactions messages', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  const FEE_UP = 'The network fee went up. Check the new fee and try again.';
  it.each([
    [
      'a fee above the one shown',
      notSentError(FEE_UP),
      'Transaction not sent',
      FEE_UP,
    ],
    [
      'a replacement that may have been sent',
      markMaybeSent(new Error('request timeout')),
      MAYBE_SENT_TITLE,
      MAYBE_SENT_MESSAGE,
    ],
  ])('says so for %s', async (_, error, title, message) => {
    const store = configureMockStore([thunk])({
      wallets: {
        allWallets: [{...wallet, selectedCoin: 'eth'}],
        currentWalletClientId: 'client1',
      },
      settings: {localCurrency: 'USD'},
      currentTransfer: {transferData: {}},
      customRpc: {},
    });
    getCoin.mockResolvedValue({
      cancelTransaction: jest.fn(async () => {
        throw error;
      }),
    });
    await store.dispatch(
      sendPendingTransactions({isCancelTransaction: true, nonce: 7}),
    );
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({title, message}),
    );
  });

  it.each([
    ['cancel', {isCancelTransaction: true}, 'Cancel failed'],
    ['speed up', {}, 'Speed up failed'],
  ])('says a %s failed and why', async (_, payload, title) => {
    const reason = 'replacement transaction underpriced';
    const fail = jest.fn(async () => {
      throw new Error(reason);
    });
    const store = configureMockStore([thunk])({
      wallets: {
        allWallets: [{...wallet, selectedCoin: 'eth'}],
        currentWalletClientId: 'client1',
      },
      settings: {localCurrency: 'USD'},
      currentTransfer: {transferData: {}},
      customRpc: {},
    });
    getCoin.mockResolvedValue({
      cancelTransaction: fail,
      accelerateTransaction: fail,
    });
    await store.dispatch(sendPendingTransactions({...payload, nonce: 7}));
    expect(fail).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({title, message: reason}),
    );
  });
});

describe('a Speed up or Cancel that is out', () => {
  let store;
  beforeEach(() => {
    showToast.mockClear();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    store = configureMockStore([thunk])({
      ...makeStore().getState(),
      wallets: {
        allWallets: [{...wallet, selectedCoin: 'eth'}],
        currentWalletClientId: 'client1',
      },
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['is in the history when its answer was lost', {}, [HASH]],
    // The update page works on a payment that is not in the list.
    ['is not saved from the update page', {isFromUpdateScreen: true}, []],
  ])('%s', async (_, payload, saved) => {
    getCoin.mockResolvedValue({
      accelerateTransaction: jest.fn(async () => {
        throw markMaybeSent(new Error('request timeout'), HASH);
      }),
    });
    await store.dispatch(sendPendingTransactions({nonce: 7, ...payload}));
    expect(titles()).toEqual([MAYBE_SENT_TITLE]);
    expect(
      store
        .getActions()
        .filter(({type}) => type === 'wallets/addPendingTransactions')
        .map(({payload: {value}}) => value.hash),
    ).toEqual(saved);
  });

  it('is pending, not failed, when its status cannot be read', async () => {
    getCoin.mockResolvedValue({
      cancelTransaction: jest.fn(async () => HASH),
      waitForConfirmation: jest.fn(async () => {
        throw new Error('429');
      }),
    });
    await store.dispatch(
      sendPendingTransactions({isCancelTransaction: true, nonce: 7}),
    );
    expect(titles()).toContain('Transaction pending');
    expect(titles()).not.toContain('Cancel failed');
  });
});

describe('searchCoinFromCurrency message', () => {
  it('says which currency problem it is, with the reason below', async () => {
    showToast.mockClear();
    await makeStore().dispatch(searchCoinFromCurrency({currency: 'doge:doge'}));
    expect(showToast).toHaveBeenCalledWith({
      type: 'errorToast',
      title: 'Currency not found',
      message: 'Currency not found in the selected wallet',
    });
  });
});

// A caller can act on a payment that left the wallet (a scheduled payment
// counts as paid) before the confirmation wait; what sendFunds returns stays
// as it was.
describe('sendFunds onSent', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
    console.log.mockRestore();
  });

  const sendWith = (onSent, nativeCoin) => {
    getCoin.mockResolvedValue(nativeCoin);
    return makeStore()
      .dispatch(
        sendFunds({
          currentCoin: atomCoin,
          currentWallet: wallet,
          to: TO,
          amount: '1',
          from: atomCoin.address,
          onSent,
        }),
      )
      .then(action => action.payload);
  };

  it('reports the hash before the confirmation wait', async () => {
    const onSent = jest.fn();
    let reportedBeforeWait;
    const result = await sendWith(onSent, {
      send: jest.fn(async () => HASH),
      waitForConfirmation: jest.fn(async () => {
        reportedBeforeWait = onSent.mock.calls.map(([arg]) => arg);
        return {status: 'success'};
      }),
    });
    expect(reportedBeforeWait).toEqual([{tx_hash: HASH}]);
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(result).toEqual({tx_hash: HASH, status: 3});
  });

  // A transaction the ledger included but failed (an XRPL tec result) is
  // reported when sent and then returns status 1, so the caller can undo
  // what it did on the report.
  it('returns status 1 after the report when the ledger failed it', async () => {
    const onSent = jest.fn();
    const result = await sendWith(onSent, {
      send: jest.fn(async () => HASH),
      waitForConfirmation: jest.fn(async () => ({
        status: 'failed',
        hash: HASH,
      })),
    });
    expect(onSent).toHaveBeenCalledWith({tx_hash: HASH});
    expect(result).toEqual({tx_hash: HASH, status: 1});
  });

  // Next to the support id the hash would name the wallet behind a payment.
  it.each([
    ['success', 'info', 'send.submitted', undefined],
    ['pending', 'info', 'send.submitted', undefined],
    ['failed', 'info', 'send.submitted', HASH],
    ['dropped', 'warn', 'send.dropped', HASH],
  ])(
    'puts into the log of a %s payment only what support needs',
    async (status, level, name, tx_hash) => {
      const log = jest.spyOn(logger, level).mockImplementation(() => {});
      await sendWith(jest.fn(), {
        send: jest.fn(async () => HASH),
        waitForConfirmation: jest.fn(async () =>
          status === 'pending' ? 'pending' : {status, hash: HASH},
        ),
      });
      const [, details] = log.mock.calls.find(([event]) => event === name);
      expect(details.tx_hash).toBe(tx_hash);
      log.mockRestore();
    },
  );

  it('reports a payment that may have been sent', async () => {
    const onSent = jest.fn();
    const result = await sendWith(onSent, {
      send: jest.fn(async () => {
        throw markMaybeSent(new Error('request timeout'));
      }),
    });
    expect(onSent).toHaveBeenCalledWith({tx_hash: '', maybeSent: true});
    expect(result).toBeUndefined();
  });

  it('reports nothing for a refusal before signing', async () => {
    const onSent = jest.fn();
    await sendWith(onSent, {
      send: jest.fn(async () => {
        throw notSentError('Your balance no longer covers this amount.');
      }),
    });
    expect(onSent).not.toHaveBeenCalled();
  });

  it('still finishes the send when the caller throws', async () => {
    const onSent = jest.fn(() => {
      throw new Error('caller failed');
    });
    const result = await sendWith(onSent, {
      send: jest.fn(async () => HASH),
      waitForConfirmation: jest.fn(async () => ({status: 'success'})),
    });
    expect(result).toEqual({tx_hash: HASH, status: 3});
    expect(titles()).not.toContain('caller failed');
  });
});

describe('sendFunds: a second press that finds the first payment', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    reportExchangeTransactionHash.mockResolvedValue({});
  });
  afterEach(() => {
    console.error.mockRestore();
    console.log.mockRestore();
  });

  const SENT = `0x${'5e'.repeat(32)}`;
  const press = async (
    transferData,
    txData,
    error = alreadySentError(SENT),
  ) => {
    const store = configureMockStore([thunk])({
      wallets: {allWallets: [wallet], currentWalletClientId: 'client1'},
      settings: {localCurrency: 'USD'},
      currentTransfer: {
        transferData: {...(txData.isExchange && ORDER), ...transferData},
      },
      customRpc: {},
    });
    getCoin.mockResolvedValue({
      send: jest.fn(async () => {
        throw error;
      }),
      waitForConfirmation: jest.fn(async () => true),
    });
    const {payload} = await store.dispatch(
      sendFunds({
        currentCoin: atomCoin,
        currentWallet: wallet,
        to: TO,
        amount: '1',
        from: atomCoin.address,
        ...txData,
      }),
    );
    return payload;
  };

  it.each([
    ['a swap', {isOrder: true, exchangeHistoryId: 'h1'}, {isExchange: true}],
    ['a sale', {isOrder: true}, {}],
    ['the link of a site', {}, {isForSite: true}],
  ])('pays for %s once', async (_, transferData, txData) => {
    const payload = await press({...transferData, isAnswerLost: true}, txData);
    expect(payload).toEqual({tx_hash: SENT, status: 3});
    expect(titles()).not.toContain('Already sent');
    expect(reportExchangeTransactionHash.mock.calls).toEqual(
      txData.isExchange
        ? [['h1', expect.objectContaining({from_tx_hash: SENT})]]
        : [],
    );
  });

  // The earlier payment was for something else: this one is not paid yet.
  it.each([
    ['a new order', {isOrder: true}, {}],
    ['a plain payment', {isAnswerLost: true}, {}],
  ])('says "Already sent" for %s', async (_, transferData, txData) => {
    expect(await press(transferData, txData)).toBeUndefined();
    expect(titles()).toEqual(['Already sent']);
  });

  // Both have the same deposit address, amount and memo.
  it('does not count the payment of one swap for another one', async () => {
    const hash = `0x${'ef'.repeat(32)}`;
    const lost = () => markMaybeSent(new Error('request timeout'), hash);
    const swap = id => ({
      isOrder: true,
      isAnswerLost: true,
      exchangeHistoryId: id,
    });
    await press(swap('first'), {isExchange: true}, lost());
    // The second swap finds the payment that is still on its way, too.
    await press(swap('second'), {isExchange: true}, lost());
    showToast.mockClear();
    await press(swap('second'), {isExchange: true}, alreadySentError(hash));
    expect(titles()).toEqual(['Already sent']);
    const payload = await press(
      swap('first'),
      {isExchange: true},
      alreadySentError(hash),
    );
    expect(payload).toEqual({tx_hash: hash, status: 3});
  });

  it('remembers on the page that an answer was lost', async () => {
    const store = makeStore();
    await send(store, atomCoin, {
      send: jest.fn(async () => {
        throw markMaybeSent(new Error('request timeout'));
      }),
    });
    expect(store.getActions()).toContainEqual(
      expect.objectContaining({
        type: 'currentTransfer/setCurrentTransferData',
        payload: {isAnswerLost: true},
      }),
    );
  });
});

// A swap can pay from another wallet than the active one. ADA and RUNE sign
// with the phrase they are given, so it must be the paying wallet's.
// Who a payment went to is kept for the look-alike warning, and the message
// says what happened and opens it in the wallet that paid.
describe('sendFunds: receivers, swaps and the link', () => {
  const CUSTOM = '0x7777777777777777777777777777777777777777';
  const second = {
    clientId: 'client2',
    phrase: 'second words',
    coins: [{...ethCoin, address: CUSTOM}],
  };
  const batchKey = `0x${'11'.repeat(32)}`;
  const batchCoin = {
    ...ethCoin,
    address: new ethers.Wallet(batchKey).address,
    privateKey: batchKey,
  };
  const batchWallet = {clientId: 'client3', coins: [batchCoin]};
  const pay = async ({
    txData,
    transferData = {},
    status = {status: 'success'},
    send = jest.fn(async () => HASH),
  }) => {
    const store = configureMockStore([thunk])({
      ...makeStore().getState(),
      wallets: {
        allWallets: [wallet, second, batchWallet],
        currentWalletClientId: 'client1',
      },
      currentTransfer: {
        transferData: {...(txData?.isExchange && ORDER), ...transferData},
      },
    });
    getCoin.mockResolvedValue({
      send,
      swap: send,
      sendBatchTransaction: send,
      stakingRewards: send,
      deactivateStaking: send,
      withdrawStaking: send,
      waitForConfirmation: jest.fn(async () => status),
    });
    await store.dispatch(
      sendFunds({
        currentCoin: ethCoin,
        currentWallet: wallet,
        to: TO,
        amount: '1',
        from: FROM,
        ...txData,
      }),
    );
    return {
      send,
      started: store
        .getActions()
        .filter(({type}) => /refresh.*pending$/.test(type))
        .map(({type, meta}) => [type, !!meta.arg?.isFetchStaking]),
      receivers: store
        .getActions()
        .filter(({type}) => /recordSentAddress/.test(type))
        .map(({payload}) => payload.address),
    };
  };
  const message = () => showToast.mock.calls.map(([arg]) => arg).at(-1);

  beforeEach(() => {
    jest.clearAllMocks();
    reportExchangeTransactionHash.mockResolvedValue({});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('keeps the receiver of a payment, also while it is pending', async () => {
    expect((await pay({})).receivers).toEqual([TO]);
    expect((await pay({status: 'pending'})).receivers).toEqual([TO]);
  });

  it('keeps every receiver of a batch', async () => {
    getChain.mockReturnValue({getBalance: async () => '5000000000000000000'});
    const item = toAddress => ({
      wallet_id: 'client3',
      coinInfo: {...ethCoin, address: batchCoin.address, decimal: 18},
      transferData: {toAddress, amount: '1'},
    });
    const {receivers} = await pay({
      txData: {
        to: undefined,
        currentCoin: {...ethCoin, address: batchCoin.address},
        calls: [{to: TO, value: '1', data: '0x'}],
        isBatchTransaction: true,
        transactionsData: [item(TO), item(CUSTOM)],
      },
    });
    expect(receivers).toEqual([TO, CUSTOM]);
  });

  // Opened while the approval of the swap was on its way.
  it('does not pay the amount of a swap to the receiver of another payment', async () => {
    const {send} = await pay({
      txData: {isExchange: true, amount: '1000'},
      transferData: {toAddress: TO, isSendFunds: true, orderForm: undefined},
    });
    expect(send).not.toHaveBeenCalled();
    expect(message()).toMatchObject({
      title: 'Transaction not sent',
      message: expect.stringContaining('Go back and press Next again'),
    });
  });

  it('does not pay a swap as a plain payment from another page', async () => {
    const {send} = await pay({
      transferData: {...ORDER, toAddress: TO, swapData: {to: TO}},
    });
    expect(send).not.toHaveBeenCalled();
    expect(message()).toMatchObject({title: 'Transaction not sent'});
  });

  const swapPayout = {address: CUSTOM, symbol: 'USDT', amount: '20'};
  it('keeps the address the user chose for the coins of a swap', async () => {
    const payoutReceiver = {chain_name: 'ethereum', address: CUSTOM};
    const {receivers, send} = await pay({
      txData: {isExchange: true},
      transferData: {swapData: {to: TO}, swapPayout, payoutReceiver},
    });
    expect(receivers).toEqual([TO, CUSTOM]);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({payout: swapPayout}),
    );
    // Left from an earlier swap: not of this payment.
    const plain = await pay({transferData: {payoutReceiver}});
    expect(plain.receivers).toEqual([TO]);
  });

  it('calls a swap done only when its coins came with it', async () => {
    await pay({
      txData: {isExchange: true},
      transferData: {swapData: {to: TO}, swapPayout},
    });
    expect(message()).toMatchObject({title: 'Exchange Successful'});
    await pay({txData: {isExchange: true}});
    expect(message()).toMatchObject({
      type: 'successToast',
      title: 'Deposit sent',
      message: expect.stringMatching(
        /You sent [\d.]+ ETH to the swap provider\. The swap is done when the provider has paid out\.$/,
      ),
    });
  });

  it('says what was claimed, not that it was sent', async () => {
    const {started} = await pay({
      txData: {isStakingRewards: true, amount: '1.5'},
      transferData: {rewardSymbol: 'COMP'},
      send: jest.fn(async () => `0x${'12'.repeat(32)}`),
    });
    expect(message().message).toBe(
      'Your transaction completed successfully. You claimed: 1.5 COMP',
    );
    // The details page has no other place to read the coin of the reward from.
    const navigate = jest
      .spyOn(MainNavigation, 'navigate')
      .mockImplementation(() => {});
    message().props.onViewTransaction();
    expect(navigate.mock.lastCall[0].params.transaction).toMatchObject({
      amount: '1.5',
      rewardSymbol: 'COMP',
    });
    // The list of stakes is loaded only when it is asked for.
    expect(started).toContainEqual([
      'wallets/refreshCurrentCoin/pending',
      true,
    ]);
  });

  it('does not call an unstaking a payment', async () => {
    await pay({
      txData: {isDeactivateStaking: true, amount: '3'},
      send: jest.fn(async () => `0x${'13'.repeat(32)}`),
    });
    expect(message().message).toBe(
      'Your transaction completed successfully. Your unstaking of 3 ETH went through.',
    );
  });

  // The provider has only taken the request: the coins come later.
  it('says when the coins of an unstaking come later', async () => {
    await pay({
      txData: {
        isDeactivateStaking: true,
        amount: '3',
        stakingProviderName: 'Maple',
      },
      send: jest.fn(async () => `0x${'15'.repeat(32)}`),
    });
    expect(message()).toMatchObject({
      type: 'successToast',
      title: 'Unstaking requested',
      message:
        'Your transaction completed successfully. You asked for 3 ETH back. Maple pays this out later: usually within 2 days, but it can take 30 days or longer.',
    });
  });

  it('does not load stakes after a plain payment', async () => {
    const {started} = await pay({
      send: jest.fn(async () => `0x${'14'.repeat(32)}`),
    });
    expect(started.some(([, isFetchStaking]) => isFetchStaking)).toBe(false);
  });

  // Without the report the swap page says that no payment was seen.
  it('reports the hash of a swap whose answer was lost', async () => {
    const hash = `0x${'ab'.repeat(32)}`;
    await pay({
      txData: {isExchange: true},
      transferData: {swapData: {to: TO}, exchangeHistoryId: 'h1'},
      send: async () => {
        throw markMaybeSent(new Error('timeout'), hash);
      },
    });
    expect(message()).toMatchObject({title: 'Payment not confirmed'});
    expect(reportExchangeTransactionHash).toHaveBeenCalledTimes(1);
    expect(reportExchangeTransactionHash).toHaveBeenCalledWith(
      'h1',
      expect.objectContaining({from_tx_hash: hash}),
    );
  });

  it('reports and opens a swap for the wallet that paid', async () => {
    const navigate = jest
      .spyOn(MainNavigation, 'navigate')
      .mockImplementation(() => {});
    const paidBySecond = {
      currentCoin: second.coins[0],
      currentWallet: second,
      from: CUSTOM,
    };
    await pay({
      txData: {...paidBySecond, isExchange: true},
      transferData: {exchangeHistoryId: 'x1'},
    });
    expect(reportExchangeTransactionHash).toHaveBeenCalledWith(
      'x1',
      expect.objectContaining({walletClientId: 'client2'}),
    );
    message().props.onViewTransaction();
    expect(navigate).toHaveBeenLastCalledWith({
      name: 'ExchangeTransactionDetails',
      params: {transactionId: 'x1', walletClientId: 'client2'},
    });
    await pay({txData: paidBySecond});
    message().props.onViewTransaction();
    expect(navigate).toHaveBeenLastCalledWith({
      name: 'TransactionDetails',
      params: {
        transaction: expect.objectContaining({status: 'SUCCESS'}),
        walletClientId: 'client2',
      },
    });
  });
});

// In a browser the swap form can be changed behind the confirm page (Back, then
// Forward). The page then shows the new swap, but pays to the address of the
// old order.
describe('a swap whose form was changed after its order was made', () => {
  const usdt = {...ethCoin, _id: 'usdt', type: 'token', symbol: 'USDT'};
  const ROUTE = {to: TO, data: '0x12aa3caf', value: '1'};
  let store;
  let nativeCoin;

  const order = async (amount, route) => {
    createExchange.mockResolvedValue({
      status: 200,
      data: {amount, amountTo: '20', ...route},
    });
    const {error} = await store.dispatch(calculateExchange());
    expect(error).toBeUndefined();
  };
  // What the confirm page does: receiver of the order, amount of the form.
  const confirm = () => {
    const {exchange, currentTransfer} = store.getState();
    return store.dispatch(
      sendFunds({
        currentCoin: exchange.selectedFromAsset,
        currentWallet: exchange.selectedFromWallet,
        from: FROM,
        to: currentTransfer.transferData.toAddress,
        amount: exchange.amountFrom,
        isExchange: true,
      }),
    );
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    store = configureStore({
      reducer: combineReducers({
        wallets: walletsSlice.reducer,
        exchange: exchangeSlice.reducer,
        currentTransfer: currentTransferSlice.reducer,
        settings: () => ({localCurrency: 'USD'}),
        customRpc: () => ({}),
      }),
      preloadedState: {
        wallets: {
          ...walletsSlice.reducer(undefined, {type: '@@init'}),
          allWallets: [wallet],
          currentWalletClientId: 'client1',
        },
      },
      middleware: getDefault =>
        getDefault({serializableCheck: false, immutableCheck: false}),
    });
    store.dispatch(
      setExchangeFields({
        selectedFromAsset: ethCoin,
        selectedToAsset: usdt,
        selectedFromWallet: wallet,
        selectedExchangeChain: {providerName: 'A'},
        customOption: 'Wallet',
        amountFrom: '1',
      }),
    );
    nativeCoin = {
      send: jest.fn(async () => HASH),
      swap: jest.fn(async () => HASH),
      waitForConfirmation: jest.fn(async () => ({status: 'success'})),
    };
    getCoin.mockResolvedValue(nativeCoin);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['a deposit', 'send', {depositAddress: TO}],
    ['a call of the provider', 'swap', {swapData: ROUTE}],
  ])(
    'sends nothing (%s); a new order is paid once',
    async (_, method, route) => {
      await order('1', route);
      store.dispatch(setExchangeFields({amountFrom: '2'}));
      await confirm();
      expect(nativeCoin.send).not.toHaveBeenCalled();
      expect(nativeCoin.swap).not.toHaveBeenCalled();
      expect(showToast.mock.calls).toEqual([
        [
          {
            type: 'errorToast',
            title: 'Transaction not sent',
            message:
              'The swap was changed after this order was made. Go back and press Next again.',
          },
        ],
      ]);
      expect(store.getState().currentTransfer.transferData.isSubmitting).toBe(
        false,
      );

      await order('2', route);
      await confirm();
      expect(
        [nativeCoin.send, nativeCoin.swap].flatMap(({mock}) => mock.calls),
      ).toHaveLength(1);
      expect(nativeCoin[method]).toHaveBeenCalledWith(
        expect.objectContaining({amount: '2'}),
      );
    },
  );
});

describe('removing the delegation of an account', () => {
  const removal = nativeCoin => {
    getCoin.mockResolvedValue(nativeCoin);
    return makeStore()
      .dispatch(revokeDelegation({coinId: 'eth'}))
      .unwrap();
  };

  // "Failed" would make the user pay the fee a second time.
  it('is not called failed when only the answer was lost', async () => {
    const waitForConfirmation = jest.fn();
    await expect(
      removal({
        waitForConfirmation,
        revokeDelegation: async () => {
          throw markMaybeSent(new Error('request timeout'), HASH);
        },
      }),
    ).resolves.toEqual({status: 'maybeSent'});
    expect(waitForConfirmation).not.toHaveBeenCalled();
    // The node said no: nothing was sent.
    await expect(
      removal({
        revokeDelegation: async () => {
          throw new Error('insufficient funds for gas');
        },
      }),
    ).rejects.toMatchObject({message: 'insufficient funds for gas'});
  });
});

describe('sendFunds phrase', () => {
  const adaCoin = {
    _id: 'ada',
    chain_name: 'cardano',
    type: 'coin',
    address: 'addr1second',
    symbol: 'ADA',
  };
  const second = {
    clientId: 'client2',
    phrase: 'second words',
    coins: [adaCoin],
  };
  const makeTwoWalletStore = isExchange =>
    configureMockStore([thunk])({
      ...makeStore().getState(),
      wallets: {
        allWallets: [{...wallet, phrase: 'active words'}, second],
        currentWalletClientId: 'client1',
      },
      currentTransfer: {transferData: isExchange ? ORDER : {}},
    });
  const phraseUsed = async txData => {
    const nativeCoin = {send: jest.fn(async () => null)};
    getCoin.mockResolvedValue(nativeCoin);
    await makeTwoWalletStore(txData.isExchange).dispatch(
      sendFunds({currentCoin: adaCoin, to: TO, amount: '1', ...txData}),
    );
    return nativeCoin.send.mock.calls[0][0].phrase;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
    console.log.mockRestore();
  });

  it('is the phrase of the wallet the swap pays from, not of the active one', async () => {
    await expect(
      phraseUsed({
        isExchange: true,
        currentWallet: second,
        phrase: 'active words',
      }),
    ).resolves.toBe('second words');
  });

  it('comes from the stored wallet when the screen holds a copy without it', async () => {
    await expect(
      phraseUsed({
        isExchange: true,
        currentWallet: {clientId: 'client2', coins: [adaCoin]},
      }),
    ).resolves.toBe('second words');
  });

  it('comes from the wallet that holds the coin when no wallet is named', async () => {
    await expect(phraseUsed({currentWallet: null})).resolves.toBe(
      'second words',
    );
  });

  it('comes from the active wallet when it holds the coin', async () => {
    await expect(
      phraseUsed({currentCoin: atomCoin, currentWallet: null}),
    ).resolves.toBe('active words');
  });
});

// The open wallet signed and paid in place of the one that was not there.
describe('sendFunds never pays from another account', () => {
  const KEY_1 = `0x${'11'.repeat(32)}`;
  const KEY_2 = `0x${'22'.repeat(32)}`;
  const ONE = ethers.computeAddress(KEY_1);
  const TWO = ethers.computeAddress(KEY_2);
  const run = async (allWallets, txData) => {
    const nativeCoin = {
      send: jest.fn(async () => null),
      sendBatchTransaction: jest.fn(async () => null),
    };
    getCoin.mockResolvedValue(nativeCoin);
    await configureMockStore([thunk])({
      ...makeStore().getState(),
      wallets: {allWallets, currentWalletClientId: allWallets[0].clientId},
    }).dispatch(sendFunds({to: TO, amount: '1', ...txData}));
    return nativeCoin;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
    console.log.mockRestore();
  });

  it('stops a sale whose wallet was hidden meanwhile', async () => {
    const coin = {...ethCoin, address: TWO};
    const hidden = {
      clientId: 'client2',
      walletName: 'Second',
      coins: [coin],
      hideSettings: {isHidden: true},
    };
    const nativeCoin = await run([wallet, hidden], {currentCoin: coin});

    expect(getCoin).not.toHaveBeenCalled();
    expect(nativeCoin.send).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'errorToast',
        title: 'Transaction not sent',
        message: PAYING_WALLET_MISSING_MESSAGE,
      }),
    );
  });

  const twoAccounts = {
    ...ethCoin,
    address: ONE,
    privateKey: KEY_1,
    deriveAddresses: [
      {address: ONE, privateKey: KEY_1},
      {address: TWO, privateKey: KEY_2},
    ],
  };
  const batchOf = address => ({
    currentCoin: {...ethCoin, address},
    isBatchTransaction: true,
    calls: [{to: TO, value: '1', data: '0x'}],
    transactionsData: [
      {
        transactionId: 't1',
        wallet_id: 'client1',
        coinInfo: {...ethCoin, address},
        transferData: {amount: '1'},
      },
    ],
  });

  it('signs a batch with the key of its own account', async () => {
    await run([{...wallet, coins: [twoAccounts]}], batchOf(TWO));

    expect(getCoin).toHaveBeenCalledTimes(1);
    expect(getCoin.mock.calls[0][1]).toMatchObject({
      address: TWO,
      privateKey: KEY_2,
    });
  });

  it('stops a batch whose account is not in the wallet any more', async () => {
    const nativeCoin = await run(
      [{...wallet, coins: [{...ethCoin, address: ONE, privateKey: KEY_1}]}],
      batchOf(TWO),
    );

    expect(nativeCoin.sendBatchTransaction).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Transaction not sent',
        message: BATCH_ACCOUNT_MISSING_MESSAGE,
      }),
    );
  });
});

// The network of the coin is not one this app knows: nothing can be sent. The
// loading sign goes, and the user is told.
describe('a coin whose network cannot be loaded', () => {
  const lostCoin = {...ethCoin, _id: 'lost', chain_name: 'no_such_network'};
  const storeWithLostCoin = () =>
    configureMockStore([thunk])({
      wallets: {
        allWallets: [{...wallet, coins: [lostCoin], selectedCoin: 'lost'}],
        currentWalletClientId: 'client1',
      },
      settings: {localCurrency: 'USD'},
      currentTransfer: {transferData: {}},
      customRpc: {},
    });
  const loadingOf = (store, name) =>
    store
      .getActions()
      .filter(({type}) => type === `currentTransfer/${name}`)
      .map(({payload}) => payload);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it.each([
    ['a payment', {}],
    ['a swap', {isExchange: true}],
    ['a stake', {isCreateStaking: true}],
  ])('ends the loading of %s and says nothing was sent', async (_, extra) => {
    const store = storeWithLostCoin();
    const onSent = jest.fn();
    await store.dispatch(
      sendFunds({
        currentCoin: lostCoin,
        currentWallet: wallet,
        to: TO,
        amount: '1',
        onSent,
        ...extra,
      }),
    );
    expect(loadingOf(store, 'setCurrentTransferSubmitting')).toEqual([
      true,
      false,
    ]);
    expect(showToast.mock.calls).toEqual([
      [
        {
          type: 'errorToast',
          title: 'Transaction not sent',
          message: NETWORK_NOT_AVAILABLE_MESSAGE,
        },
      ],
    ]);
    // Not a payment that was tried: no warning about a second one, and a
    // scheduled payment stays due.
    expect(failedRecorded(store)).toBe(false);
    expect(onSent).not.toHaveBeenCalled();
    expect(getCoin).not.toHaveBeenCalled();
  });

  it.each([
    ['Speed up', {}, 'setPendingTransferSubmitting', 'Speed up failed'],
    [
      'Cancel',
      {isCancelTransaction: true},
      'setPendingTransferSubmitting',
      'Cancel failed',
    ],
    [
      'Speed up on the update page',
      {isFromUpdateScreen: true},
      'setUpdateTransactionSubmitting',
      'Speed up failed',
    ],
  ])('ends the loading of %s and says why', async (_, payload, flag, title) => {
    const store = storeWithLostCoin();
    await store.dispatch(sendPendingTransactions({nonce: 7, ...payload}));
    expect(loadingOf(store, flag)).toEqual([true, false]);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({title, message: NETWORK_NOT_AVAILABLE_MESSAGE}),
    );
  });
});

// The same signed payment can go out again, for example after a lost answer.
it('lists one payment once, whoever sends it twice', () => {
  const add = (state, hash, extra) =>
    walletsSlice.reducer(
      state,
      addPendingTransactions({key: 'eth', value: {hash, ...extra}}),
    );
  let state = walletsSlice.reducer(undefined, {type: '@@init'});
  state = add(state, '0xAB', {date: 'd1'});
  state = add(state, '0xCD', {date: 'd2'});
  state = add(state, '0xab', {date: 'd3'});
  expect(state.pendingTransactions.eth).toEqual([
    {hash: '0xab', date: 'd3'},
    {hash: '0xCD', date: 'd2'},
  ]);
});
