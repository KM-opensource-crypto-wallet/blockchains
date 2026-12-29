import {ethers} from 'ethers';
import {configureStore} from '@reduxjs/toolkit';
import {
  calculateEstimateFee,
  currentTransferSlice,
  keepShownFees,
  setCurrentTransferCustomError,
  setCurrentTransferData,
  setCurrentTransferSuccess,
  updateCurrentTransferData,
  updateFees,
} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice';
import {
  getBalanceForNativeCoin,
  PAYING_WALLET_MISSING_MESSAGE,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {getNativeCoin} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {getOrderFundsProblem} from 'dok-wallet-blockchain-networks/helper/orderFunds';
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

// Nodes refuse an output below their limit, and with it the whole payment.
describe('calculateEstimateFee: a very small payment of a Bitcoin type', () => {
  const estimate = async (
    amount,
    {chain_name = 'bitcoin', spendableBalance = '1'} = {},
  ) => {
    getNativeCoin.mockResolvedValue({
      getEstimateFee: jest.fn(async () => ({
        fee: '0.000002',
        spendableBalance,
      })),
    });
    const store = makeStore();
    store.dispatch(
      setCurrentTransferData({
        currentCoin: {
          ...trx,
          chain_name,
          symbol: 'BTC',
          decimal: 8,
          totalAmount: '1',
        },
        amount,
        initialAmount: amount,
      }),
    );
    await store.dispatch(calculateEstimateFee({toAddress: 'to', amount}));
    return store.getState().currentTransfer.transferData;
  };
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => console.error.mockRestore());

  it.each([
    ['typed too small', '0.00000545', 'bitcoin', '0.00000546'],
    ['a Litecoin one', '0.0000054', 'litecoin', '0.0000546'],
    ['a Dogecoin one', '0.000006', 'dogecoin', '0.01'],
  ])('is stopped: %s', async (_, amount, chain_name, smallest) => {
    const transfer = await estimate(amount, {chain_name});
    expect(transfer.success).toBe(false);
    expect(transfer.customError).toBe(
      `The smallest payment this wallet sends is ${smallest} BTC.`,
    );
  });

  it('is stopped when only the fee makes it too small', async () => {
    await expect(
      estimate('0.000007', {spendableBalance: '0.00000746'}),
    ).resolves.toMatchObject({success: true, amount: '0.00000546'});
    await expect(
      estimate('0.000007', {spendableBalance: '0.00000745'}),
    ).resolves.toMatchObject({success: false, amount: '0.000007'});
  });

  it('goes through at the limit', async () => {
    await expect(estimate('0.00000546')).resolves.toMatchObject({
      success: true,
      amount: '0.00000546',
    });
  });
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

  // Bitcoin reads the coins once; a refresh prices the same payment again.
  it('keeps what the coins hold until they are read again', async () => {
    const store = makeSendStore('0.99');
    getNativeCoin.mockResolvedValue({
      getEstimateFee: jest
        .fn()
        .mockResolvedValueOnce({
          fee: '0.01',
          estimateGas: 110,
          spendableBalance: '0.9',
        })
        .mockResolvedValueOnce({fee: '0.02', estimateGas: 110})
        .mockResolvedValueOnce({fee: '0.02', estimateGas: 110}),
    });
    const transfer = () => store.getState().currentTransfer.transferData;

    await store.dispatch(calculateEstimateFee(estimatePayload('0.99')));
    expect(transfer().amount).toBe('0.89');
    await store.dispatch(
      calculateEstimateFee({...estimatePayload('0.89'), estimateGas: 110}),
    );
    expect(transfer().amount).toBe('0.88');
    // A custom fee: 0.03 for the 110.
    store.dispatch(
      updateFees({
        gasPrice: String(0.03e8 / 110),
        convertedChainName: 'bitcoin',
      }),
    );
    expect(Number(transfer().amount)).toBeCloseTo(0.87);
    // Read anew, nothing said: the balance of the coin counts again.
    await store.dispatch(calculateEstimateFee(estimatePayload('0.87')));
    expect(transfer().amount).toBe('0.98');
  });

  // An order reads its coins with every estimate. At a lower rate a small coin
  // counts again: an old answer would keep Confirm off.
  it('goes by the last read for an order', async () => {
    const store = makeSendStore('0.99');
    store.dispatch(setCurrentTransferData({isOrder: true, isSendFunds: false}));
    getNativeCoin.mockResolvedValue({
      getEstimateFee: jest
        .fn()
        .mockResolvedValueOnce({
          fee: '0.01',
          estimateGas: 110,
          spendableBalance: '0.9',
        })
        .mockResolvedValueOnce({fee: '0.005', estimateGas: 110}),
    });
    const spendable = () =>
      store.getState().currentTransfer.transferData.spendableBalance;

    await store.dispatch(calculateEstimateFee(estimatePayload('0.99')));
    expect(spendable()).toBe('0.9');
    await store.dispatch(
      calculateEstimateFee({...estimatePayload('0.99'), estimateGas: 110}),
    );
    expect(spendable()).toBeNull();
  });

  it('tells the chain what was typed, also after it was lowered', async () => {
    const getEstimateFee = jest.fn(async () => ({fee: '0.02'}));
    getNativeCoin.mockResolvedValue({getEstimateFee});
    const store = makeSendStore('1');
    await store.dispatch(calculateEstimateFee(estimatePayload('1')));
    await store.dispatch(calculateEstimateFee(estimatePayload('0.98')));
    expect(getEstimateFee).toHaveBeenLastCalledWith(
      expect.objectContaining({amount: '0.98', typedAmount: '1'}),
    );
    store.dispatch(setCurrentTransferData({isOrder: true, isSendFunds: false}));
    await store.dispatch(calculateEstimateFee(estimatePayload('0.98')));
    expect(getEstimateFee.mock.lastCall[0].typedAmount).toBeUndefined();
  });

  // Zcash takes no payment below 5,000 per action; the signer pays that.
  it('shows the lowest fee the network takes', () => {
    const store = makeSendStore('0.5');
    store.dispatch(updateFees({gasPrice: '1000', convertedChainName: 'zcash'}));
    const {transactionFee, gasFee, estimateGas} =
      store.getState().currentTransfer.transferData;
    expect(gasFee).toBe(5000n);
    expect(Number(transactionFee)).toBeCloseTo(
      (5000 * Number(estimateGas)) / 1e8,
      8,
    );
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

// XRP and Stellar keep a part of the balance in the account. The chain reads it
// with each estimate and has taken it off `spendableBalance`.
describe('calculateEstimateFee: what the network keeps back', () => {
  const xrp = {
    _id: 'xrp',
    chain_name: 'ripple',
    chain_symbol: 'XRP',
    symbol: 'XRP',
    type: 'coin',
    totalAmount: '20',
  };
  const estimate = async (transferData, answer) => {
    getNativeCoin.mockResolvedValue({
      getEstimateFee: jest.fn(async () => ({
        fee: '0.00001',
        minimumBalance: '1.2',
        spendableBalance: '18.8',
        ...answer,
      })),
    });
    const store = makeSendStore('1');
    store.dispatch(
      updateCurrentTransferData({
        currentCoin: xrp,
        initialAmount: transferData.amount,
        ...transferData,
      }),
    );
    await store.dispatch(
      calculateEstimateFee({...estimatePayload('1'), currentCoin: xrp}),
    );
    return store.getState().currentTransfer.transferData;
  };

  it.each([
    ['', {}],
    [', once, when the coin holds an older value too', {minimumBalance: '1.2'}],
  ])('takes it off Max%s', async (_, extra) => {
    const transfer = await estimate({
      currentCoin: {...xrp, ...extra},
      amount: '20',
      sendsAll: true,
      isSendFunds: true,
    });
    expect(transfer).toMatchObject({
      amount: '18.79999',
      isMax: true,
      success: true,
    });
  });

  it('leaves a typed amount that fits alone', async () => {
    const transfer = await estimate({amount: '18', isSendFunds: true});
    expect(transfer).toMatchObject({amount: '18', isMax: false, success: true});
  });

  it('says what stays when nothing can be sent', async () => {
    const transfer = await estimate(
      {amount: '1', isSendFunds: true},
      {spendableBalance: '0'},
    );
    expect(transfer).toMatchObject({
      success: false,
      customError:
        'The network keeps 1.2 XRP in this account. You can send up to 0 XRP.',
    });
  });

  // The receiver of an order counts on its amount.
  it('says how much is possible of an order it would have to lower', async () => {
    const tooMuch = await estimate({amount: '19', isOrder: true});
    expect(tooMuch.amount).toBe('19');
    expect(getOrderFundsProblem(tooMuch, '19')).toBe(
      'The network keeps 1.2 XRP in this account. You can send up to 18.79999 XRP.',
    );
    const fits = await estimate({amount: '18', isOrder: true});
    expect(fits.amount).toBe('18');
    expect(getOrderFundsProblem(fits, '18')).toBe('');
  });

  it('shows the reason a chain wrote for the user', async () => {
    getNativeCoin.mockResolvedValue({
      getEstimateFee: async () => {
        throw Object.assign(new Error('A tag is needed.'), {
          userTitle: 'This address needs a tag',
        });
      },
    });
    const store = makeSendStore('1');
    await store.dispatch(calculateEstimateFee(estimatePayload('1')));
    expect(store.getState().currentTransfer.transferData.customError).toBe(
      'A tag is needed.',
    );
  });
});

// A provider waits for the amount of its order: a swap or a sale that does not
// fit with the fee says so with the numbers, and is never paid with less. The
// form stays, so that the user can take a lower fee.
describe('calculateEstimateFee: the payment of an order', () => {
  const swapData = {to: '0xrouter', data: '0x', value: '0x0'};
  const estimate = async ({amount, coin = eth, fee = '0.02', ...transfer}) => {
    const answer = jest.fn(async () => ({fee, estimateGas: '21000'}));
    getNativeCoin.mockResolvedValue({
      getEstimateFee: answer,
      getEstimateSwapFee: answer,
    });
    const store = makeSendStore(amount);
    store.dispatch(
      updateCurrentTransferData({
        currentCoin: coin,
        amount,
        isSendFunds: false,
        isOrder: true,
        ...transfer,
      }),
    );
    await store.dispatch(
      calculateEstimateFee({
        ...estimatePayload(amount),
        currentCoin: coin,
        ...(transfer.swapData && {isExchange: true, selectedCoin: coin}),
      }),
    );
    return store;
  };
  const transferOf = store => store.getState().currentTransfer.transferData;

  it.each([
    ['a deposit address', {}],
    ['a built transaction', {swapData}],
  ])('is not lowered by the fee (%s)', async (_, transfer) => {
    const tooMuch = transferOf(await estimate({amount: '1', ...transfer}));
    expect(tooMuch).toMatchObject({amount: '1', isMax: false, success: true});
    expect(getOrderFundsProblem(tooMuch, '1')).toBe(
      'The balance does not cover the 1 ETH and the network fee of 0.02 ETH. You can send up to 0.98 ETH.',
    );
    const fits = transferOf(await estimate({amount: '0.98', ...transfer}));
    expect(fits).toMatchObject({amount: '0.98', isMax: false, success: true});
    expect(getOrderFundsProblem(fits, '0.98')).toBe('');
  });

  it('of a token only needs the fee in the coin', async () => {
    const usdt = {
      ...eth,
      _id: 'usdt',
      symbol: 'USDT',
      type: 'token',
      contractAddress: '0xusdt',
      totalAmount: '5',
    };
    const store = await estimate({amount: '5', coin: usdt});
    expect(transferOf(store)).toMatchObject({amount: '5', success: true});
    expect(getOrderFundsProblem(transferOf(store), '5')).toBe('');
  });

  // The size of the last try would hold all that was left then.
  it('works out the size of a Bitcoin payment again', async () => {
    const getEstimateFee = jest.fn(async () => ({
      fee: '0.00001',
      estimateGas: 132,
    }));
    getNativeCoin.mockResolvedValue({getEstimateFee});
    const btc = {...eth, _id: 'btc', symbol: 'BTC', chain_name: 'bitcoin'};
    const store = makeSendStore('0.9');
    const ask = async isOrder => {
      store.dispatch(
        updateCurrentTransferData({currentCoin: btc, amount: '0.9', isOrder}),
      );
      await store.dispatch(
        calculateEstimateFee({
          ...estimatePayload('0.9'),
          currentCoin: btc,
          estimateGas: 132,
        }),
      );
      return getEstimateFee.mock.calls.at(-1)[0].estimateGas;
    };
    expect(await ask(true)).toBeNull();
    expect(await ask(false)).toBe(132);
  });

  it('keeps its amount when the user raises the fee', async () => {
    const store = await estimate({amount: '0.98'});
    store.dispatch(
      updateFees({gasPrice: '2000', convertedChainName: 'ethereum'}),
    );
    expect(transferOf(store)).toMatchObject({
      amount: '0.98',
      transactionFee: '0.042',
      isMax: false,
    });
    expect(getOrderFundsProblem(transferOf(store), '0.98')).toMatch(
      /up to 0.958 ETH/,
    );
    // And back to a fee that fits.
    store.dispatch(
      updateFees({gasPrice: '100', convertedChainName: 'ethereum'}),
    );
    expect(getOrderFundsProblem(transferOf(store), '0.98')).toBe('');
  });
});

// 12 TRX of rewards with 2 TRX free: they come in, so nothing limits them.
it('calculateEstimateFee: rewards are not lowered to the free balance', async () => {
  getNativeCoin.mockResolvedValue({
    getEstimateFeeForStakingRewards: jest.fn(async () => ({fee: '0.3'})),
  });
  const store = makeSendStore('1');
  const coin = {...trx, totalAmount: '2'};
  store.dispatch(
    updateCurrentTransferData({
      currentCoin: coin,
      amount: '12',
      isSendFunds: false,
    }),
  );
  await store.dispatch(
    calculateEstimateFee({
      ...estimatePayload('12'),
      currentCoin: coin,
      isStakingRewards: true,
    }),
  );
  expect(store.getState().currentTransfer.transferData).toMatchObject({
    amount: '12',
    transactionFee: '0.3',
    success: true,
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

// The fee is signed into the payment, so it must be the fee of the coin and
// the wallet that pay, not of whatever coin was opened last.
describe('calculateEstimateFee: which coin and wallet the fee is for', () => {
  const KEY_1 = `0x${'11'.repeat(32)}`;
  const KEY_2 = `0x${'22'.repeat(32)}`;
  const ONE = ethers.computeAddress(KEY_1);
  const TWO = ethers.computeAddress(KEY_2);
  const coinOf = (chain_name, symbol, extra) => ({
    _id: symbol,
    chain_name,
    symbol,
    chain_symbol: symbol,
    type: 'coin',
    address: `${symbol}-address`,
    isInWallet: true,
    totalAmount: '10',
    currencyRate: '2',
    ...extra,
  });
  const ETH = coinOf('ethereum', 'ETH', {
    address: ONE,
    privateKey: KEY_1,
    deriveAddresses: [
      {address: ONE, privateKey: KEY_1},
      {address: TWO, privateKey: KEY_2},
    ],
  });
  const BTC = coinOf('bitcoin', 'BTC');
  const open = {
    clientId: 'open',
    walletName: 'Open',
    coins: [ETH, BTC],
    selectedCoin: 'BTC',
  };
  const other = {
    clientId: 'other',
    walletName: 'Other',
    coins: [
      coinOf('ethereum', 'ETH', {address: 'other-eth', currencyRate: '3'}),
    ],
  };

  const estimate = async (
    payload,
    transferData,
    allWallets = [open, other],
    getBalance = async () => 0,
  ) => {
    getNativeCoin.mockResolvedValue({
      chain: {getBalance},
      getEstimateFee: jest.fn(async () => ({fee: '0.5'})),
      getEstimateFeeForBatchTransaction: jest.fn(async () => ({fee: '0.5'})),
    });
    const store = configureStore({
      reducer: {
        currentTransfer: currentTransferSlice.reducer,
        wallets: (state = {}) => state,
        cryptoProvider: (state = {}) => state,
      },
      preloadedState: {
        currentTransfer: initial,
        wallets: {allWallets, currentWalletClientId: 'open'},
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware({serializableCheck: false, immutableCheck: false}),
    });
    store.dispatch(updateCurrentTransferData(transferData));
    const result = await store.dispatch(calculateEstimateFee(payload));
    return {
      result,
      feeBalance: getBalanceForNativeCoin(store.getState()),
      transfer: store.getState().currentTransfer.transferData,
      asked: getNativeCoin.mock.calls.map(([, coin, wallet]) => [
        coin?.symbol,
        coin?.address,
        wallet?.clientId,
      ]),
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  // The confirm screen of a sale names neither coin nor wallet, and another
  // coin is open.
  const saleOf = currentCoin => ({currentCoin, amount: '1'});
  const poll = {
    amount: '1',
    selectedWallet: null,
    selectedCoin: null,
    currentCoin: null,
  };

  it('is the coin of the transfer, not the open one', async () => {
    const {asked, transfer} = await estimate(poll, saleOf(ETH));
    expect(asked).toEqual([['ETH', ONE, 'open']]);
    expect(transfer).toMatchObject({success: true, fiatEstimateFee: '1'});
  });

  it('is the wallet that holds the coin, with its price', async () => {
    const {asked, transfer} = await estimate(poll, saleOf(other.coins[0]));
    expect(asked).toEqual([['ETH', 'other-eth', 'other']]);
    expect(transfer.fiatEstimateFee).toBe('1.5');
  });

  it('is refused when that wallet was hidden meanwhile', async () => {
    const {asked, transfer} = await estimate(poll, saleOf(other.coins[0]), [
      open,
      {...other, hideSettings: {isHidden: true}},
    ]);
    expect(asked).toEqual([]);
    expect(transfer).toMatchObject({
      success: false,
      customError: PAYING_WALLET_MISSING_MESSAGE,
    });
  });

  it('is the account of a batch, with its key', async () => {
    const coinInfo = {...coinOf('ethereum', 'ETH'), address: TWO};
    const transferData = {
      currentCoin: coinInfo,
      isBatchTransaction: true,
      calls: [{}],
      transactionsData: [{coinInfo, wallet_id: 'open'}],
    };
    const {asked, transfer} = await estimate(
      {isBatchTransaction: true, calls: [{}], transferData},
      transferData,
    );
    expect(asked).toEqual([['ETH', TWO, 'open']]);
    expect(getNativeCoin.mock.calls[0][1].privateKey).toBe(KEY_2);
    expect(transfer.success).toBe(true);
  });

  // The wallet shows account 1; the batch is paid by account 2.
  describe('of a batch of tokens', () => {
    const coinInfo = {
      ...coinOf('ethereum', 'USDT', {type: 'token', chain_symbol: 'ETH'}),
      address: TWO,
    };
    const transferData = {
      currentCoin: coinInfo,
      isBatchTransaction: true,
      calls: [{}],
      transactionsData: [{coinInfo, wallet_id: 'open'}],
    };
    const wallets = [
      {
        ...open,
        coins: [
          {...ETH, totalAmount: '7'},
          {...coinInfo, address: ONE},
        ],
      },
    ];
    const batch = getBalance =>
      estimate(
        {isBatchTransaction: true, calls: [{}], transferData},
        transferData,
        wallets,
        getBalance,
      );

    it('has the fee compared with its own balance', async () => {
      const getBalance = jest.fn(async () => '3000000000000000');
      const {feeBalance} = await batch(getBalance);
      expect(getBalance.mock.lastCall[0]).toMatchObject({address: TWO});
      expect(feeBalance).toBe('0.003');
    });

    it('goes by the shown balance when no node answered', async () => {
      const {feeBalance, transfer} = await batch(async () => {
        throw new Error('offline');
      });
      expect(transfer.success).toBe(true);
      expect(feeBalance).toBe('7');
    });

    it('goes by 0 when the network says so', async () => {
      const {feeBalance} = await batch(async () => '0');
      expect(Number(feeBalance)).toBe(0);
    });
  });

  it('stops a swap whose coin was changed after the order was made', async () => {
    const swap = {isExchange: true, amount: '1', selectedWallet: open};
    const changed = await estimate({...swap, selectedCoin: BTC}, saleOf(ETH));
    expect(changed.asked).toEqual([]);
    expect(changed.transfer.success).toBe(false);
    expect(changed.transfer.customError).toMatch(/^The coin of this swap/);

    jest.clearAllMocks();
    const same = await estimate({...swap, selectedCoin: ETH}, saleOf(ETH));
    expect(same.asked).toEqual([['ETH', ONE, 'open']]);
    expect(same.transfer.success).toBe(true);
  });
});

// The confirm screen asks for the fee again every 10 seconds.
describe('calculateEstimateFee: the reason of a failed try', () => {
  const failWith = async (message, payload, before = '') => {
    getNativeCoin.mockResolvedValue({
      getEstimateFee: jest.fn(async () => {
        throw new Error(message);
      }),
    });
    const store = makeStore();
    store.dispatch(setCurrentTransferCustomError(before));
    await store.dispatch(
      calculateEstimateFee({amount: '100', currentCoin: trx, ...payload}),
    );
    return store.getState().currentTransfer.transferData;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  it('is shown once, and stays on the screen without more toasts', async () => {
    const message = 'Insufficient balance to pay the network fee';
    expect((await failWith(message)).customError).toBe(message);
    expect(showToast).toHaveBeenCalledTimes(1);

    const again = await failWith(message, {isRefresh: true});
    expect(again).toMatchObject({success: false, customError: message});
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('is not the one of an earlier try', async () => {
    const transfer = await failWith('socket hang up', {}, 'The memo is wrong');
    expect(transfer).toMatchObject({success: false, customError: ''});
  });

  it.each([
    ['the network cannot be loaded', null],
    ['the network names no fee', {getEstimateFee: async () => ({})}],
  ])('is not the one of an earlier try when %s', async (_, nativeCoin) => {
    getNativeCoin.mockResolvedValue(nativeCoin);
    const store = makeStore();
    store.dispatch(setCurrentTransferCustomError('The memo is wrong'));
    await store.dispatch(
      calculateEstimateFee({amount: '100', currentCoin: trx}),
    );
    expect(store.getState().currentTransfer.transferData).toMatchObject({
      isLoading: false,
      success: false,
      customError: '',
    });
  });
});

// A fee the user chose was replaced by an answer asked for before it.
describe('a chosen fee and an estimate that is still on its way', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    [
      'typed',
      () => updateFees({gasPrice: '7', convertedChainName: 'ethereum'}),
    ],
    ['kept', () => keepShownFees()],
  ])('keeps the %s fee', async (_, action) => {
    const answers = deferredEstimates();
    const store = makeSendStore('0.5');
    const first = store.dispatch(calculateEstimateFee(estimatePayload('0.5')));
    await flush();
    answers[0]({fee: '0.002', gasFee: 1n, estimateGas: 21000n});
    await first;

    const late = store.dispatch(calculateEstimateFee(estimatePayload('0.5')));
    await flush();
    store.dispatch(action());
    const chosen = store.getState().currentTransfer.transferData;
    expect(chosen).toMatchObject({isLoading: false, success: true});
    answers[1]({fee: '0.009', gasFee: 9n, estimateGas: 21000n});
    await late;

    const after = store.getState().currentTransfer.transferData;
    expect(after.transactionFee).toBe(chosen.transactionFee);
    expect(after.gasFee).toBe(chosen.gasFee);
    expect(after).toMatchObject({isLoading: false, success: true});
  });

  // Choosing a fee must not make a failed estimate look good.
  it('does not turn a failed estimate into a good one', () => {
    const store = makeSendStore('0.5');
    store.dispatch(setCurrentTransferSuccess(false));
    store.dispatch(keepShownFees());
    expect(store.getState().currentTransfer.transferData.success).toBe(false);
  });
});
