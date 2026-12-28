import {configureStore} from '@reduxjs/toolkit';
import {
  currentTransferSlice,
  fetchTokenTransferFee,
  updateCurrentTransferData,
} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice';
import {getNativeCoin} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {
  getShownTransfer,
  hasTransferChanged,
} from 'dok-wallet-blockchain-networks/helper/transferConfirm';

jest.mock('dok-wallet-blockchain-networks/service/wallet.service', () => ({
  fetchBatchTransactionBalances: jest.fn(),
  getNativeCoin: jest.fn(),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

const token = {
  _id: 'usdt',
  chain_name: 'ethereum',
  chain_symbol: 'ETH',
  symbol: 'USDT',
  type: 'token',
  address: '0xme',
  contractAddress: '0xtoken',
};
const FEE = {tokenFee: '2', receiverGets: '98'};

const makeStore = (transferData, wallets = {allWallets: []}) => {
  const store = configureStore({
    reducer: {
      currentTransfer: currentTransferSlice.reducer,
      wallets: (state = wallets) => state,
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware({serializableCheck: false, immutableCheck: false}),
  });
  store.dispatch(
    updateCurrentTransferData({
      toAddress: '0xto',
      amount: '100',
      currentCoin: token,
      ...transferData,
    }),
  );
  return store;
};
const tokenFeeOf = store =>
  store.getState().currentTransfer.transferData.tokenTransferFee;

describe('fetchTokenTransferFee', () => {
  let read;
  beforeEach(() => {
    read = jest.fn(async () => FEE);
    getNativeCoin.mockReset().mockResolvedValue({getTokenTransferFee: read});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  it('keeps the token fee of the payment on screen', async () => {
    const store = makeStore();
    await store.dispatch(fetchTokenTransferFee());
    expect(read).toHaveBeenCalledWith({
      from: '0xme',
      to: '0xto',
      amount: '100',
    });
    expect(tokenFeeOf(store)).toEqual(FEE);
  });

  it('asks for the wallet that pays, not for the open one', async () => {
    const paying = {clientId: 'w2', coins: [token]};
    const store = makeStore(undefined, {
      allWallets: [{clientId: 'open', coins: []}, paying],
      currentWalletClientId: 'open',
    });
    await store.dispatch(fetchTokenTransferFee());
    expect(getNativeCoin.mock.calls[0][2]).toBe(paying);
  });

  it('asks for a Tron token too', async () => {
    const store = makeStore({currentCoin: {...token, chain_name: 'tron'}});
    await store.dispatch(fetchTokenTransferFee());
    expect(tokenFeeOf(store)).toEqual(FEE);
  });

  it.each([
    ['a coin', {currentCoin: {...token, type: 'coin'}}],
    ['another network', {currentCoin: {...token, chain_name: 'solana'}}],
    ['a swap', {swapData: {to: '0x1'}}],
    ['a batch', {calls: [{to: '0x1'}]}],
  ])('asks nothing for %s', async (_, transferData) => {
    const store = makeStore(transferData);
    await store.dispatch(fetchTokenTransferFee());
    expect(getNativeCoin).not.toHaveBeenCalled();
    expect(tokenFeeOf(store)).toBeNull();
  });

  it('shows nothing when the answer is not clear or the read fails', async () => {
    const store = makeStore();
    read.mockResolvedValueOnce(null);
    await store.dispatch(fetchTokenTransferFee());
    expect(tokenFeeOf(store)).toBeNull();
    read.mockRejectedValueOnce(new Error('offline'));
    const result = await store.dispatch(fetchTokenTransferFee());
    expect(result.type).toBe(fetchTokenTransferFee.fulfilled.type);
    expect(tokenFeeOf(store)).toBeNull();
  });

  it('drops the answer to an earlier payment', async () => {
    const store = makeStore();
    let answer;
    read.mockImplementationOnce(() => new Promise(r => (answer = r)));
    const first = store.dispatch(fetchTokenTransferFee());
    store.dispatch(
      updateCurrentTransferData({
        toAddress: '0xother',
        amount: '5',
        currentCoin: token,
      }),
    );
    await Promise.resolve();
    await new Promise(r => setTimeout(r, 0));
    answer(FEE);
    await first;
    expect(tokenFeeOf(store)).toBeNull();
  });

  // The rows can appear while the password is asked: the user confirmed a
  // screen without them, so the payment must be confirmed again.
  it('counts as a change after Confirm', async () => {
    const store = makeStore();
    const read1 = () =>
      getShownTransfer(store.getState(), {sendsTransferAmount: true});
    const confirmed = read1();
    expect(hasTransferChanged(confirmed, read1())).toBe(false);
    await store.dispatch(fetchTokenTransferFee());
    expect(hasTransferChanged(confirmed, read1())).toBe(true);
    expect(hasTransferChanged(read1(), read1())).toBe(false);
  });
});
