/**
 * The payment is out. One lost answer to "what became of it?" does not end
 * the wait, and a payment that failed on the network is reported as failed,
 * not thrown.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/waitForConfirmation.test.js
 */
import {AptosChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/AptosChain';
import {FilecoinChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/FilecoinChain';
import {TezosChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TezosChain';
import {TonChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TonChain';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
  config: {},
}));
jest.mock('utils/wlData', () => ({WL_APP_NAME: 'KIML Wallet'}), {
  virtual: true,
});
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
  isSwapBlockingError: jest.fn(() => false),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'http://node.test'),
  getPremiumRPCUrl: jest.fn(() => ''),
  getFreeRPCUrl: jest.fn(() => ['http://node.test']),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  attachRpcSession: jest.fn(),
  buildRpcProxyUrl: jest.fn(() => 'http://node.test'),
  buildScanProxyUrl: jest.fn(() => 'http://node.test'),
  rpcSessionAdapter: {},
  withRpcSessionFetch: jest.fn(f => f),
}));

let mockWaitMsg;
jest.mock('filecoin.js', () => ({
  HttpJsonRpcConnector: class {},
  LotusClient: class {
    state = {waitMsg: (...args) => mockWaitMsg(...args)};
  },
  LotusWalletProvider: class {},
  MnemonicWalletProvider: class {},
}));

let mockAptosWait;
jest.mock('@aptos-labs/ts-sdk', () => ({
  Aptos: class {
    waitForTransaction = (...args) => mockAptosWait(...args);
  },
  AptosConfig: class {},
  Network: {},
}));

// Runs a wait to its end with the clock turned forward.
const outcome = async promise => {
  let result;
  promise.then(
    value => (result = {value}),
    error => (result = {error}),
  );
  for (let i = 0; i < 40 && !result; i++) {
    await jest.advanceTimersByTimeAsync(5000);
  }
  return result;
};
// Fails the first `failures` times, then answers.
const flaky = (answer, failures = 1) => {
  let asked = 0;
  return jest.fn(async () => {
    asked += 1;
    if (asked <= failures) {
      throw new Error('one lost answer');
    }
    return answer;
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('one lost answer does not end the wait', () => {
  it('Tezos', async () => {
    const status = flaky('applied');
    expect(
      await outcome(
        TezosChain().waitForConfirmation({
          transaction: {status},
          interval: 5000,
        }),
      ),
    ).toEqual({value: true});
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('TON', async () => {
    const getSeqno = flaky(6);
    expect(
      await outcome(
        TonChain().waitForConfirmation({
          transaction: {seqno: 5, walletContract: {getSeqno}},
        }),
      ),
    ).toEqual({value: true});
    expect(getSeqno).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      'Tezos',
      ask =>
        TezosChain().waitForConfirmation({
          transaction: {status: ask},
          retries: 3,
        }),
    ],
    [
      'TON',
      ask =>
        TonChain().waitForConfirmation({
          transaction: {seqno: 5, walletContract: {getSeqno: ask}},
        }),
    ],
  ])('%s: no answer at all ends as pending', async (_, wait) => {
    expect(await outcome(wait(flaky(null, 1000)))).toEqual({value: 'pending'});
  });
});

describe('a failure on the network is an answer', () => {
  it('Filecoin', async () => {
    mockWaitMsg = jest.fn(async () => ({Receipt: {ExitCode: 6}}));
    expect(
      await outcome(
        FilecoinChain('filecoin').waitForConfirmation({
          transaction: 'cid',
          interval: 5000,
          retries: 15,
        }),
      ),
    ).toEqual({value: {status: 'failed'}});
  });

  it('Aptos', async () => {
    const wait = () =>
      outcome(AptosChain().waitForConfirmation({transaction: '0xa'}));
    mockAptosWait = jest.fn(async () => ({success: false, hash: '0xa'}));
    expect(await wait()).toEqual({value: {status: 'failed', hash: '0xa'}});
    mockAptosWait = jest.fn(async () => ({success: true, hash: '0xa'}));
    expect(await wait()).toEqual({value: {success: true, hash: '0xa'}});
  });
});
