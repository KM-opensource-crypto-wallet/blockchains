/**
 * TonScan.hasReturned: whether the money of a payment came back. The answers
 * are cut down from toncenter's /api/v3/transactions.
 *
 *   npx jest dok-wallet-blockchain-networks/service/tonScan.returned.test.js
 */
import {TonScan} from 'dok-wallet-blockchain-networks/service/tonScan';
import {TonScanAPI} from 'dok-wallet-blockchain-networks/config/tonScan';

jest.mock('dok-wallet-blockchain-networks/config/tonScan', () => ({
  TonScanAPI: {get: jest.fn()},
}));

const transaction = {
  account: '0:AB',
  lt: '100',
  trace_id: 'trace-1',
  out_msgs: [{destination: '0:CD'}, {destination: '0:EF'}],
};
const single = {...transaction, out_msgs: [{destination: '0:CD'}]};
const later = (trace_id, bounced, source = '0:CD') => ({
  account: '0:AB',
  lt: '110',
  trace_id,
  in_msg: {bounced, source},
});
const hasReturned = async (transactions, payment = transaction) => {
  TonScanAPI.get.mockResolvedValue({data: {transactions}});
  return TonScan.hasReturned({transaction: payment});
};

it('asks for what the account got after the payment', async () => {
  await expect(
    hasReturned([transaction, later('trace-1', true)], single),
  ).resolves.toBe(true);
  expect(TonScanAPI.get).toHaveBeenCalledWith(
    '/api/v3/transactions',
    expect.objectContaining({
      params: expect.objectContaining({account: '0:AB', start_lt: '100'}),
    }),
  );
});

it.each([
  ['nothing came', [transaction]],
  ['another payment came back', [transaction, later('trace-2', true)]],
  ['the receiver answered', [transaction, later('trace-1', false)]],
  // The page shows the money of all of them.
  [
    'only one of two receivers sent it back',
    [transaction, later('trace-1', true, '0:EF')],
  ],
  [
    'one receiver sent two messages back',
    [transaction, later('trace-1', true), later('trace-1', true)],
  ],
  ['no list came', undefined],
])('is no when %s', async (_, transactions) => {
  await expect(hasReturned(transactions)).resolves.toBe(false);
});

it('is yes when every receiver sent it back', async () => {
  await expect(
    hasReturned([
      transaction,
      later('trace-1', true, '0:EF'),
      later('trace-1', true),
    ]),
  ).resolves.toBe(true);
});

it('is no when the payment itself has no trace, or nobody answers', async () => {
  await expect(
    hasReturned([later(undefined, true)], {
      ...single,
      trace_id: undefined,
    }),
  ).resolves.toBe(false);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  TonScanAPI.get.mockRejectedValue(new Error('timeout'));
  await expect(TonScan.hasReturned({transaction})).resolves.toBe(false);
  console.error.mockRestore();
});
