/**
 * walletConnect thunk: an approved eth_sendTransaction / eth_signTransaction
 * must be bound to the request the user reviewed (KIML-002). The thunk rebuilds
 * the canonical tx from the store's pending request and refuses when the
 * modal's digest or request id does not match; the executor only ever sees
 * that store-derived object.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.walletConnect.test.js
 */
import {thunk} from 'redux-thunk';
import configureMockStore from 'redux-mock-store';
import {
  checkBatchDelegation,
  confirmBatchDelegationRemoved,
  refreshCoins,
  refreshCurrentCoin,
  repairKnownBadContracts,
  repairWalletContracts,
  revokeDelegation,
  walletConnect,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import schedulePaymentReducer from 'dok-wallet-blockchain-networks/redux/schedulePayment/schedulePaymentSlice';
import {logger} from 'services/logger';
import {
  BATCH_DELEGATION_NOTICE_ADDRESSES,
  OLD_BATCH_CONTRACT_ADDRESS,
} from 'dok-wallet-blockchain-networks/config/config';
import {
  buildEvmWalletConnectTx,
  getEvmWalletConnectTxDigest,
  reviewWalletSendCalls,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {
  getWalletConnect,
  recordIssuedBatch,
} from 'dok-wallet-blockchain-networks/service/walletconnect';
import {showToast} from 'utils/toast';
import {checkWalletConnectApprovalToken} from 'dok-wallet-blockchain-networks/service/walletConnectApprovalToken';
import {utils as tronUtils} from 'tronweb';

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
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock(
  'dok-wallet-blockchain-networks/service/walletConnectApprovalToken',
  () => ({checkWalletConnectApprovalToken: jest.fn()}),
);
// schedulePaymentSlice (repair test below) imports the notifee-backed reminders.
jest.mock('utils/scheduledPaymentNotifications', () => ({
  requestLocalNotificationPermission: jest.fn(),
  createScheduledPaymentNotification: jest.fn(),
  getPaymentIdsWithDisplayedReminders: jest.fn(),
  reconcileScheduledPaymentNotifications: jest.fn(),
}));

const FROM = '0x2222222222222222222222222222222222222222';
const TO = '0x1111111111111111111111111111111111111111';
const CHAIN = 'eip155:1';
const REQUEST_ID = 1001;
const TOPIC = 'topic-1';
const BATCH_HASH = '0x' + 'ab'.repeat(32);

const params0 = {
  from: FROM,
  to: TO,
  data: '0x095ea7b3',
  value: '0x0',
  gas: '0x5208',
  gasPrice: '0x1',
};

const pendingRequest = (overrides = {}) => ({
  id: REQUEST_ID,
  topic: TOPIC,
  chainId: CHAIN,
  method: 'eth_sendTransaction',
  params: [params0],
  ...overrides,
});

const coin = {
  _id: 'eth',
  chain_name: 'ethereum',
  type: 'coin',
  address: FROM,
  symbol: 'ETH',
};
const wallet = {
  clientId: 'client1',
  phrase: 'x',
  coins: [coin],
  selectedCoin: 'eth',
};

const makeState = pending => ({
  walletConnect: {
    transactionRequestData: pending,
    transactionModalVisible: false,
  },
  wallets: {allWallets: [wallet], currentWalletClientId: 'client1'},
  settings: {localCurrency: 'USD'},
  currentTransfer: {},
});

const executor = {
  sendRawTransaction: jest.fn(async () => '0xhash'),
  signRawTransaction: jest.fn(async () => '0xraw'),
  personalSign: jest.fn(async () => '0xsig'),
  getEstimateFeeForBatchTransaction: jest.fn(async () => ({nonce: 1})),
  sendBatchTransaction: jest.fn(async () => BATCH_HASH),
};
const connector = {respondSessionRequest: jest.fn(async () => {})};

const reviewed = () => {
  const tx = buildEvmWalletConnectTx(params0, {chainId: CHAIN});
  return {tx, digest: getEvmWalletConnectTxDigest(tx)};
};

const basePayload = (overrides = {}) => ({
  chain_name: 'ethereum',
  chainId: CHAIN,
  id: REQUEST_ID,
  topic: TOPIC,
  method: 'eth_sendTransaction',
  walletAddress: FROM,
  privateKey: '0xkey',
  domain: 'https://dapp.test',
  ...overrides,
});

const errorReply = () =>
  connector.respondSessionRequest.mock.calls.map(c => c[0].response.error)[0];

describe('walletConnect thunk: review binding for EVM transactions', () => {
  let store;
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getWalletConnect.mockReturnValue(connector);
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(),
    });
    store = configureMockStore([thunk])(makeState(pendingRequest()));
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('signs the store-derived canonical tx when the digest and id match', async () => {
    const {tx, digest} = reviewed();
    await store.dispatch(
      walletConnect(
        basePayload({
          // The modal's copy carries junk the signer must never see.
          transactionData: {...tx, gas: '0xdead', foo: 'bar'},
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
        }),
      ),
    );
    expect(executor.sendRawTransaction).toHaveBeenCalledTimes(1);
    const {payload} = executor.sendRawTransaction.mock.calls[0][0];
    expect(payload.transactionData).toEqual(tx);
    // The screen had no fee: the signer must know that.
    expect(executor.sendRawTransaction.mock.calls[0][0].shownFee).toBeNull();
    expect(connector.respondSessionRequest).toHaveBeenCalledWith({
      topic: TOPIC,
      response: {id: REQUEST_ID, result: '0xhash', jsonrpc: '2.0'},
    });
    expect(store.getActions().map(a => a.type)).toContain(
      'walletConnect/clearWalletConnectTransactionData',
    );
  });

  it('gives the signer the fee that was on the screen', async () => {
    const {tx, digest} = reviewed();
    const shownEvmFee = {gasLimit: '21000', maxPriceWei: '3000000000'};
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
          shownEvmFee,
        }),
      ),
    );
    expect(executor.sendRawTransaction.mock.calls[0][0].shownFee).toBe(
      shownEvmFee,
    );
  });

  it.each([
    ['the fee that was on the screen', '1420'],
    ['no fee when the screen had none', undefined],
  ])('gives the signer of a Tezos request %s', async (_name, shownFeeUnits) => {
    const tezos = {
      ...coin,
      _id: 'xtz',
      chain_name: 'tezos',
      symbol: 'XTZ',
      address: 'tz1-own',
    };
    store = configureMockStore([thunk])({
      ...makeState(null),
      wallets: {
        allWallets: [{...wallet, coins: [tezos], selectedCoin: 'xtz'}],
        currentWalletClientId: 'client1',
      },
    });
    await store.dispatch(
      walletConnect(
        basePayload({
          chain_name: 'tezos',
          chainId: 'tezos:mainnet',
          method: 'tezos_send',
          walletAddress: 'tz1-own',
          shownFeeUnits,
        }),
      ),
    );
    expect(executor.sendRawTransaction).toHaveBeenCalledTimes(1);
    expect(executor.sendRawTransaction.mock.calls[0][0].shownFeeUnits).toBe(
      shownFeeUnits,
    );
  });

  it('tells the user and the site that it may have been sent when the answer was lost', async () => {
    const {tx, digest} = reviewed();
    executor.sendRawTransaction.mockRejectedValueOnce(
      Object.assign(new Error('request timeout'), {maybeSent: true}),
    );
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
        }),
      ),
    );
    expect(errorReply()).toEqual({
      code: 5000,
      message: expect.stringMatching(/may have been sent/),
    });
    expect(showToast).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: 'Payment not confirmed',
        message: expect.stringMatching(/check your history/),
      }),
    );
  });

  it('refreshes the wallet that signed, also when another one was opened meanwhile', async () => {
    const {tx, digest} = reviewed();
    const state = makeState(pendingRequest());
    const wallets = {
      allWallets: [wallet, {...wallet, clientId: 'client2'}],
      currentWalletClientId: 'client1',
    };
    store = configureMockStore([thunk])(() => ({...state, wallets}));
    executor.sendRawTransaction.mockImplementationOnce(async () => {
      wallets.currentWalletClientId = 'client2';
      return '0xhash';
    });
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
        }),
      ),
    );
    const refresh = store
      .getActions()
      .find(({type}) => type === 'wallets/refreshCoins/pending');
    expect(refresh.meta.arg).toEqual({walletClientId: 'client1'});
  });

  it('refuses and replies 5000 when the digest does not match the pending request', async () => {
    const {tx} = reviewed();
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: '0x' + '00'.repeat(32),
          reviewedRequestId: REQUEST_ID,
        }),
      ),
    );
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Request changed after review',
    });
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({type: 'errorToast', title: 'Request changed'}),
    );
    expect(store.getActions().map(a => a.type)).toContain(
      'walletConnect/clearWalletConnectTransactionData',
    );
  });

  it('signs with the fee and nonce the user set, the rest as the dApp asked', async () => {
    const {tx, digest} = reviewed();
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
          feeOverrides: {gasPrice: '2', gasLimit: '60000', nonce: '9'},
        }),
      ),
    );
    expect(executor.sendRawTransaction).toHaveBeenCalledTimes(1);
    const {payload} = executor.sendRawTransaction.mock.calls[0][0];
    expect(payload.transactionData).toEqual({
      ...tx,
      gasPrice: '0x2',
      gasLimit: '0xea60',
      nonce: '0x9',
    });
  });

  it.each([
    ['another fee family', {maxFeePerGas: '5'}],
    ['a field that is not a fee', {to: FROM}],
    ['a negative value', {gasPrice: '-1'}],
  ])('refuses with 5000 and signs nothing for %s', async (_, feeOverrides) => {
    const {tx, digest} = reviewed();
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
          feeOverrides,
        }),
      ),
    );
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Fee settings not valid',
    });
    expect(store.getActions().map(a => a.type)).toContain(
      'walletConnect/clearWalletConnectTransactionData',
    );
  });

  it('still checks the dApp request first when fee settings are sent', async () => {
    store = configureMockStore([thunk])(
      makeState(pendingRequest({params: [{...params0, to: FROM}]})),
    );
    const {tx, digest} = reviewed();
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
          feeOverrides: {gasPrice: '2'},
        }),
      ),
    );
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Request changed after review',
    });
  });

  it('refuses fee settings sent with a message signature', async () => {
    store = configureMockStore([thunk])(
      makeState(pendingRequest({method: 'personal_sign'})),
    );
    await store.dispatch(
      walletConnect(
        basePayload({
          method: 'personal_sign',
          signTypeData: '0x68656c6c6f',
          feeOverrides: {gasPrice: '2'},
        }),
      ),
    );
    expect(executor.personalSign).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Fee settings not valid',
    });
  });

  it('refuses when the pending request id is not the one that was reviewed', async () => {
    store = configureMockStore([thunk])(
      makeState(pendingRequest({id: REQUEST_ID + 1})),
    );
    const {tx, digest} = reviewed();
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
        }),
      ),
    );
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply().code).toBe(5000);
  });

  it('refuses when no digest was supplied for an EVM transaction', async () => {
    const {tx} = reviewed();
    await store.dispatch(walletConnect(basePayload({transactionData: tx})));
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply().code).toBe(5000);
  });

  it('refuses a tx whose from is not the connected account', async () => {
    const other = '0x3333333333333333333333333333333333333333';
    store = configureMockStore([thunk])(
      makeState(pendingRequest({params: [{...params0, from: other}]})),
    );
    const tx = buildEvmWalletConnectTx(
      {...params0, from: other},
      {chainId: CHAIN},
    );
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: getEvmWalletConnectTxDigest(tx),
          reviewedRequestId: REQUEST_ID,
        }),
      ),
    );
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply().code).toBe(5000);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({title: 'Wrong account'}),
    );
  });

  it('refuses another chain’s method on an eip155 chain before signing', async () => {
    store = configureMockStore([thunk])(
      makeState(pendingRequest({method: 'tron_sendTransaction'})),
    );
    const result = await store.dispatch(
      walletConnect(
        basePayload({method: 'tron_sendTransaction', transactionData: params0}),
      ),
    );
    expect(result.type).toBe('wallets/walletConnect/rejected');
    expect(getCoin).not.toHaveBeenCalled();
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply().code).toBe(-32601);
    expect(store.getActions().map(a => a.type)).toContain(
      'walletConnect/clearWalletConnectTransactionData',
    );
  });

  it('leaves message signing untouched (no digest required)', async () => {
    store = configureMockStore([thunk])(
      makeState(
        pendingRequest({method: 'personal_sign', params: ['0xdead', FROM]}),
      ),
    );
    await store.dispatch(
      walletConnect(
        basePayload({
          method: 'personal_sign',
          signTypeData: '0xdead',
          expectedSignerAddress: FROM,
        }),
      ),
    );
    expect(executor.personalSign).toHaveBeenCalledTimes(1);
    expect(connector.respondSessionRequest).toHaveBeenCalledWith({
      topic: TOPIC,
      response: {id: REQUEST_ID, result: '0xsig', jsonrpc: '2.0'},
    });
  });

  it('answers the dApp with an error and clears the request when the native coin cannot be loaded', async () => {
    getCoin.mockResolvedValue(null);
    const {tx, digest} = reviewed();
    const result = await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
        }),
      ),
    );
    expect(result.type).toBe('wallets/walletConnect/rejected');
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(connector.respondSessionRequest).toHaveBeenCalledTimes(1);
    expect(errorReply()).toEqual({
      code: expect.any(Number),
      message: 'Unable to load the ethereum coin for signing',
    });
    expect(store.getActions().map(a => a.type)).toContain(
      'walletConnect/clearWalletConnectTransactionData',
    );
  });
});

// aptos_signMessage may sign the site's origin into the message. Only an
// origin WalletConnect Verify confirmed for this request reaches the signer,
// read from the store's pending request, never the dApp's claimed URL.
describe('walletConnect thunk: verified origin for signing', () => {
  const APTOS_CHAIN = 'aptos:1';
  const APTOS_ADDRESS = '0x' + 'a1'.repeat(32);
  const VERIFIED_ORIGIN = 'https://dapp.verified';
  const aptosCoin = {
    _id: 'apt',
    chain_name: 'aptos',
    type: 'coin',
    address: APTOS_ADDRESS,
    symbol: 'APT',
  };
  const aptosExecutor = {signMessage: jest.fn(async () => ({signature: 's'}))};
  const aptosParams = {message: 'hello', nonce: '1', application: true};
  const aptosPending = (overrides = {}) => ({
    id: REQUEST_ID,
    topic: TOPIC,
    chainId: APTOS_CHAIN,
    method: 'aptos_signMessage',
    params: aptosParams,
    ...overrides,
  });
  const aptosStore = pending => {
    const state = makeState(pending);
    state.wallets.allWallets = [
      {...wallet, coins: [aptosCoin], selectedCoin: 'apt'},
    ];
    return configureMockStore([thunk])(state);
  };
  const signAptos = store =>
    store.dispatch(
      walletConnect(
        basePayload({
          chain_name: 'aptos',
          chainId: APTOS_CHAIN,
          method: 'aptos_signMessage',
          walletAddress: APTOS_ADDRESS,
          signTypeData: aptosParams,
          domain: 'https://dapp.claimed',
        }),
      ),
    );
  const signerArgs = () => aptosExecutor.signMessage.mock.calls[0][0];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getWalletConnect.mockReturnValue(connector);
    getCoin.mockResolvedValue({chain: aptosExecutor});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('passes the origin Verify confirmed for this request', async () => {
    await signAptos(
      aptosStore(
        aptosPending({
          verifyContext: {
            verified: {validation: 'VALID', origin: VERIFIED_ORIGIN},
          },
        }),
      ),
    );
    expect(aptosExecutor.signMessage).toHaveBeenCalledTimes(1);
    expect(signerArgs().verifiedOrigin).toBe(VERIFIED_ORIGIN);
    // TON sign-data still reads the claimed domain, so it is passed as is.
    expect(signerArgs().domain).toBe('https://dapp.claimed');
  });

  it('passes no origin when Verify could not confirm the site', async () => {
    for (const verified of [
      {validation: 'UNKNOWN', origin: VERIFIED_ORIGIN},
      {validation: 'INVALID', origin: VERIFIED_ORIGIN},
      {validation: 'VALID', origin: VERIFIED_ORIGIN, isScam: true},
      {validation: 'VALID'},
      undefined,
    ]) {
      aptosExecutor.signMessage.mockClear();
      await signAptos(aptosStore(aptosPending({verifyContext: {verified}})));
      expect(aptosExecutor.signMessage).toHaveBeenCalledTimes(1);
      expect(signerArgs().verifiedOrigin).toBeUndefined();
    }
  });

  it('ignores the Verify result of a different pending request', async () => {
    await signAptos(
      aptosStore(
        aptosPending({
          id: REQUEST_ID + 1,
          verifyContext: {
            verified: {validation: 'VALID', origin: VERIFIED_ORIGIN},
          },
        }),
      ),
    );
    expect(aptosExecutor.signMessage).toHaveBeenCalledTimes(1);
    expect(signerArgs().verifiedOrigin).toBeUndefined();
  });
});

// ton_signData binds the signature to a site. The site named is the origin
// WalletConnect Verify reported for the request on screen (also when Verify
// flags it as a scam); when the store's pending request is another one,
// nothing is signed rather than falling back to the URL the dApp claims.
describe('walletConnect thunk: site of a ton_signData signature', () => {
  const TON_CHAIN = 'ton:-239';
  const TON_ADDRESS = 'UQ' + 'A'.repeat(46);
  const REAL_ORIGIN = 'https://evil.example';
  const tonCoin = {
    _id: 'ton',
    chain_name: 'ton',
    type: 'coin',
    address: TON_ADDRESS,
    symbol: 'TON',
  };
  const tonExecutor = {signMessage: jest.fn(async () => ({signature: 's'}))};
  const tonParams = {type: 'text', text: 'hello'};
  const tonPending = (overrides = {}) => ({
    id: REQUEST_ID,
    topic: TOPIC,
    chainId: TON_CHAIN,
    method: 'ton_signData',
    params: tonParams,
    ...overrides,
  });
  const tonStore = pending => {
    const state = makeState(pending);
    state.wallets.allWallets = [
      {...wallet, coins: [tonCoin], selectedCoin: 'ton'},
    ];
    return configureMockStore([thunk])(state);
  };
  const signTon = store =>
    store.dispatch(
      walletConnect(
        basePayload({
          chain_name: 'ton',
          chainId: TON_CHAIN,
          method: 'ton_signData',
          walletAddress: TON_ADDRESS,
          signTypeData: tonParams,
          domain: 'https://honest.example',
        }),
      ),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getWalletConnect.mockReturnValue(connector);
    getCoin.mockResolvedValue({chain: tonExecutor});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('names the real origin of a site Verify flags as a scam', async () => {
    await signTon(
      tonStore(
        tonPending({
          verifyContext: {
            verified: {
              isScam: true,
              validation: 'INVALID',
              origin: REAL_ORIGIN,
            },
          },
        }),
      ),
    );
    expect(tonExecutor.signMessage).toHaveBeenCalledTimes(1);
    expect(tonExecutor.signMessage.mock.calls[0][0].requestOrigin).toBe(
      REAL_ORIGIN,
    );
  });

  it.each([
    ['another request', {id: REQUEST_ID + 1}],
    ['the same id from another session', {topic: 'other-topic'}],
  ])('signs nothing when the pending request is %s', async (_, overrides) => {
    await signTon(tonStore(tonPending(overrides)));
    expect(tonExecutor.signMessage).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Request changed after review',
    });
  });

  it('signs nothing when no request is pending', async () => {
    await signTon(tonStore(null));
    expect(tonExecutor.signMessage).not.toHaveBeenCalled();
    expect(errorReply()).toMatchObject({code: 5000});
  });
});

// wallet_getCallsStatus answers only for batch ids recorded here, so the
// record has to exist before the dApp can receive the id.
describe('walletConnect thunk: wallet_sendCalls batch record', () => {
  const batchParams0 = {
    chainId: '0x1',
    from: FROM,
    calls: [{to: TO, value: '0x5', data: '0x'}],
  };
  const pendingBatch = () =>
    pendingRequest({method: 'wallet_sendCalls', params: [batchParams0]});
  const shownEvmFee = {gasLimit: '90000', maxPriceWei: '3000000000'};
  const sendCalls = (
    digest = reviewWalletSendCalls(batchParams0, {chainId: CHAIN}).digest,
  ) =>
    walletConnect(
      basePayload({
        shownEvmFee,
        method: 'wallet_sendCalls',
        // The modal's copy is ignored: only the store's request is sent.
        transactionData: {batchCalls: [{to: FROM, value: '0xffff'}]},
        reviewedTxDigest: digest,
        reviewedRequestId: REQUEST_ID,
      }),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getWalletConnect.mockReturnValue(connector);
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('records the batch hash for the session, chain and wallet before replying with it', async () => {
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(async () => ({status: 1})),
    });
    const store = configureMockStore([thunk])(makeState(pendingBatch()));

    await store.dispatch(sendCalls());

    expect(executor.sendBatchTransaction.mock.calls[0][0].calls).toEqual([
      {to: TO, value: 5n, data: '0x'},
    ]);
    expect(executor.sendBatchTransaction.mock.calls[0][0].shownFee).toBe(
      shownEvmFee,
    );

    // The signing wallet: its custom RPC (if any) sent the batch, so status
    // polls must read through it too.
    expect(recordIssuedBatch).toHaveBeenCalledWith({
      topic: TOPIC,
      chainId: CHAIN,
      id: BATCH_HASH,
      walletClientId: 'client1',
    });
    expect(connector.respondSessionRequest).toHaveBeenCalledWith({
      topic: TOPIC,
      response: {id: REQUEST_ID, result: BATCH_HASH, jsonrpc: '2.0'},
    });
    expect(recordIssuedBatch.mock.invocationCallOrder[0]).toBeLessThan(
      connector.respondSessionRequest.mock.invocationCallOrder[0],
    );
  });

  it('still answers with the hash when the status of the batch cannot be read', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(async () => {
        throw new Error('429');
      }),
    });
    const store = configureMockStore([thunk])(makeState(pendingBatch()));

    await store.dispatch(sendCalls());

    expect(errorReply()).toBeUndefined();
    expect(connector.respondSessionRequest).toHaveBeenCalledWith({
      topic: TOPIC,
      response: {id: REQUEST_ID, result: BATCH_HASH, jsonrpc: '2.0'},
    });
    expect(showToast).toHaveBeenLastCalledWith(
      expect.objectContaining({title: 'Transaction pending'}),
    );
    console.warn.mockRestore();
  });

  it('records nothing when the batch reverted', async () => {
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(async () => ({status: 'failed'})),
    });
    const store = configureMockStore([thunk])(makeState(pendingBatch()));

    await store.dispatch(sendCalls());

    expect(recordIssuedBatch).not.toHaveBeenCalled();
    expect(errorReply()).toBeDefined();
  });

  it('refuses and replies 5000 when the batch changed after review', async () => {
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(),
    });
    const store = configureMockStore([thunk])(makeState(pendingBatch()));
    const changed = reviewWalletSendCalls(
      {...batchParams0, calls: [{to: TO, value: '0x6'}]},
      {chainId: CHAIN},
    ).digest;

    await store.dispatch(sendCalls(changed));

    expect(executor.sendBatchTransaction).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Request changed after review',
    });
  });

  it('refuses fee settings for a batch', async () => {
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(),
    });
    const store = configureMockStore([thunk])(makeState(pendingBatch()));
    await store.dispatch(
      walletConnect(
        basePayload({
          method: 'wallet_sendCalls',
          transactionData: {},
          reviewedTxDigest: reviewWalletSendCalls(batchParams0, {
            chainId: CHAIN,
          }).digest,
          reviewedRequestId: REQUEST_ID,
          feeOverrides: {gasPrice: '2'},
        }),
      ),
    );
    expect(executor.sendBatchTransaction).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Fee settings not valid',
    });
  });

  it('records nothing for other methods', async () => {
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(),
    });
    const store = configureMockStore([thunk])(
      makeState(
        pendingRequest({method: 'personal_sign', params: ['0xdead', FROM]}),
      ),
    );

    await store.dispatch(
      walletConnect(
        basePayload({
          method: 'personal_sign',
          signTypeData: '0xdead',
          expectedSignerAddress: FROM,
        }),
      ),
    );

    expect(executor.personalSign).toHaveBeenCalledTimes(1);
    expect(recordIssuedBatch).not.toHaveBeenCalled();
  });
});

// The user opened another wallet: the request still belongs to the session's.
describe('walletConnect thunk: the wallet the session belongs to', () => {
  const OTHER = '0x3333333333333333333333333333333333333333';
  const open = {
    ...wallet,
    clientId: 'open',
    coins: [{...coin, _id: 'eth-open', address: OTHER}],
    selectedCoin: 'eth-open',
  };
  const owner = {...wallet, clientId: 'owner', walletData: {session1: []}};
  const batchParams0 = {
    chainId: '0x1',
    from: FROM,
    calls: [{to: TO, value: '0x5', data: '0x'}],
  };
  const approve = async ({
    pending = {},
    allWallets = [open, owner],
    payload = {},
  } = {}) => {
    const {tx, digest} = reviewed();
    const store = configureMockStore([thunk])({
      ...makeState(pendingRequest({sessionId: 'session1', ...pending})),
      wallets: {allWallets, currentWalletClientId: 'open'},
      customRpc: {
        customRpcList: {
          ethereum_owner: {customRpcUrl: 'https://owner-node.test'},
          ethereum_open: {customRpcUrl: 'https://open-node.test'},
        },
      },
    });
    await store.dispatch(
      walletConnect(
        basePayload({
          transactionData: tx,
          reviewedTxDigest: digest,
          reviewedRequestId: REQUEST_ID,
          ...payload,
        }),
      ),
    );
    return store.getActions();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getWalletConnect.mockReturnValue(connector);
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(async () => ({status: 1})),
    });
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('signs with its coin and its own node, and refreshes it', async () => {
    const actions = await approve();
    expect(executor.sendRawTransaction).toHaveBeenCalledTimes(1);
    const [phrase, signerCoin, , , customRpcUrl] = getCoin.mock.calls[0];
    expect(phrase).toBe('x');
    expect(signerCoin).toMatchObject({_id: 'eth', address: FROM});
    expect(customRpcUrl).toBe('https://owner-node.test');
    const refresh = actions.find(
      ({type}) => type === 'wallets/refreshCoins/pending',
    );
    expect(refresh.meta.arg).toEqual({walletClientId: 'owner'});
  });

  it('records its batch for that wallet', async () => {
    const digest = reviewWalletSendCalls(batchParams0, {
      chainId: CHAIN,
    }).digest;
    await approve({
      pending: {method: 'wallet_sendCalls', params: [batchParams0]},
      payload: {
        method: 'wallet_sendCalls',
        transactionData: {batchCalls: []},
        reviewedTxDigest: digest,
      },
    });
    expect(recordIssuedBatch).toHaveBeenCalledWith(
      expect.objectContaining({walletClientId: 'owner'}),
    );
  });

  it('answers with an error when that wallet has no coin of the network', async () => {
    await approve({allWallets: [open, {...owner, coins: []}]});
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(getCoin).not.toHaveBeenCalled();
    expect(errorReply()).toMatchObject({code: expect.any(Number)});
  });

  it('is the open wallet when no wallet holds the session', async () => {
    await approve({
      allWallets: [
        {...open, coins: [coin]},
        {...owner, walletData: {}},
      ],
    });
    expect(getCoin.mock.calls[0][4]).toBe('https://open-node.test');
  });
});

describe('saving a connection', () => {
  const {setWalletConnect, setWalletConnectWalletData} = walletsSlice.actions;
  const stateOf = () => ({
    allWallets: [
      {clientId: 'a', session: {old: {topic: '1'}}, walletData: {old: []}},
      {clientId: 'b'},
    ],
    currentWalletClientId: 'b',
  });
  const save = (state, clientId) =>
    [
      setWalletConnect({new: {topic: '2'}}, clientId),
      setWalletConnectWalletData({new: [{address: 'x'}]}, clientId),
    ].reduce(walletsSlice.reducer, state);

  it('goes to the wallet the user approved it with, not to the open one', () => {
    const {allWallets} = save(stateOf(), 'a');
    expect(allWallets[0]).toEqual({
      clientId: 'a',
      session: {old: {topic: '1'}, new: {topic: '2'}},
      walletData: {old: [], new: [{address: 'x'}]},
    });
    expect(allWallets[1]).toEqual({clientId: 'b'});
  });

  it('is not saved when that wallet is gone', () => {
    expect(save(stateOf(), 'deleted')).toEqual(stateOf());
  });

  it('goes to the open wallet when none is named', () => {
    expect(save(stateOf()).allWallets[1]).toEqual({
      clientId: 'b',
      session: {new: {topic: '2'}},
      walletData: {new: [{address: 'x'}]},
    });
  });
});

describe('walletConnect thunk: Bitcoin account of the session', () => {
  const BTC_CHAIN = 'bip122:000000000019d6689c085ae165831e93';
  const entry = (address, balance) => ({
    address,
    derivePath: "m/84'/0'/0'/0/0",
    balance,
    privateKey: `wif-${address}`,
  });
  const bitcoinCoin = (address, others) => ({
    _id: `btc-${address}`,
    chain_name: 'bitcoin',
    type: 'coin',
    symbol: 'BTC',
    address,
    privateKey: `wif-${address}`,
    deriveAddresses: [entry(address, '1'), ...others],
  });
  // The session belongs to the second wallet; the first is open on screen.
  const open = {
    ...wallet,
    coins: [coin, bitcoinCoin('open0', [entry('open1', '5')])],
  };
  const owner = {
    clientId: 'client2',
    phrase: 'y',
    coins: [
      bitcoinCoin('own0', [entry('own1', '5')]),
      {_id: 'dot', chain_name: 'polkadot', type: 'coin', address: 'dot0'},
      {_id: 'xrp', chain_name: 'ripple', type: 'coin', address: 'rMe'},
    ],
    walletData: {session1: []},
  };
  const btcExecutor = {
    sendRawTransaction: jest.fn(async () => ({txid: 'tx1'})),
    signPsbt: jest.fn(async () => ({psbt: 'signed'})),
  };
  const approve = async (method, params, pending = {}, payload = {}) => {
    const store = configureMockStore([thunk])({
      ...makeState(
        pendingRequest({
          chainId: BTC_CHAIN,
          method,
          params,
          sessionId: 'session1',
          ...pending,
        }),
      ),
      wallets: {allWallets: [open, owner], currentWalletClientId: 'client1'},
    });
    await store.dispatch(
      walletConnect(
        basePayload({
          chain_name: 'bitcoin',
          chainId: BTC_CHAIN,
          method,
          signTypeData: params,
          walletAddress: 'own0',
          privateKey: 'wif-own0',
          reviewedRequestId: REQUEST_ID,
          ...payload,
        }),
      ),
    );
    return store;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getWalletConnect.mockReturnValue(connector);
    getCoin.mockResolvedValue({chain: btcExecutor});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('gives the signer the addresses of the wallet the session belongs to', async () => {
    const params = {recipientAddress: 'bc1q', amount: '1500'};
    await approve('sendTransfer', params);
    const [call] = btcExecutor.sendRawTransaction.mock.calls[0];
    expect(call).toMatchObject({
      signTypeData: params,
      privateKey: 'wif-own0',
      chain_name: 'bitcoin',
    });
    expect(call.bitcoinAccount.addresses.map(item => item.address)).toEqual([
      'own0',
      'own1',
    ]);
    expect(connector.respondSessionRequest).toHaveBeenCalledWith({
      topic: TOPIC,
      response: {id: REQUEST_ID, result: {txid: 'tx1'}, jsonrpc: '2.0'},
    });
  });

  it('gives the signer the fee that was on the screen', async () => {
    const params = {recipientAddress: 'bc1q', amount: '1500'};
    await approve('sendTransfer', params, {}, {shownFeeSats: '2327'});
    await approve('sendTransfer', params);
    const [[withFee], [withoutFee]] = btcExecutor.sendRawTransaction.mock.calls;
    expect(withFee.shownFeeSats).toBe('2327');
    expect(withoutFee).not.toHaveProperty('shownFeeSats');
  });

  it('leaves the signer with the connected address when the request is no longer the pending one', async () => {
    await approve(
      'sendTransfer',
      {recipientAddress: 'bc1q', amount: '1500'},
      {id: REQUEST_ID + 1},
    );
    const [call] = btcExecutor.sendRawTransaction.mock.calls[0];
    expect(call.bitcoinAccount).toBeUndefined();
  });

  it('says "Sending" for a PSBT the wallet broadcasts, "Signing" otherwise', async () => {
    const titleOf = async broadcast => {
      showToast.mockClear();
      await approve('signPsbt', {psbt: 'x', signInputs: [], broadcast});
      return showToast.mock.calls[0][0].title;
    };
    await expect(titleOf(true)).resolves.toBe('Sending transaction');
    await expect(titleOf(false)).resolves.toBe('Signing request');
  });

  describe('XRP in the standard form', () => {
    const chainId = 'xrpl:0';
    const TX = {TransactionType: 'Payment', Account: 'rMe', Amount: '1'};
    const signRawTransaction = jest.fn();
    const approveXrpl = async extra => {
      showToast.mockClear();
      signRawTransaction.mockResolvedValue({tx_json: {...TX, hash: 'AB'}});
      getCoin.mockResolvedValue({chain: {signRawTransaction}});
      const store = await approve(
        'xrpl_signTransaction',
        {tx_json: TX, ...extra},
        {chainId},
        {chainId, chain_name: 'ripple', walletAddress: 'rMe'},
      );
      const {calls} = showToast.mock;
      return {
        store,
        first: calls[0][0].title,
        last: calls[calls.length - 1][0],
      };
    };
    const refreshes = store =>
      store.getActions().filter(({type}) => type.includes('refresh')).length;

    it('says "Sending" when the wallet sends it, and refreshes the coin', async () => {
      const {first, last, store} = await approveXrpl({});
      expect(first).toBe('Sending transaction');
      expect(last.title).toBe('Transaction submitted');
      expect(refreshes(store)).toBeGreaterThan(0);
      expect(
        connector.respondSessionRequest.mock.calls[0][0].response.result,
      ).toEqual({
        tx_json: {...TX, hash: 'AB'},
      });
    });

    it.each([
      [{submit: false}],
      [{options: {submit: false}}],
      [{submit: 'false'}],
    ])('says "Signing" for %j, and refreshes nothing', async extra => {
      const {first, last, store} = await approveXrpl(extra);
      expect(first).toBe('Signing request');
      expect(last.title).toBe('Signed');
      expect(refreshes(store)).toBe(0);
    });

    it('says "pending", not "sent", while the network has no answer', async () => {
      signRawTransaction.mockImplementationOnce(async ({onPending}) => {
        onPending();
        return {tx_json: TX};
      });
      expect((await approveXrpl({})).last).toMatchObject({
        type: 'warningToast',
        title: 'Transaction pending',
      });
    });
  });

  it('says "Signing" for a Polkadot payload, which the site sends itself', async () => {
    showToast.mockClear();
    const chainId = 'polkadot:91b171bb158e2d3848fa23a9f1c25182';
    await approve(
      'polkadot_signTransaction',
      {transactionPayload: {}},
      {chainId},
      {chainId, chain_name: 'polkadot', walletAddress: 'dot0'},
    );
    expect(showToast.mock.calls[0][0].title).toBe('Signing request');
  });

  it('passes no Bitcoin account on other chains', async () => {
    getCoin.mockResolvedValue({chain: executor});
    const store = configureMockStore([thunk])(
      makeState(
        pendingRequest({method: 'personal_sign', params: ['0xdead', FROM]}),
      ),
    );
    await store.dispatch(
      walletConnect(
        basePayload({method: 'personal_sign', signTypeData: '0xdead'}),
      ),
    );
    expect(executor.personalSign.mock.calls[0][0]).not.toHaveProperty(
      'bitcoinAccount',
    );
  });
});

describe('checkBatchDelegation (Home notice)', () => {
  const LISTED = BATCH_DELEGATION_NOTICE_ADDRESSES[0];
  const OURS = OLD_BATCH_CONTRACT_ADDRESS.ethereum;
  let nextClient = 1;
  const storeFor = (address, cleared = {}, clientId = `w${nextClient++}`) => {
    const ethCoin = {
      _id: 'eth-coin',
      chain_name: 'ethereum',
      type: 'coin',
      address,
      chain_symbol: 'ETH',
      currencyRate: '2000',
    };
    return configureMockStore([thunk])({
      ...makeState(null),
      wallets: {
        allWallets: [{...wallet, clientId, coins: [ethCoin]}],
        currentWalletClientId: clientId,
        batchDelegationCleared: cleared,
      },
    });
  };
  const chainCoin = delegation => ({
    checkDelegation: jest.fn(async () => delegation),
    estimateRevokeDelegationFee: jest.fn(async () => ({
      fee: '0.0002',
      estimatedFee: '0.0001',
    })),
  });
  const types = store => store.getActions().map(a => a.type);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    console.warn.mockRestore();
  });

  it('makes no RPC call for an address that is not listed', async () => {
    const store = storeFor('0x' + '12'.repeat(20));
    expect(await store.dispatch(checkBatchDelegation()).unwrap()).toBeNull();
    expect(getCoin).not.toHaveBeenCalled();
  });

  it('makes no RPC call for a listed address already cleared', async () => {
    const store = storeFor(LISTED, {[LISTED.toLowerCase()]: true});
    expect(await store.dispatch(checkBatchDelegation()).unwrap()).toBeNull();
    expect(getCoin).not.toHaveBeenCalled();
  });

  it('returns the notice for a listed address still delegated to our contract', async () => {
    getCoin.mockResolvedValue(
      chainCoin({isDelegated: true, contractAddress: OURS}),
    );
    const store = storeFor(LISTED);
    expect(await store.dispatch(checkBatchDelegation()).unwrap()).toEqual({
      coinId: 'eth-coin',
      address: LISTED.toLowerCase(),
      chain_symbol: 'ETH',
      currencyRate: '2000',
      estimatedFee: '0.0001',
    });
  });

  it('checks a wallet at most once per 10 minutes unless forced', async () => {
    getCoin.mockResolvedValue(
      chainCoin({isDelegated: true, contractAddress: OURS}),
    );
    const store = storeFor(LISTED);
    await store.dispatch(checkBatchDelegation());
    expect(await store.dispatch(checkBatchDelegation()).unwrap()).toBeNull();
    expect(getCoin).toHaveBeenCalledTimes(1);
    await store.dispatch(checkBatchDelegation({force: true}));
    expect(getCoin).toHaveBeenCalledTimes(2);
  });

  it('checks another listed address of the same wallet right away', async () => {
    getCoin.mockResolvedValue(
      chainCoin({isDelegated: true, contractAddress: OURS}),
    );
    const OTHER = BATCH_DELEGATION_NOTICE_ADDRESSES[1];
    const clientId = `w${nextClient++}`;
    await storeFor(LISTED, {}, clientId).dispatch(checkBatchDelegation());
    expect(
      await storeFor(OTHER, {}, clientId)
        .dispatch(checkBatchDelegation())
        .unwrap(),
    ).toEqual(expect.objectContaining({address: OTHER.toLowerCase()}));
    expect(getCoin).toHaveBeenCalledTimes(2);
  });

  it('marks the address cleared once the chain shows it is no longer delegated', async () => {
    getCoin.mockResolvedValue(
      chainCoin({isDelegated: false, contractAddress: null}),
    );
    const store = storeFor(LISTED);
    expect(await store.dispatch(checkBatchDelegation()).unwrap()).toBeNull();
    expect(store.getActions()).toContainEqual({
      type: 'wallets/markBatchDelegationCleared',
      payload: LISTED.toLowerCase(),
    });
  });

  it('marks nothing when the delegation could not be read', async () => {
    getCoin.mockResolvedValue(
      chainCoin({isDelegated: false, contractAddress: null, error: true}),
    );
    const store = storeFor(LISTED);
    expect(await store.dispatch(checkBatchDelegation()).unwrap()).toBeNull();
    expect(types(store)).not.toContain('wallets/markBatchDelegationCleared');
  });

  it('retries right away after a failed read instead of waiting 10 minutes', async () => {
    getCoin
      .mockResolvedValueOnce(
        chainCoin({isDelegated: false, contractAddress: null, error: true}),
      )
      .mockRejectedValueOnce(new Error('rpc down'))
      .mockResolvedValueOnce(
        chainCoin({isDelegated: true, contractAddress: OURS}),
      );
    const store = storeFor(LISTED);
    expect(await store.dispatch(checkBatchDelegation()).unwrap()).toBeNull();
    expect(await store.dispatch(checkBatchDelegation()).unwrap()).toBeNull();
    expect(await store.dispatch(checkBatchDelegation()).unwrap()).toEqual(
      expect.objectContaining({address: LISTED.toLowerCase()}),
    );
    expect(getCoin).toHaveBeenCalledTimes(3);
  });
});

describe('revokeDelegation', () => {
  const baseCoin = {...coin, _id: 'other-eth'};
  const storeWithCoins = () =>
    configureMockStore([thunk])({
      ...makeState(null),
      wallets: {
        allWallets: [{...wallet, coins: [coin, baseCoin]}],
        currentWalletClientId: 'client1',
      },
    });

  beforeEach(() => jest.clearAllMocks());

  it('revokes with the coin given by coinId and reports confirmation', async () => {
    getCoin.mockResolvedValue({
      revokeDelegation: jest.fn(async () => ({hash: '0x' + '01'.repeat(32)})),
      waitForConfirmation: jest.fn(async () => ({status: 1})),
    });
    const result = await storeWithCoins()
      .dispatch(revokeDelegation({coinId: 'other-eth'}))
      .unwrap();
    expect(result).toEqual({status: 'confirmed'});
    expect(getCoin.mock.calls[0][1]).toBe(baseCoin);
  });

  it('counts a lost answer after sending as pending, not as failed', async () => {
    getCoin.mockResolvedValue({
      revokeDelegation: jest.fn(async () => ({hash: '0x' + '01'.repeat(32)})),
      waitForConfirmation: jest.fn(async () => {
        throw new Error('timeout of 30000ms exceeded');
      }),
    });
    await expect(
      storeWithCoins().dispatch(revokeDelegation()).unwrap(),
    ).resolves.toEqual({status: 'pending'});
  });

  it('rejects when the transaction failed on the network', async () => {
    getCoin.mockResolvedValue({
      revokeDelegation: jest.fn(async () => ({hash: '0x' + '01'.repeat(32)})),
      waitForConfirmation: jest.fn(async () => ({status: 'failed'})),
    });
    await expect(
      storeWithCoins().dispatch(revokeDelegation()).unwrap(),
    ).rejects.toEqual(
      expect.objectContaining({
        message: 'The transaction failed on the network.',
      }),
    );
  });
});

describe('walletConnect thunk: 32-byte message from a listed delegated account', () => {
  const LISTED = BATCH_DELEGATION_NOTICE_ADDRESSES[0];
  const HASH = '0x' + '5a'.repeat(32);
  const storeFor = (address, cleared = {}) =>
    configureMockStore([thunk])({
      ...makeState(null),
      wallets: {
        allWallets: [{...wallet, coins: [{...coin, address}]}],
        currentWalletClientId: 'client1',
        batchDelegationCleared: cleared,
      },
    });
  const personalSign = (address, message) =>
    walletConnect(
      basePayload({
        method: 'personal_sign',
        signTypeData: message,
        expectedSignerAddress: address,
        walletAddress: address,
      }),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getWalletConnect.mockReturnValue(connector);
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(),
    });
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('refuses with 5000 and never reaches the signer', async () => {
    const store = storeFor(LISTED);
    await store.dispatch(personalSign(LISTED, HASH));

    expect(executor.personalSign).not.toHaveBeenCalled();
    expect(errorReply().code).toBe(5000);
    expect(store.getActions().map(a => a.type)).toContain(
      'walletConnect/clearWalletConnectTransactionData',
    );
  });

  it('signs once the account has been cleared', async () => {
    const store = storeFor(LISTED, {[LISTED.toLowerCase()]: true});
    await store.dispatch(personalSign(LISTED, HASH));
    expect(executor.personalSign).toHaveBeenCalledTimes(1);
  });

  it('signs for an account that is not listed', async () => {
    await storeFor(FROM).dispatch(personalSign(FROM, HASH));
    expect(executor.personalSign).toHaveBeenCalledTimes(1);
  });

  it('signs a listed account message of another length', async () => {
    await storeFor(LISTED).dispatch(personalSign(LISTED, '0x48656c6c6f'));
    expect(executor.personalSign).toHaveBeenCalledTimes(1);
  });
});

describe('confirmBatchDelegationRemoved', () => {
  const LISTED = BATCH_DELEGATION_NOTICE_ADDRESSES[0];
  const OURS = OLD_BATCH_CONTRACT_ADDRESS.ethereum;
  let nextClient = 1;
  // A mock store whose state follows markBatchDelegationCleared, so the loop
  // can see the address become cleared.
  const liveStore = address => {
    const clientId = `confirm${nextClient++}`;
    let state = {
      ...makeState(null),
      wallets: {
        allWallets: [
          {
            ...wallet,
            clientId,
            coins: [{...coin, _id: 'eth-coin', address}],
          },
        ],
        currentWalletClientId: clientId,
        batchDelegationCleared: {},
      },
    };
    const applyCleared = () => next => action => {
      if (action.type === 'wallets/markBatchDelegationCleared') {
        state = {
          ...state,
          wallets: {
            ...state.wallets,
            batchDelegationCleared: {
              ...state.wallets.batchDelegationCleared,
              [action.payload]: true,
            },
          },
        };
      }
      return next(action);
    };
    return configureMockStore([thunk, applyCleared])(() => state);
  };
  const delegation = isDelegated => ({
    checkDelegation: jest.fn(async () => ({
      isDelegated,
      contractAddress: isDelegated ? OURS : null,
    })),
    estimateRevokeDelegationFee: jest.fn(async () => ({estimatedFee: '0'})),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    console.warn.mockRestore();
  });

  it('keeps checking until the chain shows the delegation removed', async () => {
    getCoin
      .mockResolvedValueOnce(delegation(true))
      .mockResolvedValueOnce(delegation(true))
      .mockResolvedValueOnce(delegation(false));
    const result = await liveStore(LISTED)
      .dispatch(confirmBatchDelegationRemoved({address: LISTED, intervalMs: 0}))
      .unwrap();
    expect(result).toBe(true);
    expect(getCoin).toHaveBeenCalledTimes(3);
  });

  it('gives up after the attempts while the revoke is still pending', async () => {
    getCoin.mockResolvedValue(delegation(true));
    const result = await liveStore(LISTED)
      .dispatch(
        confirmBatchDelegationRemoved({
          address: LISTED,
          attempts: 3,
          intervalMs: 0,
        }),
      )
      .unwrap();
    expect(result).toBe(false);
    expect(getCoin).toHaveBeenCalledTimes(3);
  });

  it('stops when the current wallet is not that address any more', async () => {
    const result = await liveStore('0x' + '12'.repeat(20))
      .dispatch(confirmBatchDelegationRemoved({address: LISTED, intervalMs: 0}))
      .unwrap();
    expect(result).toBe(false);
    expect(getCoin).not.toHaveBeenCalled();
  });
});

// Tampered-catalog contract repair (helper/contractRepairs.js), run after unlock.
describe('repairWalletContracts', () => {
  const BAD_ETH = '0x1796F4516d6e70bfCC8CEF9d40251F590ff4810b';
  const USDT_ETH = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const wallets = contractAddress => ({
    allWallets: [
      {
        clientId: 'w1',
        coins: [
          {
            _id: 'usdt',
            type: 'token',
            chain_name: 'ethereum',
            symbol: 'USDT',
            contractAddress,
            transactions: [{hash: 'x'}],
          },
        ],
      },
    ],
  });
  const scheduled = contractAddress => ({
    isSubmitting: false,
    pendingSubmitCount: 0,
    scheduledPayments: {
      w1: [
        {
          id: 'p1',
          chain: 'ethereum',
          asset: {symbol: 'USDT', contractAddress, decimals: 6},
        },
      ],
    },
  });
  const mockStore = configureMockStore([thunk]);

  beforeEach(() => jest.spyOn(logger, 'info').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it('dispatches the repair once and logs counts without addresses', () => {
    const store = mockStore({
      wallets: wallets(BAD_ETH),
      schedulePayment: scheduled(BAD_ETH),
    });
    expect(store.dispatch(repairWalletContracts())).toBe(2);
    expect(store.getActions()).toEqual([repairKnownBadContracts()]);
    expect(logger.info).toHaveBeenCalledWith('wallet.contract_repair', {
      coins: 1,
      scheduled_payments: 1,
      tokens: 'ethereum/USDT:1',
    });
    expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/0x/i);
  });

  it('does nothing when no coin needs repair', () => {
    const store = mockStore({
      wallets: wallets(USDT_ETH),
      schedulePayment: scheduled(USDT_ETH),
    });
    expect(store.dispatch(repairWalletContracts())).toBe(0);
    expect(store.getActions()).toEqual([]);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('the action repairs the coin and its scheduled payment', () => {
    const repairedCoin = walletsSlice.reducer(
      wallets(BAD_ETH),
      repairKnownBadContracts(),
    ).allWallets[0].coins[0];
    expect(repairedCoin).toMatchObject({
      contractAddress: USDT_ETH,
      transactions: [],
    });
    const payment = schedulePaymentReducer(
      scheduled(BAD_ETH),
      repairKnownBadContracts(),
    ).scheduledPayments.w1[0];
    expect(payment.asset).toEqual({
      symbol: 'USDT',
      contractAddress: USDT_ETH,
      decimals: 6,
    });
  });
});

// A refresh that started before the repair must not undo it.
describe('refresh results captured before repairKnownBadContracts', () => {
  const BAD_ETH = '0x1796F4516d6e70bfCC8CEF9d40251F590ff4810b';
  const USDT_ETH = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const usdt = (contractAddress, extra = {}) => ({
    _id: 'usdt',
    type: 'token',
    chain_name: 'ethereum',
    symbol: 'USDT',
    contractAddress,
    ...extra,
  });
  const eth = extra => ({
    _id: 'eth',
    type: 'coin',
    chain_name: 'ethereum',
    symbol: 'ETH',
    ...extra,
  });
  const stateWith = coins => ({
    allWallets: [{clientId: 'w1', coins, chain_existing_coin: {}}],
    currentWalletClientId: 'w1',
  });
  const coinsOf = state => state.allWallets[0].coins;
  const refreshCoinsDone = coinData =>
    refreshCoins.fulfilled({coinData, currentWalletClientId: 'w1'}, 'req-1');

  it('refreshCoins keeps the repaired coin and applies the rest', () => {
    // Refresh started while USDT still had the bad contract; repair ran since.
    const repaired = walletsSlice.reducer(
      stateWith([usdt(BAD_ETH, {balance: '5'}), eth({balance: '1'})]),
      repairKnownBadContracts(),
    );
    const next = walletsSlice.reducer(
      repaired,
      refreshCoinsDone([usdt(BAD_ETH, {balance: '0'}), eth({balance: '2'})]),
    );
    expect(coinsOf(next)[0]).toMatchObject({contractAddress: USDT_ETH});
    expect(coinsOf(next)[1]).toMatchObject({balance: '2'});
  });

  it('refreshCoins is unchanged when no repair happened', () => {
    const next = walletsSlice.reducer(
      stateWith([usdt(BAD_ETH, {balance: '5'})]),
      refreshCoinsDone([usdt(BAD_ETH, {balance: '0'})]),
    );
    expect(coinsOf(next)[0]).toMatchObject({
      contractAddress: BAD_ETH,
      balance: '0',
    });
    const good = walletsSlice.reducer(
      stateWith([usdt(USDT_ETH, {balance: '5'})]),
      refreshCoinsDone([usdt(USDT_ETH, {balance: '7'})]),
    );
    expect(coinsOf(good)[0]).toMatchObject({balance: '7'});
  });

  it('refreshCurrentCoin keeps the repaired coin but still updates its native coin', () => {
    const repaired = walletsSlice.reducer(
      stateWith([usdt(BAD_ETH), eth({balance: '1'})]),
      repairKnownBadContracts(),
    );
    const next = walletsSlice.reducer(
      repaired,
      refreshCurrentCoin.fulfilled(
        {
          updatedCurrentCoin: usdt(BAD_ETH, {balance: '0'}),
          updatedNativeCoin: eth({balance: '3'}),
          walletClientId: 'w1',
        },
        'req-2',
      ),
    );
    expect(coinsOf(next)[0]).toMatchObject({contractAddress: USDT_ETH});
    expect(coinsOf(next)[1]).toMatchObject({balance: '3'});
  });
});

// The approval amount the user set (approvalAmount): applied to the store's
// copy of the request only after the review checks, only to an approval of a
// fungible token; anything else is refused with 5000 and nothing is signed.
describe('walletConnect thunk: approval amount', () => {
  const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const SPENDER = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
  const SESSION = 'pairing-1';
  const UNLIMITED = 2n ** 256n - 1n;
  const word = amount => amount.toString(16).padStart(64, '0');
  const approveData = amount =>
    `0x095ea7b3${'0'.repeat(24)}${SPENDER.slice(2).toLowerCase()}${word(
      amount,
    )}`;
  const approveParams = {
    from: FROM,
    to: TOKEN,
    data: approveData(UNLIMITED),
    value: '0x0',
    gas: '0xea60',
    gasPrice: '0x1',
  };
  const PERMIT = {
    types: {
      EIP712Domain: [
        {name: 'name', type: 'string'},
        {name: 'chainId', type: 'uint256'},
        {name: 'verifyingContract', type: 'address'},
      ],
      Permit: [
        {name: 'owner', type: 'address'},
        {name: 'spender', type: 'address'},
        {name: 'value', type: 'uint256'},
        {name: 'nonce', type: 'uint256'},
        {name: 'deadline', type: 'uint256'},
      ],
    },
    primaryType: 'Permit',
    domain: {name: 'USD Coin', chainId: 1, verifyingContract: TOKEN},
    message: {
      owner: FROM,
      spender: SPENDER,
      value: UNLIMITED.toString(),
      nonce: 0,
      deadline: 1900000000,
    },
  };
  const TRON_CHAIN = 'tron:0x2b6653dc';
  const TRON_OWNER = 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo';
  const TRON_TOKEN = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const tronRaw = amount => ({
    contract: [
      {
        type: 'TriggerSmartContract',
        parameter: {
          type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
          value: {
            owner_address: TRON_OWNER,
            contract_address: TRON_TOKEN,
            data: `095ea7b3${'0'.repeat(24)}${'ad'.repeat(20)}${word(amount)}`,
          },
        },
      },
    ],
    ref_block_bytes: '4a1b',
    ref_block_hash: '0123456789abcdef',
    expiration: 1900000060000,
    fee_limit: 100000000,
    timestamp: 1900000000000,
  });
  const tronTx = amount => {
    const tx = {visible: true, raw_data: tronRaw(amount)};
    const pb = tronUtils.transaction.txJsonToPb(tx);
    return {
      ...tx,
      raw_data_hex: tronUtils.transaction.txPbToRawDataHex(pb),
      txID: tronUtils.transaction.txPbToTxID(pb).replace(/^0x/, ''),
    };
  };
  const tronCoin = {
    _id: 'trx',
    chain_name: 'tron',
    type: 'coin',
    address: TRON_OWNER,
    symbol: 'TRX',
  };
  const signer = {
    ...wallet,
    coins: [coin, tronCoin],
    walletData: {[SESSION]: {}},
  };
  const stateWith = pending => ({
    ...makeState(pending),
    wallets: {allWallets: [signer], currentWalletClientId: 'client1'},
  });
  const reviewedApprove = () => {
    const tx = buildEvmWalletConnectTx(approveParams, {chainId: CHAIN});
    return {tx, digest: getEvmWalletConnectTxDigest(tx)};
  };
  const tronExecutor = {signRawTransaction: jest.fn(async () => ({result: 1}))};

  let store;
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getWalletConnect.mockReturnValue(connector);
    getCoin.mockResolvedValue({
      chain: executor,
      waitForConfirmation: jest.fn(),
    });
    executor.signTypedData = jest.fn(async () => '0xtypedsig');
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    checkWalletConnectApprovalToken.mockResolvedValue({
      fungible: true,
      known: true,
      decimals: 6,
      symbol: 'USDT',
      balance: '1',
    });
    store = configureMockStore([thunk])(
      stateWith(pendingRequest({sessionId: SESSION, params: [approveParams]})),
    );
  });
  afterEach(() => {
    console.error.mockRestore();
    logger.warn.mockRestore();
  });

  const approve = overrides =>
    store.dispatch(
      walletConnect(
        basePayload({
          transactionData: reviewedApprove().tx,
          reviewedTxDigest: reviewedApprove().digest,
          reviewedRequestId: REQUEST_ID,
          approvalAmount: '5000000',
          ...overrides,
        }),
      ),
    );

  it('signs the approve with the amount the user set; the rest as the dApp asked', async () => {
    await approve();
    expect(executor.sendRawTransaction).toHaveBeenCalledTimes(1);
    const {payload} = executor.sendRawTransaction.mock.calls[0][0];
    expect(payload.transactionData).toEqual({
      ...reviewedApprove().tx,
      data: approveData(5000000n),
    });
    expect(checkWalletConnectApprovalToken).toHaveBeenCalledWith({
      // The canonical tx carries addresses in lower case.
      editable: expect.objectContaining({
        kind: 'evmApprove',
        token: TOKEN.toLowerCase(),
      }),
      chainName: 'ethereum',
      coins: signer.coins,
      customRpcUrl: null,
    });
  });

  it('applies the amount and the fee settings together', async () => {
    await approve({feeOverrides: {gasPrice: '2'}});
    const {payload} = executor.sendRawTransaction.mock.calls[0][0];
    expect(payload.transactionData).toEqual({
      ...reviewedApprove().tx,
      data: approveData(5000000n),
      gasPrice: '0x2',
    });
  });

  it('still checks the dApp request first', async () => {
    store = configureMockStore([thunk])(
      stateWith(
        pendingRequest({
          sessionId: SESSION,
          params: [{...approveParams, to: FROM}],
        }),
      ),
    );
    await approve();
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(checkWalletConnectApprovalToken).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Request changed after review',
    });
  });

  it('refuses when the token is not a fungible token (an NFT, or unreadable)', async () => {
    checkWalletConnectApprovalToken.mockResolvedValue({fungible: false});
    await approve();
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Approval amount not valid',
    });
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({type: 'errorToast', title: 'Request not sent'}),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'walletconnect.approval_edit_refused',
      {method: 'eth_sendTransaction', chain_name: 'ethereum', reason: 'token'},
    );
    expect(store.getActions().map(a => a.type)).toContain(
      'walletConnect/clearWalletConnectTransactionData',
    );
  });

  it('refuses an amount on a request that is not an approve', async () => {
    store = configureMockStore([thunk])(
      stateWith(pendingRequest({sessionId: SESSION})),
    );
    const {tx, digest} = reviewed();
    await approve({transactionData: tx, reviewedTxDigest: digest});
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Approval amount not valid',
    });
  });

  it.each([
    ['zero', '0'],
    ['a negative', '-1'],
    ['text', 'abc'],
    ['a number', 5000000],
    ['above uint256', (2n ** 256n).toString()],
  ])('refuses %s and signs nothing', async (_, approvalAmount) => {
    await approve({approvalAmount});
    expect(executor.sendRawTransaction).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Approval amount not valid',
    });
  });

  const permitStore = (pendingOverrides = {}) =>
    configureMockStore([thunk])(
      stateWith(
        pendingRequest({
          sessionId: SESSION,
          method: 'eth_signTypedData_v4',
          params: [FROM, JSON.stringify(PERMIT)],
          ...pendingOverrides,
        }),
      ),
    );
  const approvePermit = (reviewedPermit, overrides) =>
    store.dispatch(
      walletConnect(
        basePayload({
          method: 'eth_signTypedData_v4',
          signTypeData: reviewedPermit,
          reviewedRequestId: REQUEST_ID,
          approvalAmount: '7',
          ...overrides,
        }),
      ),
    );

  it('signs the stored Permit with the amount set when it is the one reviewed', async () => {
    store = permitStore();
    // The screen's copy may be an object while the store holds the text.
    await approvePermit(PERMIT);
    expect(executor.signTypedData).toHaveBeenCalledTimes(1);
    const {signTypeData} = executor.signTypedData.mock.calls[0][0];
    expect(JSON.parse(signTypeData)).toEqual({
      ...PERMIT,
      message: {...PERMIT.message, value: '7'},
    });
  });

  it('refuses a Permit amount when the stored request is not the one reviewed', async () => {
    store = permitStore();
    const reviewedOther = {
      ...PERMIT,
      message: {...PERMIT.message, spender: FROM},
    };
    await approvePermit(JSON.stringify(reviewedOther));
    expect(executor.signTypedData).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Request changed after review',
    });
    expect(logger.warn).toHaveBeenCalledWith(
      'walletconnect.approval_edit_refused',
      {
        method: 'eth_signTypedData_v4',
        chain_name: 'ethereum',
        reason: 'changed',
      },
    );
  });

  it('refuses a Permit amount for a request of another session', async () => {
    store = permitStore({topic: 'topic-2'});
    await approvePermit(JSON.stringify(PERMIT));
    expect(executor.signTypedData).not.toHaveBeenCalled();
    expect(errorReply()?.code).toBe(5000);
  });

  it('refuses a Permit amount when the reviewed request is not the pending one', async () => {
    store = configureMockStore([thunk])(
      stateWith(
        pendingRequest({
          sessionId: SESSION,
          method: 'eth_signTypedData_v4',
          params: [FROM, JSON.stringify(PERMIT)],
        }),
      ),
    );
    await store.dispatch(
      walletConnect(
        basePayload({
          method: 'eth_signTypedData_v4',
          signTypeData: JSON.stringify(PERMIT),
          reviewedRequestId: REQUEST_ID + 1,
          approvalAmount: '7',
        }),
      ),
    );
    expect(executor.signTypedData).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Approval amount not valid',
    });
  });

  it('signs the Tron approve with the amount set and a matching hex and txID', async () => {
    getCoin.mockResolvedValue({chain: tronExecutor});
    const original = tronTx(2n ** 256n - 1n);
    store = configureMockStore([thunk])(
      stateWith(
        pendingRequest({
          sessionId: SESSION,
          chainId: TRON_CHAIN,
          method: 'tron_signTransaction',
          params: {address: TRON_OWNER, transaction: {transaction: original}},
        }),
      ),
    );
    await store.dispatch(
      walletConnect(
        basePayload({
          chain_name: 'tron',
          chainId: TRON_CHAIN,
          method: 'tron_signTransaction',
          walletAddress: TRON_OWNER,
          transactionData: original,
          signTypeData: original,
          reviewedRequestId: REQUEST_ID,
          approvalAmount: '5000000',
        }),
      ),
    );
    expect(tronExecutor.signRawTransaction).toHaveBeenCalledTimes(1);
    const {payload} = tronExecutor.signRawTransaction.mock.calls[0][0];
    expect(payload.transactionData).toEqual(tronTx(5000000n));
    expect(tronUtils.transaction.txCheck(payload.transactionData)).toBe(true);
  });

  it('refuses a Tron amount when the stored transaction is not the one reviewed', async () => {
    getCoin.mockResolvedValue({chain: tronExecutor});
    const reviewedTx = tronTx(1000000n);
    store = configureMockStore([thunk])(
      stateWith(
        pendingRequest({
          sessionId: SESSION,
          chainId: TRON_CHAIN,
          method: 'tron_signTransaction',
          params: {
            address: TRON_OWNER,
            transaction: {transaction: tronTx(2n ** 256n - 1n)},
          },
        }),
      ),
    );
    await store.dispatch(
      walletConnect(
        basePayload({
          chain_name: 'tron',
          chainId: TRON_CHAIN,
          method: 'tron_signTransaction',
          walletAddress: TRON_OWNER,
          transactionData: reviewedTx,
          signTypeData: reviewedTx,
          reviewedRequestId: REQUEST_ID,
          approvalAmount: '5000000',
        }),
      ),
    );
    expect(tronExecutor.signRawTransaction).not.toHaveBeenCalled();
    expect(errorReply()).toEqual({
      code: 5000,
      message: 'Request changed after review',
    });
  });
});
