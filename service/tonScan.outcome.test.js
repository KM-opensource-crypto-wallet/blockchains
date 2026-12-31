/**
 * TonScan.getPaymentOutcome: what became of a payment the wallet contract has
 * processed. The answers are cut down from toncenter's
 * /api/v3/transactionsByMessage and /api/v3/transactions.
 *
 *   npx jest dok-wallet-blockchain-networks/service/tonScan.outcome.test.js
 */
import {TonScan} from 'dok-wallet-blockchain-networks/service/tonScan';
import {TonScanAPI} from 'dok-wallet-blockchain-networks/config/tonScan';

jest.mock('dok-wallet-blockchain-networks/config/tonScan', () => ({
  TonScanAPI: {get: jest.fn()},
}));

const payment = {
  account: '0:AB',
  lt: '100',
  trace_id: 'trace-1',
  in_msg: {source: null, destination: '0:AB'},
  out_msgs: [{source: '0:AB', destination: '0:CD'}],
};
const atTokenAccount = overrides => ({
  account: '0:CD',
  lt: '101',
  trace_id: 'trace-1',
  in_msg: {source: '0:AB', destination: '0:CD'},
  description: {aborted: false},
  ...overrides,
});
const outcomeOf = async ({payments = [payment], account, isToken = false}) => {
  TonScanAPI.get.mockImplementation(async path => ({
    data: {
      transactions: path.endsWith('/transactionsByMessage')
        ? payments
        : account,
    },
  }));
  return TonScan.getPaymentOutcome({msgHash: 'ab'.repeat(32), isToken});
};

beforeEach(() => {
  TonScanAPI.get.mockReset();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  console.error.mockRestore();
});

it('is a failure when no message left the wallet', async () => {
  const payments = [{...payment, out_msgs: []}];
  await expect(outcomeOf({payments})).resolves.toBe('failed');
  await expect(outcomeOf({payments, isToken: true})).resolves.toBe('failed');
});

it('is sent when the money left the wallet', async () => {
  await expect(outcomeOf({})).resolves.toBe('sent');
  expect(TonScanAPI.get).toHaveBeenCalledTimes(1);
});

it('is a failure when the token account refused the payment', async () => {
  await expect(
    outcomeOf({
      isToken: true,
      account: [atTokenAccount({description: {aborted: true}})],
    }),
  ).resolves.toBe('failed');
  expect(TonScanAPI.get).toHaveBeenLastCalledWith(
    '/api/v3/transactions',
    expect.objectContaining({
      params: expect.objectContaining({account: '0:CD', start_lt: '100'}),
    }),
  );
});

it('is sent when the token account passed it on', async () => {
  await expect(
    outcomeOf({isToken: true, account: [atTokenAccount({})]}),
  ).resolves.toBe('sent');
});

it.each([
  ['the index does not know the payment yet', {payments: []}],
  [
    'it says nothing about messages',
    {payments: [{...payment, out_msgs: null}]},
  ],
  [
    'only another payment reached the token account',
    {
      isToken: true,
      account: [
        atTokenAccount({trace_id: 'trace-2', description: {aborted: true}}),
        atTokenAccount({
          in_msg: {source: '0:EF'},
          description: {aborted: true},
        }),
      ],
    },
  ],
  ['no list came', {isToken: true, account: undefined}],
  [
    'the end is not told',
    {isToken: true, account: [atTokenAccount({description: undefined})]},
  ],
])('is not known when %s', async (_, answers) => {
  await expect(outcomeOf(answers)).resolves.toBeNull();
});

it('is not known when nobody answers', async () => {
  TonScanAPI.get.mockRejectedValue(new Error('timeout'));
  await expect(
    TonScan.getPaymentOutcome({msgHash: 'ab'.repeat(32), isToken: true}),
  ).resolves.toBeNull();
});
