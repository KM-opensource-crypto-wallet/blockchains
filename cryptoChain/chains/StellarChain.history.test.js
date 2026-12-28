/**
 * The Stellar history: XLM that moved for the asked address, by Horizon's
 * operations (cut down). Other assets and payments of others never show.
 *
 * Runner: node-env jest config (like StellarChain.send.test.js).
 */
import * as StellarSdk from '@stellar/stellar-sdk';
import {StellarChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/StellarChain';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  config: {},
}));
jest.mock('stellar-hd-wallet', () => ({}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'https://horizon.test'),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
  isValidStringWithValue: jest.fn(),
}));

const operation = extra => ({
  type: 'payment',
  asset_type: 'native',
  from: 'a',
  to: 'me',
  amount: '5.0000000',
  created_at: '2026-12-26T00:00:00Z',
  transaction_hash: 'h',
  transaction_successful: true,
  ...extra,
});

// Horizon's builders: every step gives the same object, `call` the records.
const builder = records => {
  const pageFrom = start => async () => {
    if (records instanceof Error) {
      throw records;
    }
    return {
      records: records.slice(start, start + 200),
      next: pageFrom(start + 200),
    };
  };
  const steps = {call: jest.fn(pageFrom(0))};
  for (const step of [
    'forAccount',
    'forTransaction',
    'includeFailed',
    'join',
    'order',
    'limit',
  ]) {
    steps[step] = jest.fn(() => steps);
  }
  return steps;
};

let operations;
let effects;
const read = async (records, effectRecords = []) => {
  const {prototype} = StellarSdk.Horizon.Server;
  operations = builder(records);
  jest.spyOn(prototype, 'operations').mockReturnValue(operations);
  effects = builder(effectRecords);
  jest.spyOn(prototype, 'effects').mockReturnValue(effects);
  jest.spyOn(prototype, 'ledgers').mockReturnValue(builder([{sequence: 110}]));
  jest.spyOn(prototype, 'transactions').mockReturnValue({
    transaction: () => ({
      call: async () => ({
        id: 'h',
        ledger_attr: 100,
        successful: records[0]?.transaction_successful,
        created_at: '2026-12-26T00:00:00Z',
      }),
    }),
  });
  const chain = StellarChain();
  const rows = await chain.getTransactions({address: 'me'});
  const {data} = await chain.getTransaction({txHash: 'h', address: 'me'});
  return {rows, data};
};

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  expect(console.error).not.toHaveBeenCalled();
  jest.restoreAllMocks();
});

it.each([
  [
    'the own payment among many of one transaction',
    [
      operation({to: 'b', amount: '900.0000000'}),
      operation({amount: '0.0000001'}),
    ],
    {from: 'a', to: 'me', amount: '1', status: 'SUCCESS'},
  ],
  [
    'the first payment to a new account',
    [
      operation({
        type: 'create_account',
        funder: 'a',
        account: 'me',
        starting_balance: '2.0000000',
        from: undefined,
        to: undefined,
      }),
    ],
    {from: 'a', to: 'me', amount: '20000000'},
  ],
  [
    'the XLM of a payment that arrives in another asset',
    [
      operation({
        type: 'path_payment_strict_send',
        from: 'me',
        to: 'b',
        asset_type: 'credit_alphanum4',
        amount: '900.0000000',
        source_asset_type: 'native',
        source_amount: '3.0000000',
      }),
    ],
    {from: 'me', to: 'b', amount: '30000000'},
  ],
  [
    'a payment that failed',
    [operation({from: 'me', to: 'b', transaction_successful: false})],
    {from: 'me', to: 'b', amount: '50000000', status: 'FAIL'},
  ],
])('shows %s', async (_, records, expected) => {
  const {rows, data} = await read(records);
  expect(rows).toEqual([expect.objectContaining(expected)]);
  expect(data).toMatchObject({
    ...expected,
    isStatusOnly: false,
    confirmations: 10,
  });
});

// These operations do not say the amount: Horizon has it in their effects.
const effect = (operationId, extra) => ({
  id: `0${operationId}-0000000002`,
  type: 'account_credited',
  account: 'me',
  asset_type: 'native',
  amount: '7.0000000',
  ...extra,
});
const noAmount = extra =>
  operation({
    id: '270582939648139265',
    from: undefined,
    to: undefined,
    amount: undefined,
    asset_type: undefined,
    ...extra,
  });
const claim = noAmount({type: 'claim_claimable_balance', claimant: 'me'});

it.each([
  [
    'the rest of an account that was closed',
    noAmount({type: 'account_merge', source_account: 'a', into: 'me'}),
    effect('270582939648139265'),
    {from: 'a', to: 'me', amount: '70000000'},
  ],
  [
    'the own account that was closed',
    noAmount({type: 'account_merge', source_account: 'me', into: 'b'}),
    effect('270582939648139265', {type: 'account_debited'}),
    {from: 'me', to: 'b', amount: '70000000'},
  ],
  [
    'XLM somebody had put aside for this account',
    claim,
    effect('270582939648139265'),
    {from: null, to: 'me', amount: '70000000'},
  ],
])('shows %s', async (_, record, moved, expected) => {
  const {rows, data} = await read([record], [moved]);
  expect(rows).toEqual([expect.objectContaining(expected)]);
  expect(data).toMatchObject({...expected, isStatusOnly: false});
});

// A claim has three effects, so 200 of them end before 200 operations do.
it('reads on when the effects of a claim are not among the first', async () => {
  const others = Array.from({length: 200}, () => effect('270582939648139266'));
  const {rows, data} = await read(
    [claim],
    [...others, effect('270582939648139265')],
  );
  expect(rows).toMatchObject([{to: 'me', amount: '70000000'}]);
  expect(data).toMatchObject({to: 'me', amount: '70000000'});
});

it('still shows the payments when the effects give no answer', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const {rows, data} = await read(
    [operation({transaction_hash: 'paid'}), claim],
    new Error('Too Many Requests'),
  );
  expect(rows).toMatchObject([{link: 'paid', amount: '50000000'}]);
  expect(data).toMatchObject({status: 'SUCCESS'});
});

it('shows XLM put aside for others', async () => {
  const claimants = [{destination: 'me'}, {destination: 'b'}];
  const {rows} = await read([
    operation({
      type: 'create_claimable_balance',
      source_account: 'me',
      asset: 'native',
      claimants,
      from: undefined,
      to: undefined,
      asset_type: undefined,
    }),
  ]);
  expect(rows).toMatchObject([{from: 'me', to: 'b', amount: '50000000'}]);
});

it.each([
  [
    'a claim of another asset',
    claim,
    [effect('270582939648139265', {asset_type: 'credit_alphanum12'})],
  ],
  [
    'a claim whose effect is of another account',
    claim,
    [effect('270582939648139265', {account: 'b'})],
  ],
  ['a claim beside another payment', claim, [effect('270582939648139266')]],
  [
    'XLM that is only put aside for this account',
    operation({
      type: 'create_claimable_balance',
      source_account: 'a',
      asset: 'native',
      claimants: [{destination: 'me'}],
      from: undefined,
      to: undefined,
      asset_type: undefined,
    }),
    [],
  ],
])('leaves out %s', async (_, record, moved) => {
  const {rows} = await read([record], moved);
  expect(rows).toEqual([]);
});

it('asks for the effects only when an operation does not say its amount', async () => {
  await read([operation()]);
  expect(effects.call).not.toHaveBeenCalled();
});

it('leaves out the transaction the answer ends in', async () => {
  const records = Array.from({length: 200}, (_, i) =>
    operation({transaction_hash: i < 199 ? 'whole' : 'cut'}),
  );
  const {rows} = await read(records);
  expect(rows.map(({link}) => link)).toEqual(['whole']);
});

// Anyone can make an asset and send it here.
it.each([
  [
    'another asset',
    operation({asset_type: 'credit_alphanum4', asset_code: 'XLM'}),
  ],
  ['a payment between others', operation({to: 'b'})],
  ['a trust line', operation({type: 'change_trust', from: undefined})],
])('leaves out %s', async (_, record) => {
  const {rows, data} = await read([record]);
  expect(rows).toEqual([]);
  expect(data).toMatchObject({isStatusOnly: true, status: 'SUCCESS'});
});

it('asks for failed payments too, and for all operations of a page', async () => {
  await read([operation()]);
  expect(operations.includeFailed).toHaveBeenCalledWith(true);
  expect(operations.join).toHaveBeenCalledWith('transactions');
  expect(operations.limit.mock.calls).toEqual([[200], [100]]);
});

describe('balance and history without an answer', () => {
  const failWith = status => {
    const error = Object.assign(new Error(`status ${status}`), {
      name: status === 404 ? 'NotFoundError' : 'NetworkError',
      response: {status},
    });
    const {prototype} = StellarSdk.Horizon.Server;
    jest.spyOn(prototype, 'operations').mockReturnValue(builder(error));
    jest.spyOn(prototype, 'loadAccount').mockRejectedValue(error);
    return StellarChain();
  };

  it('are empty for an account that does not exist yet', async () => {
    const chain = failWith(404);
    await expect(chain.getBalance({address: 'me'})).resolves.toBe('0');
    await expect(chain.getTransactions({address: 'me'})).resolves.toEqual([]);
  });

  it('fail when the node does not answer', async () => {
    const chain = failWith(504);
    await expect(chain.getBalance({address: 'me'})).rejects.toThrow('504');
    await expect(chain.getTransactions({address: 'me'})).rejects.toThrow('504');
    console.error.mockClear();
  });
});
