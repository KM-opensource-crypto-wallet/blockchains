/**
 * PolkadotChain's history out of Subscan's answers (read by
 * helper/polkadotHistory, which has its own tests).
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain.history.test.js
 */
import {PolkadotChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain';
import {PolkadotScan} from 'dok-wallet-blockchain-networks/service/PolkadotScan';

jest.mock('@polkadot/api', () => ({ApiPromise: {}, WsProvider: jest.fn()}));
jest.mock(
  'dok-wallet-blockchain-networks/rpcUrls/polkadotHttpProvider',
  () => ({PolkadotHttpProvider: jest.fn()}),
);
jest.mock('@polkadot/keyring', () => ({Keyring: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(),
  getFreeRPCUrl: jest.fn(() => []),
}));
jest.mock('dok-wallet-blockchain-networks/service/PolkadotScan', () => ({
  PolkadotScan: {
    getTransactions: jest.fn(),
    getTransaction: jest.fn(),
    getLatestBlockNumber: jest.fn(async () => 110),
  },
}));

const ME = '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5';
const OTHER = '14E5nqKAp3oAJcmzgZhUD2RcptBeUBScxKHgJKU4HPNcKVf3';

it('lists at most 20 payments, each transaction once', async () => {
  const transfer = hash => ({
    hash,
    from: ME,
    to: OTHER,
    amount_v2: '5',
    success: hash !== 'h0',
    module: 'balances',
    block_num: 100,
    block_timestamp: 1700000000,
  });
  PolkadotScan.getTransactions.mockResolvedValue({
    data: Array.from({length: 60}, (_, i) => transfer(`h${i >> 1}`)),
  });
  const rows = await PolkadotChain().getTransactions({address: ME});
  expect(rows).toHaveLength(20);
  expect(rows[0]).toMatchObject({
    link: 'h0',
    status: 'FAILED',
    amount: '10',
    from: ME,
    to: OTHER,
    blockNumber: 100,
  });
  expect(rows[1].status).toBe('SUCCESS');
});

describe('the page of a payment', () => {
  const page = async data => {
    PolkadotScan.getTransaction.mockResolvedValue({data});
    return (await PolkadotChain().getTransaction({txHash: 'h', address: ME}))
      .data;
  };

  // The explorer knows a new payment only after a while: until then the page
  // keeps "Pending" and asks again.
  it('has no answer while the explorer does not know the payment', async () => {
    await expect(page(null)).resolves.toBeNull();
  });

  it('has no outcome while the payment waits for its block', async () => {
    const data = await page({
      success: false,
      pending: true,
      account_id: ME,
      block_num: 0,
      params: [
        {name: 'dest', value: {Id: OTHER}},
        {name: 'value', value: '700'},
      ],
    });
    expect(data).toBeNull();
  });

  it('gives only the outcome when it holds no payment of this address', async () => {
    const data = await page({success: true, block_num: 100, event: []});
    expect(data).toMatchObject({
      isStatusOnly: true,
      status: 'SUCCESS',
      confirmations: 10,
    });
  });

  it('shows amount, receiver and outcome', async () => {
    const data = await page({
      success: false,
      account_id: ME,
      block_num: 100,
      event: [],
      params: [
        {name: 'dest', value: {Id: OTHER}},
        {name: 'value', value: '700'},
      ],
    });
    expect(data).toMatchObject({
      status: 'FAILED',
      from: ME,
      to: OTHER,
      amount: '700',
    });
  });
});
