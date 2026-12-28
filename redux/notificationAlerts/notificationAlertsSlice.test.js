/**
 * The owner id of the transaction notifications.
 *   npx jest dok-wallet-blockchain-networks/redux/notificationAlerts
 */
jest.mock('../../service/dokApi', () => ({
  createSubscription: jest.fn(),
  updateSubscription: jest.fn(),
  deleteSubscription: jest.fn(),
  deleteSubscriptionsBulk: jest.fn(),
  getSubscriptionsByUser: jest.fn(),
}));
jest.mock('../wallets/walletsSelector', () => ({
  getMasterClientId: state => state.wallets.masterClientId,
  selectAllWallets: state => state.wallets.allWallets ?? [],
  isWalletHiddenAndLocked: () => false,
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  toDirection: () => 'both',
}));

import {configureStore} from '@reduxjs/toolkit';
import * as api from '../../service/dokApi';
import {
  createCustomAlert,
  deleteAlertThunk,
  deleteAlertsForUserThunk,
  deleteAlertsForWalletThunk,
  ensureAlertOwner,
  fetchSubscriptionsThunk,
  findCoinOfAlert,
  notificationAlertsSlice,
  updateAlertThunk,
} from './notificationAlertsSlice';

const INSTALL_ID = 'install-1';

/** A backend that keeps `userId` per alert; `canMove` = the new version. */
const useBackend = ({alerts = [], canMove = true} = {}) => {
  const rows = alerts.map(_id => ({_id, userId: INSTALL_ID}));
  api.getSubscriptionsByUser.mockImplementation(async userId => ({
    data: rows.filter(row => row.userId === userId),
  }));
  api.updateSubscription.mockImplementation(async (id, body) => {
    if (canMove && body.newUserId) {
      rows
        .filter(row => row.userId === body.userId)
        .forEach(row => (row.userId = body.newUserId));
    }
    return {data: rows.find(row => row._id === id)};
  });
  api.createSubscription.mockImplementation(async body => {
    rows.push({_id: 'created', userId: body.userId});
    return {data: {_id: 'created'}};
  });
  api.deleteSubscription.mockResolvedValue({data: {}});
  api.deleteSubscriptionsBulk.mockResolvedValue({data: {deletedCount: 1}});
  return rows;
};

const newStore = () =>
  configureStore({
    reducer: {
      wallets: (state = {masterClientId: INSTALL_ID}) => state,
      notificationAlerts: notificationAlertsSlice.reducer,
    },
  });
const ownerOf = store => store.getState().notificationAlerts;

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('alert owner id', () => {
  it('moves every alert to a new private id, once', async () => {
    const rows = useBackend({alerts: ['a', 'b']});
    const store = newStore();
    await store.dispatch(ensureAlertOwner());

    const {alertOwnerId, isAlertOwnerReady} = ownerOf(store);
    expect(isAlertOwnerReady).toBe(true);
    expect(alertOwnerId).not.toBe(INSTALL_ID);
    expect(rows.map(row => row.userId)).toEqual([alertOwnerId, alertOwnerId]);

    await store.dispatch(ensureAlertOwner());
    expect(api.getSubscriptionsByUser).toHaveBeenCalledTimes(1);
  });

  it('keeps the install id while the backend does not confirm the move', async () => {
    useBackend({alerts: ['a'], canMove: false});
    const store = newStore();
    // Rejects, so the start tries it again.
    await expect(
      store.dispatch(ensureAlertOwner()).unwrap(),
    ).rejects.toMatchObject({message: 'The alerts are not moved yet'});
    expect(ownerOf(store).isAlertOwnerReady).toBe(false);

    await store.dispatch(updateAlertThunk({payload: {id: 1, backendId: 'a'}}));
    expect(api.updateSubscription).toHaveBeenLastCalledWith(
      'a',
      expect.objectContaining({userId: INSTALL_ID, direction: 'both'}),
    );
  });

  it('tries again with the same id when the answer was lost', async () => {
    const rows = useBackend({alerts: ['a']});
    const move = api.updateSubscription.getMockImplementation();
    api.updateSubscription.mockImplementationOnce(async (...args) => {
      await move(...args);
      throw new Error('Network Error');
    });
    const store = newStore();
    await store.dispatch(ensureAlertOwner());
    const firstId = ownerOf(store).alertOwnerId;
    expect(ownerOf(store).isAlertOwnerReady).toBe(false);

    await store.dispatch(ensureAlertOwner());
    expect(ownerOf(store)).toMatchObject({
      alertOwnerId: firstId,
      isAlertOwnerReady: true,
    });
    expect(rows[0].userId).toBe(firstId);
  });

  it('does not switch when the alerts could not be read', async () => {
    useBackend();
    api.getSubscriptionsByUser.mockResolvedValue({data: undefined});
    const store = newStore();
    await store.dispatch(ensureAlertOwner());
    expect(ownerOf(store).isAlertOwnerReady).toBe(false);
  });

  it('an alert made during the move waits for it and gets the new id', async () => {
    const rows = useBackend({alerts: ['a']});
    const store = newStore();
    await Promise.all([
      store.dispatch(ensureAlertOwner()),
      store.dispatch(createCustomAlert({payload: {walletId: 'w'}})),
    ]);
    const {alertOwnerId} = ownerOf(store);
    expect(rows.map(row => row.userId)).toEqual([alertOwnerId, alertOwnerId]);
    expect(api.getSubscriptionsByUser).toHaveBeenCalledTimes(1);
  });

  it('the move waits for an alert still on its way under the install id', async () => {
    const rows = useBackend({alerts: ['a']});
    const store = newStore();
    // The first move fails, so the create goes out under the install id.
    api.getSubscriptionsByUser.mockRejectedValueOnce(new Error('offline'));
    let arrive;
    api.createSubscription.mockImplementation(
      body =>
        new Promise(resolve => {
          arrive = () => {
            rows.push({_id: 'late', userId: body.userId});
            resolve({data: {_id: 'late'}});
          };
        }),
    );
    const create = store.dispatch(
      createCustomAlert({payload: {walletId: 'w'}}),
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    const move = store.dispatch(ensureAlertOwner());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(ownerOf(store).isAlertOwnerReady).toBe(false);

    arrive();
    await Promise.all([create, move]);
    const {alertOwnerId, isAlertOwnerReady} = ownerOf(store);
    expect(isAlertOwnerReady).toBe(true);
    expect(rows.map(row => row.userId)).toEqual([alertOwnerId, alertOwnerId]);
  });

  it('sends the owner id with a delete', async () => {
    useBackend();
    const store = newStore();
    await store.dispatch(deleteAlertThunk({item: {id: 1, backendId: 'a'}}));
    expect(api.deleteSubscription).toHaveBeenCalledWith('a', {
      userId: ownerOf(store).alertOwnerId,
    });
  });

  it('a reset during the move waits for it', async () => {
    useBackend({alerts: ['a']});
    const store = newStore();
    const move = store.dispatch(ensureAlertOwner());
    await store.dispatch(deleteAlertsForUserThunk());
    await move;
    expect(ownerOf(store).isAlertOwnerReady).toBe(true);
    expect(
      api.deleteSubscriptionsBulk.mock.calls.map(([arg]) => arg.userId),
    ).toEqual([ownerOf(store).alertOwnerId]);
  });

  it('no move starts while a reset is deleting', async () => {
    const rows = useBackend({alerts: ['a']});
    let finish;
    api.deleteSubscriptionsBulk.mockImplementationOnce(
      ({userId}) =>
        new Promise(resolve => {
          finish = () => {
            const left = rows.filter(item => item.userId !== userId);
            rows.splice(0, rows.length, ...left);
            resolve({data: {deletedCount: 1}});
          };
        }),
    );
    const store = newStore();
    const reset = store.dispatch(deleteAlertsForUserThunk());
    await new Promise(resolve => setTimeout(resolve, 0));
    const move = store.dispatch(ensureAlertOwner());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(api.getSubscriptionsByUser).not.toHaveBeenCalled();

    finish();
    await Promise.all([reset, move]);
    expect(rows).toEqual([]);
  });

  // The id of a wallet alone would also delete the alerts another phone with
  // the same wallet has.
  it("deletes a wallet's alerts of this owner only", async () => {
    useBackend({alerts: ['a']});
    const store = newStore();
    const remove = () =>
      store.dispatch(deleteAlertsForWalletThunk({walletClientId: 'w1'}));
    const calls = () => api.deleteSubscriptionsBulk.mock.calls.flat();
    await remove();
    expect(calls()).toEqual([{userId: INSTALL_ID, walletId: 'w1'}]);

    await store.dispatch(ensureAlertOwner());
    api.deleteSubscriptionsBulk.mockClear();
    expect((await remove()).payload).toEqual({
      walletClientId: 'w1',
      deletedCount: 1,
    });
    expect(calls()).toEqual([
      {userId: ownerOf(store).alertOwnerId, walletId: 'w1'},
    ]);
  });

  it("no move starts while a wallet's alerts are being deleted", async () => {
    useBackend({alerts: ['a']});
    let finish;
    api.deleteSubscriptionsBulk.mockImplementationOnce(
      () => new Promise(resolve => (finish = resolve)),
    );
    const store = newStore();
    const remove = store.dispatch(
      deleteAlertsForWalletThunk({walletClientId: 'w1'}),
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    const move = store.dispatch(ensureAlertOwner());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(api.getSubscriptionsByUser).not.toHaveBeenCalled();
    finish({data: {deletedCount: 1}});
    await Promise.all([remove, move]);
    // The next try moves them.
    await store.dispatch(ensureAlertOwner());
    expect(ownerOf(store).isAlertOwnerReady).toBe(true);
  });

  it('a reset clears both ids until the move is confirmed', async () => {
    useBackend({alerts: ['a'], canMove: false});
    const store = newStore();
    await store.dispatch(ensureAlertOwner());
    await store.dispatch(deleteAlertsForUserThunk());
    expect(
      api.deleteSubscriptionsBulk.mock.calls.map(([arg]) => arg.userId),
    ).toEqual([ownerOf(store).alertOwnerId, INSTALL_ID]);
  });
});

describe('list of the alerts', () => {
  const NATIVE = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359';
  const BRIDGED = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174';
  const usdc = (_id, contractAddress) => ({
    _id,
    symbol: 'USDC',
    chain_name: 'polygon',
    contractAddress,
  });
  const allWallets = [
    {clientId: 'w', coins: [usdc('bridged', BRIDGED), usdc('native', NATIVE)]},
  ];
  const sub = (_id, coin = {}) => ({
    _id,
    walletId: 'w',
    coin: {symbol: 'USDC', chain_name: 'polygon', ...coin},
    direction: 'both',
  });
  const storeWith = (notificationAlerts, wallets = allWallets) =>
    configureStore({
      reducer: {
        wallets: (state = {masterClientId: INSTALL_ID, allWallets: wallets}) =>
          state,
        notificationAlerts: notificationAlertsSlice.reducer,
      },
      preloadedState: {
        notificationAlerts: {
          ...notificationAlertsSlice.getInitialState(),
          alertOwnerId: 'owner',
          isAlertOwnerReady: true,
          notificationAlerts,
        },
      },
    });
  const idsOf = store => ownerOf(store).notificationAlerts.map(a => a.id);

  it('finds the coin by its contract, in any case', async () => {
    api.getSubscriptionsByUser.mockResolvedValue({
      data: [
        sub('a', {contractAddress: NATIVE.toLowerCase()}),
        sub('b', {contractAddress: BRIDGED}),
        sub('old'),
      ],
    });
    const store = storeWith([]);
    await store.dispatch(fetchSubscriptionsThunk());
    expect(ownerOf(store).notificationAlerts.map(a => a.coinId)).toEqual([
      'native',
      'bridged',
      'bridged',
    ]);
  });

  // The server saves the type of the coin.
  it('reads an alert for the coin of the network as one', async () => {
    api.getSubscriptionsByUser.mockResolvedValue({
      data: [
        sub('a', {symbol: 'ETH', chain_name: 'ethereum', type: 'coin'}),
        sub('b', {symbol: 'ETH', chain_name: 'ethereum', type: 'token'}),
      ],
    });
    const eth = (_id, type) => ({
      _id,
      symbol: 'ETH',
      chain_name: 'ethereum',
      type,
      contractAddress: type === 'token' ? NATIVE : null,
    });
    const store = storeWith(
      [],
      [{clientId: 'w', coins: [eth('fake', 'token'), eth('eth', 'coin')]}],
    );
    await store.dispatch(fetchSubscriptionsThunk());
    expect(
      ownerOf(store).notificationAlerts.map(a => [a.coinId, a.coinType]),
    ).toEqual([
      ['eth', 'coin'],
      ['fake', 'token'],
    ]);
  });

  it.each([
    ['a page of a proxy', '<html>busy</html>'],
    ['an error', {error: 'busy'}],
    ['nothing', undefined],
  ])('keeps the list when the answer is %s', async (_, answer) => {
    api.getSubscriptionsByUser.mockResolvedValue(answer);
    const store = storeWith([{id: 'a', backendId: 'a'}]);
    const result = await store.dispatch(fetchSubscriptionsThunk());
    expect(result.payload).toBe('The alerts could not be read');
    expect(idsOf(store)).toEqual(['a']);
  });

  it('gives an alert for the coin of the network never to a token', async () => {
    const coins = [
      {_id: 'fake', symbol: 'ETH', chain_name: 'ethereum', type: 'token'},
      {_id: 'eth', symbol: 'ETH', chain_name: 'ethereum', type: 'coin'},
    ];
    const alert = {
      coinId: null,
      coinSymbol: 'ETH',
      chainName: 'ethereum',
      coinType: 'coin',
    };
    expect(findCoinOfAlert({coins}, alert)._id).toBe('eth');
    expect(findCoinOfAlert({coins}, {...alert, coinId: 'fake'})._id).toBe(
      'fake',
    );
    expect(findCoinOfAlert({coins: []}, alert)).toBeUndefined();
    expect(findCoinOfAlert(undefined, alert)).toBeUndefined();
  });

  it('lists an alert once that was saved twice before', async () => {
    api.getSubscriptionsByUser.mockResolvedValue({data: [sub('a')]});
    const store = storeWith([
      {id: '1', backendId: 'a'},
      {id: '2', backendId: 'a'},
      {id: 'local', backendId: null},
      {id: 'local2', backendId: null},
    ]);
    await store.dispatch(fetchSubscriptionsThunk());
    expect(idsOf(store)).toEqual(['1', 'local', 'local2']);
  });

  it('keeps an alert made while the list was on its way', async () => {
    useBackend();
    let answer;
    api.getSubscriptionsByUser.mockReturnValue(
      new Promise(resolve => (answer = resolve)),
    );
    const store = storeWith([
      {id: 'gone', backendId: 'gone'},
      {id: 'local', backendId: null},
    ]);
    const loading = store.dispatch(fetchSubscriptionsThunk());
    await store.dispatch(
      createCustomAlert({payload: {id: 'new'}, oneSignalPlayerId: 'p'}),
    );
    answer({data: []});
    await loading;
    expect(idsOf(store)).toEqual(['local', 'new']);
  });

  it('lists an alert once when both answers bring it', async () => {
    useBackend();
    let created;
    api.createSubscription.mockReturnValue(
      new Promise(resolve => (created = resolve)),
    );
    api.getSubscriptionsByUser.mockResolvedValue({data: [sub('created')]});
    const store = storeWith([]);
    const creating = store.dispatch(
      createCustomAlert({payload: {id: 'new'}, oneSignalPlayerId: 'p'}),
    );
    await store.dispatch(fetchSubscriptionsThunk());
    created({data: {_id: 'created'}});
    await creating;
    expect(ownerOf(store).notificationAlerts).toHaveLength(1);
    expect(ownerOf(store).notificationAlerts[0].backendId).toBe('created');
  });

  it('does not show a change the server refused', async () => {
    const store = storeWith([{id: 'a', backendId: 'a', minAmount: '1'}]);
    api.updateSubscription.mockRejectedValue({
      message: 'Request failed with status code 404',
      response: {data: {message: 'Subscription not found'}},
    });
    const change = {payload: {id: 'a', backendId: 'a', minAmount: '5'}};
    const refused = await store.dispatch(updateAlertThunk(change));
    expect(refused.payload).toBe('Subscription not found');
    expect(ownerOf(store).notificationAlerts[0].minAmount).toBe('1');

    api.updateSubscription.mockResolvedValue({data: {}});
    await store.dispatch(updateAlertThunk(change));
    expect(ownerOf(store).notificationAlerts[0].minAmount).toBe('5');
  });
});
