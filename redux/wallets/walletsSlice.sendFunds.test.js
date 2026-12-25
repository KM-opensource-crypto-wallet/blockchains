/**
 * sendFunds: what the user is told after a send. A broadcast whose answer was
 * lost may still have reached the network, so it is never called failed; a
 * refusal before signing shows its own text; the success message names the
 * amount that was signed.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.sendFunds.test.js
 */
import {thunk} from 'redux-thunk';
import configureMockStore from 'redux-mock-store';
import {
  searchCoinFromCurrency,
  sendFunds,
  sendPendingTransactions,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {showToast} from 'utils/toast';
import {
  MAYBE_SENT_MESSAGE,
  MAYBE_SENT_TITLE,
  markMaybeSent,
  notSentError,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {SWAP_QUOTE_EXPIRED_ERROR} from 'dok-wallet-blockchain-networks/helper';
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

// A swap can pay from another wallet than the active one. ADA and RUNE sign
// with the phrase they are given, so it must be the paying wallet's.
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
  const makeTwoWalletStore = () =>
    configureMockStore([thunk])({
      ...makeStore().getState(),
      wallets: {
        allWallets: [{...wallet, phrase: 'active words'}, second],
        currentWalletClientId: 'client1',
      },
    });
  const phraseUsed = async txData => {
    const nativeCoin = {send: jest.fn(async () => null)};
    getCoin.mockResolvedValue(nativeCoin);
    await makeTwoWalletStore().dispatch(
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

  it('comes from the active wallet when no wallet is named', async () => {
    await expect(phraseUsed({currentWallet: null})).resolves.toBe(
      'active words',
    );
  });
});
