import {
  clearWalletConnectTransactionData,
  closeWalletConnectRequestForTopic,
  setReduxStoreLoaded,
  setWalletConnectRequestData,
  setWalletConnectRequestModal,
  setWalletConnectTransactionData,
  setWalletConnectTransactionModal,
  walletConnectSlice,
} from 'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice';

const reducer = walletConnectSlice.reducer;
const request = id => ({id, method: 'eth_sendTransaction', params: [{}]});

describe('walletConnectSlice.clearWalletConnectTransactionData', () => {
  it('clears the pending request when the id matches', () => {
    let state = reducer(undefined, setWalletConnectTransactionData(request(7)));
    expect(state.transactionRequestData.id).toBe(7);
    expect(state.transactionModalVisible).toBe(true);

    state = reducer(state, clearWalletConnectTransactionData({id: 7}));
    expect(state.transactionRequestData).toBeNull();
  });

  it('leaves a different pending request untouched', () => {
    let state = reducer(undefined, setWalletConnectTransactionData(request(7)));
    state = reducer(state, clearWalletConnectTransactionData({id: 8}));
    expect(state.transactionRequestData.id).toBe(7);
  });

  it('clears unconditionally when no id is given', () => {
    let state = reducer(undefined, setWalletConnectTransactionData(request(7)));
    state = reducer(state, clearWalletConnectTransactionData());
    expect(state.transactionRequestData).toBeNull();
  });

  it('does not touch the visibility flag, which the modal owns', () => {
    let state = reducer(undefined, setWalletConnectTransactionData(request(7)));
    state = reducer(state, setWalletConnectTransactionModal(false));
    expect(state.transactionRequestData.id).toBe(7);
    state = reducer(state, clearWalletConnectTransactionData({id: 7}));
    expect(state.transactionModalVisible).toBe(false);
  });
});

// A session that ends takes only its own request with it.
describe('walletConnectSlice.closeWalletConnectRequestForTopic', () => {
  const onScreen = topic =>
    [
      setReduxStoreLoaded(true),
      setWalletConnectRequestModal(true),
      setWalletConnectRequestData({id: 3, name: 'Other site'}),
      setWalletConnectTransactionData({...request(7), topic}),
    ].reduce(reducer, undefined);

  it('closes the request of the session that ended', () => {
    const state = reducer(
      onScreen('topic-a'),
      closeWalletConnectRequestForTopic('topic-a'),
    );
    expect(state.transactionRequestData).toBeNull();
    expect(state.transactionModalVisible).toBe(false);
  });

  it('leaves another session’s request, the connection prompt and the app flags alone', () => {
    const before = onScreen('topic-b');
    for (const topic of ['topic-a', undefined, null]) {
      expect(reducer(before, closeWalletConnectRequestForTopic(topic))).toEqual(
        before,
      );
    }
    const state = reducer(before, closeWalletConnectRequestForTopic('topic-b'));
    expect(state.requestedModalVisible).toBe(true);
    expect(state.requestData).toEqual({id: 3, name: 'Other site'});
    expect(state.isReduxStoreLoaded).toBe(true);
  });
});
