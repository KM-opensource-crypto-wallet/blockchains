import {configureStore} from '@reduxjs/toolkit';
import {
  calculateEstimateFee,
  currentTransferSlice,
  updateCurrentTransferData,
  updateFees,
} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice';
import {getNativeCoin} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {showToast} from 'utils/toast';

// The chain estimate is the boundary under test: whatever getEstimateFee
// returns is what the Transfer screen's amount is clamped against.
jest.mock('dok-wallet-blockchain-networks/service/wallet.service', () => ({
  fetchBatchTransactionBalances: jest.fn(),
  getNativeCoin: jest.fn(),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

// DOKWALLET-WALLET-WEB-1J: TRX Max right after a TRC20 send. The cached TRX
// balance still says 100; the energy that send burned left 80 on chain.
const trx = {
  _id: 'trx',
  chain_name: 'tron',
  chain_symbol: 'TRX',
  symbol: 'TRX',
  type: 'coin',
  totalAmount: '100',
};

const initial = currentTransferSlice.getInitialState();

const makeStore = () =>
  configureStore({
    reducer: {
      currentTransfer: currentTransferSlice.reducer,
      wallets: (state = {allWallets: []}) => state,
      cryptoProvider: (state = {}) => state,
    },
    preloadedState: {
      currentTransfer: {
        ...initial,
        transferData: {
          ...initial.transferData,
          currentCoin: trx,
          amount: '100',
          initialAmount: '100',
          isSendFunds: true,
        },
      },
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware({serializableCheck: false, immutableCheck: false}),
  });

const estimateWith = async estimate => {
  getNativeCoin.mockResolvedValue({
    getEstimateFee: jest.fn(async () => estimate),
  });
  const store = makeStore();
  await store.dispatch(
    calculateEstimateFee({
      fromAddress: 'from',
      toAddress: 'to',
      amount: '100',
      currentCoin: trx,
    }),
  );
  return store.getState().currentTransfer.transferData;
};

describe('calculateEstimateFee: sending the whole balance', () => {
  it('clamps to the live spendable balance the chain reports', async () => {
    const transfer = await estimateWith({fee: '0.5', spendableBalance: '80'});

    expect(transfer.amount).toBe('79.5');
    expect(transfer.isMax).toBe(true);
  });

  it('clamps to the cached balance when the chain reports none', async () => {
    const transfer = await estimateWith({fee: '0.5'});

    expect(transfer.amount).toBe('99.5');
    expect(transfer.isMax).toBe(true);
  });
});

describe('calculateEstimateFee: a balance that cannot cover the fee', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ['below the fee', '0.5'],
    ['exactly the fee', '1.1'],
  ])(
    'reports insufficient balance instead of a Max of zero or less (%s)',
    async (_, spendableBalance) => {
      const transfer = await estimateWith({fee: '1.1', spendableBalance});

      // The requested amount stays; nothing <= 0 reaches the transfer.
      expect(transfer.amount).toBe('100');
      expect(transfer.success).toBe(false);
      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({type: 'errorToast', title: 'Low Balance'}),
      );
    },
  );
});

// A typed amount is the most a send may sign: the fee can lower it, never
// raise it above what was typed. Only Max follows the fee both ways.
const eth = {
  _id: 'eth',
  chain_name: 'ethereum',
  chain_symbol: 'ETH',
  symbol: 'ETH',
  type: 'coin',
  totalAmount: '1',
};

const makeSendStore = typed =>
  configureStore({
    reducer: {
      currentTransfer: currentTransferSlice.reducer,
      wallets: (state = {allWallets: []}) => state,
      cryptoProvider: (state = {}) => state,
    },
    preloadedState: {
      currentTransfer: {
        ...initial,
        transferData: {
          ...initial.transferData,
          currentCoin: eth,
          amount: typed,
          initialAmount: typed,
          isSendFunds: true,
          estimateGas: 21000n,
          currencyRate: '0',
        },
      },
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware({serializableCheck: false, immutableCheck: false}),
  });

const estimatePayload = amount => ({
  fromAddress: 'from',
  toAddress: 'to',
  amount,
});

// One getEstimateFee answer per call, each released by the test.
const deferredEstimates = () => {
  const pending = [];
  getNativeCoin.mockResolvedValue({
    getEstimateFee: jest.fn(
      () =>
        new Promise(resolve => {
          pending.push(resolve);
        }),
    ),
  });
  return pending;
};

const flush = () => new Promise(resolve => setImmediate(resolve));

describe('calculateEstimateFee: the typed amount is a ceiling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('goes back to the typed amount when the fee falls, never above it', async () => {
    const store = makeSendStore('0.99');
    getNativeCoin.mockResolvedValue({
      getEstimateFee: jest
        .fn()
        .mockResolvedValueOnce({fee: '0.02'})
        .mockResolvedValueOnce({fee: '0.001'}),
    });

    await store.dispatch(calculateEstimateFee(estimatePayload('0.99')));
    let transfer = store.getState().currentTransfer.transferData;
    expect(transfer.amount).toBe('0.98');
    expect(transfer.isMax).toBe(true);

    await store.dispatch(calculateEstimateFee(estimatePayload('0.98')));
    transfer = store.getState().currentTransfer.transferData;
    expect(transfer.amount).toBe('0.99');
    expect(transfer.isMax).toBe(false);
  });

  it('keeps Max following the fee both ways', async () => {
    const store = makeSendStore('1');
    getNativeCoin.mockResolvedValue({
      getEstimateFee: jest
        .fn()
        .mockResolvedValueOnce({fee: '0.02'})
        .mockResolvedValueOnce({fee: '0.001'}),
    });

    await store.dispatch(calculateEstimateFee(estimatePayload('1')));
    expect(store.getState().currentTransfer.transferData.amount).toBe('0.98');

    await store.dispatch(calculateEstimateFee(estimatePayload('0.98')));
    const transfer = store.getState().currentTransfer.transferData;
    expect(transfer.amount).toBe('0.999');
    expect(transfer.isMax).toBe(true);
  });

  it('applies the same ceiling to a custom fee', () => {
    const store = makeSendStore('0.99');

    // 1000 gwei x 21000 gas = 0.021 ETH
    store.dispatch(
      updateFees({gasPrice: '1000', convertedChainName: 'ethereum'}),
    );
    let transfer = store.getState().currentTransfer.transferData;
    expect(transfer.amount).toBe('0.979');
    expect(transfer.isMax).toBe(true);

    // 10 gwei x 21000 gas = 0.00021 ETH
    store.dispatch(
      updateFees({gasPrice: '10', convertedChainName: 'ethereum'}),
    );
    transfer = store.getState().currentTransfer.transferData;
    expect(transfer.amount).toBe('0.99');
    expect(transfer.isMax).toBe(false);
  });
});

describe('calculateEstimateFee: answers that arrive late', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('drops the answer of an earlier form once a new transfer started', async () => {
    const answers = deferredEstimates();
    const store = makeSendStore('0.999');

    const first = store.dispatch(
      calculateEstimateFee(estimatePayload('0.999')),
    );
    await flush();
    // The user goes back, types a small amount and goes on.
    store.dispatch(
      updateCurrentTransferData({
        currentCoin: eth,
        amount: '0.1',
        initialAmount: '0.1',
        isSendFunds: true,
        estimateGas: 21000n,
      }),
    );
    const second = store.dispatch(calculateEstimateFee(estimatePayload('0.1')));
    await flush();
    answers[1]({fee: '0.002'});
    await second;
    // The first estimate lands last, with the amount of the earlier form.
    answers[0]({fee: '0.02'});
    expect(await first.unwrap()).toBeNull();

    const transfer = store.getState().currentTransfer.transferData;
    expect(transfer.amount).toBe('0.1');
    expect(transfer.transactionFee).toBe('0.002');
    expect(transfer.isMax).toBe(false);
  });

  it('keeps the newest fee when an older estimate answers after it', async () => {
    const answers = deferredEstimates();
    const store = makeSendStore('0.5');

    const older = store.dispatch(calculateEstimateFee(estimatePayload('0.5')));
    await flush();
    const newer = store.dispatch(calculateEstimateFee(estimatePayload('0.5')));
    await flush();
    answers[1]({fee: '0.003'});
    await newer;
    answers[0]({fee: '0.009'});
    await older;

    expect(store.getState().currentTransfer.transferData.transactionFee).toBe(
      '0.003',
    );
  });

  it('does not report an error for an estimate that is out of date', async () => {
    const answers = [];
    getNativeCoin.mockResolvedValue({
      getEstimateFee: jest.fn(
        () =>
          new Promise((resolve, reject) => {
            answers.push({resolve, reject});
          }),
      ),
    });
    const store = makeSendStore('0.5');

    const older = store.dispatch(calculateEstimateFee(estimatePayload('0.5')));
    await flush();
    const newer = store.dispatch(calculateEstimateFee(estimatePayload('0.5')));
    await flush();
    answers[1].resolve({fee: '0.003'});
    await newer;
    answers[0].reject(new Error('Insufficient balance to pay the network fee'));
    await older;

    expect(store.getState().currentTransfer.transferData.success).toBe(true);
    expect(showToast).not.toHaveBeenCalled();
  });
});

// Max (`sendsAll`, set by the send form) is the whole balance as it is when
// the fee is worked out, not the balance when Max was tapped; a typed amount
// stays a ceiling.
describe('calculateEstimateFee: Max and a balance that grew', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const estimateFor = async ({coin = trx, typed = '100', sendsAll}, answer) => {
    getNativeCoin.mockResolvedValue({
      getEstimateFee: jest.fn(async () => answer),
    });
    const store = configureStore({
      reducer: {
        currentTransfer: currentTransferSlice.reducer,
        wallets: (state = {allWallets: []}) => state,
        cryptoProvider: (state = {}) => state,
      },
      preloadedState: {
        currentTransfer: {
          ...initial,
          transferData: {
            ...initial.transferData,
            currentCoin: coin,
            amount: typed,
            initialAmount: typed,
            isSendFunds: true,
            sendsAll,
          },
        },
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware({serializableCheck: false, immutableCheck: false}),
    });
    await store.dispatch(
      calculateEstimateFee({
        fromAddress: 'from',
        toAddress: 'to',
        amount: typed,
      }),
    );
    return store.getState().currentTransfer.transferData;
  };

  it('follows the balance up for Max', async () => {
    const transfer = await estimateFor(
      {sendsAll: true},
      {fee: '2', spendableBalance: '200'},
    );

    expect(transfer.amount).toBe('198');
    expect(transfer.isMax).toBe(true);
  });

  it('keeps a typed amount when the balance grew', async () => {
    const transfer = await estimateFor(
      {sendsAll: false},
      {fee: '2', spendableBalance: '200'},
    );

    expect(transfer.amount).toBe('100');
    expect(transfer.isMax).toBe(false);
  });

  it("leaves the coin's reserve for Max", async () => {
    const transfer = await estimateFor(
      {coin: {...trx, minimumBalance: '1'}, typed: '99', sendsAll: true},
      {fee: '0.5', spendableBalance: '200'},
    );

    expect(transfer.amount).toBe('199');
    expect(transfer.isMax).toBe(false);
  });
});

// Polkadot refuses a payment that would leave a rest the network removes. Max
// leaves none, so the chain must know that it is Max; the refusal is shown on
// the Transfer screen.
describe('calculateEstimateFee: a chain that checks what is left', () => {
  const estimateDot = async (transferData, getEstimateFee) => {
    getNativeCoin.mockResolvedValue({getEstimateFee});
    const store = makeStore();
    store.dispatch(
      updateCurrentTransferData({
        currentCoin: {...trx, chain_name: 'polkadot', symbol: 'DOT'},
        amount: '100',
        ...transferData,
      }),
    );
    await store.dispatch(
      calculateEstimateFee({fromAddress: 'from', toAddress: 'to', amount: '1'}),
    );
    return store.getState().currentTransfer.transferData;
  };

  it('tells the chain whether everything is sent', async () => {
    const getEstimateFee = jest.fn(async () => ({fee: '0.001'}));
    await estimateDot({sendsAll: true}, getEstimateFee);
    // A swap or a scheduled payment after a Max send.
    await estimateDot({}, getEstimateFee);

    expect(
      getEstimateFee.mock.calls.map(([payload]) => payload.sendsAll),
    ).toEqual([true, false]);
  });

  it('shows why the payment was refused', async () => {
    const message = 'The payment would leave less than 0.01 DOT';
    const transfer = await estimateDot({}, async () => {
      throw new Error(message);
    });

    expect(transfer).toMatchObject({success: false, customError: message});
  });
});
