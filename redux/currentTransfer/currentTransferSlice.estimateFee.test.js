import {configureStore} from '@reduxjs/toolkit';
import {
  calculateEstimateFee,
  currentTransferSlice,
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

describe('calculateEstimateFee: an estimate that finishes late', () => {
  const deferred = () => {
    let resolve;
    const promise = new Promise(r => {
      resolve = r;
    });
    return {promise, resolve};
  };
  const estimate = store =>
    store.dispatch(
      calculateEstimateFee({
        fromAddress: 'from',
        toAddress: 'to',
        amount: '10',
        currentCoin: trx,
      }),
    );

  it('never overwrites the result of a newer estimate', async () => {
    const older = deferred();
    const newer = deferred();
    const getEstimateFee = jest
      .fn()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    getNativeCoin.mockResolvedValue({getEstimateFee});
    const store = makeStore();

    const first = estimate(store);
    const second = estimate(store);
    await new Promise(setImmediate);
    newer.resolve({fee: '0.5'});
    await second;
    older.resolve({fee: '0.9'});
    await first;

    expect(store.getState().currentTransfer.transferData.transactionFee).toBe(
      '0.5',
    );
  });

  it('drops a result that arrives after the draft was replaced', async () => {
    const late = deferred();
    getNativeCoin.mockResolvedValue({getEstimateFee: () => late.promise});
    const store = makeStore();

    const pending = estimate(store);
    store.dispatch(
      currentTransferSlice.actions.updateCurrentTransferData({
        currentCoin: trx,
        amount: '20',
      }),
    );
    late.resolve({fee: '0.9'});
    await pending;

    expect(store.getState().currentTransfer.transferData.transactionFee).toBe(
      0,
    );
  });
});
