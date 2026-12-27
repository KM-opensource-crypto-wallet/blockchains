import {decodeAddress} from '@polkadot/util-crypto';
import {u8aToHex} from '@polkadot/util';
import {
  readDotExtrinsic,
  readDotTransfers,
} from 'dok-wallet-blockchain-networks/helper/polkadotHistory';

/**
 * Subscan's transfers and single transactions, read for one address.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/polkadotHistory.test.js
 */
const ME = '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5';
const OTHER = '14E5nqKAp3oAJcmzgZhUD2RcptBeUBScxKHgJKU4HPNcKVf3';
const THIRD = '13UVJyLnbVp9RBZYFwFGyDvVd1y27Tt8tkntv6Q7JVPhFsTB';
const hex = address => u8aToHex(decodeAddress(address));

const transfer = extra => ({
  from: OTHER,
  to: ME,
  hash: '0x1',
  success: true,
  amount_v2: '5000000000',
  module: 'balances',
  asset_symbol: 'DOT',
  ...extra,
});

describe('readDotTransfers', () => {
  const read = transfers =>
    readDotTransfers(transfers, ME).map(({item, ...row}) => row);

  it('makes one row of a batch, with all that this address paid', () => {
    expect(
      read([
        transfer({from: ME, to: OTHER, amount_v2: '10'}),
        transfer({from: ME, to: THIRD, amount_v2: '30'}),
      ]),
    ).toEqual([{isDone: true, from: ME, to: THIRD, amount: '40'}]);
  });

  // Subscan gives at most 100 transfers, so a batch can be cut off.
  it('leaves out the batch the answer ends in', () => {
    const rows = Array.from({length: 99}, (_, i) =>
      transfer({hash: `0x${i >> 1}`}),
    );
    const last = transfer({from: ME, to: OTHER, hash: '0xlast'});
    expect(read([...rows, last])).toHaveLength(50);
    expect(read([...rows.slice(1), last])).toHaveLength(51);
  });

  // Anyone can make a token on Asset Hub and call it DOT.
  it.each([
    ['USDT', {module: 'assets', asset_symbol: 'USDT', asset_unique_id: 'x'}],
    [
      'a token that is only called DOT',
      {
        module: 'assets',
        asset_symbol: 'DOT',
        asset_unique_id: 'standard_assets/1',
        asset_type: 'assets',
      },
    ],
    [
      'one without an id',
      {module: 'assets', asset_symbol: 'DOT', asset_type: 'assets'},
    ],
  ])('leaves out %s', (_, extra) => {
    expect(read([transfer(extra)])).toEqual([]);
  });

  it('takes DOT that another part of the network moved', () => {
    expect(
      read([transfer({module: 'xcm', asset_unique_id: 'DOT'})]),
    ).toHaveLength(1);
  });

  it('keeps payments without a transaction hash apart', () => {
    const rows = [1, 2].map(id => transfer({hash: '', transfer_id: id}));
    expect(read(rows)).toHaveLength(2);
    expect(read([transfer({hash: ''}), transfer({hash: ''})])).toHaveLength(2);
  });

  it('says that a payment failed', () => {
    expect(read([transfer({success: false})])).toMatchObject([
      {isDone: false, amount: '5000000000'},
    ]);
  });
});

describe('readDotExtrinsic', () => {
  const params = object =>
    Object.entries(object).map(([name, value]) => ({name, value}));
  const call = (to, value) => ({
    call_module: 'Balances',
    call_name: 'transfer_keep_alive',
    params: params({dest: {Id: hex(to)}, value}),
  });
  const moved = (from, to, amount) => ({
    module_id: 'balances',
    event_id: 'Transfer',
    params: JSON.stringify(params({from: hex(from), to: hex(to), amount})),
  });
  const extrinsic = extra => ({
    account_id: ME,
    success: true,
    event: [],
    params: params({dest: {Id: hex(OTHER)}, value: '700'}),
    ...extra,
  });
  const batch = (calls, event) =>
    extrinsic({params: params({calls}), event, account_id: OTHER});

  it('takes what really moved for this address', () => {
    expect(
      readDotExtrinsic(
        batch(
          [call(THIRD, '1'), call(ME, '5')],
          [moved(OTHER, THIRD, '1'), moved(OTHER, ME, '5')],
        ),
        ME,
      ),
    ).toEqual({isDone: true, own: {from: OTHER, to: ME, amount: '5'}});
  });

  // "Max" sends no amount: only the event names it.
  it('reads the amount of a payment of everything', () => {
    expect(
      readDotExtrinsic(
        extrinsic({
          params: params({dest: {Id: hex(OTHER)}, keep_alive: false}),
          event: [moved(ME, OTHER, '123')],
        }),
        ME,
      ),
    ).toEqual({isDone: true, own: {from: ME, to: OTHER, amount: '123'}});
  });

  it.each(['BatchInterrupted', 'ItemFailed'])(
    'says that the own part of a batch failed (%s)',
    event_id => {
      expect(
        readDotExtrinsic(
          batch(
            [call(THIRD, '1'), call(ME, '5')],
            [moved(OTHER, THIRD, '1'), {module_id: 'utility', event_id}],
          ),
          ME,
        ),
      ).toEqual({isDone: false, own: {from: OTHER, to: ME, amount: '5'}});
    },
  );

  it('shows what a failed payment tried to send', () => {
    expect(readDotExtrinsic(extrinsic({success: false}), ME)).toEqual({
      isDone: false,
      own: {from: ME, to: OTHER, amount: '700'},
    });
  });

  // The receiver of a payment to another chain is no address of this one.
  it('names no payment when the receiver cannot be read', () => {
    const toOtherChain = extrinsic({
      params: params({dest: {V3: {parents: 1}}, value: undefined}),
    });
    expect(readDotExtrinsic(toOtherChain, ME)).toEqual({
      isDone: true,
      own: null,
    });
  });

  it('has no payment for a transaction that is only about others', () => {
    expect(
      readDotExtrinsic(
        batch([call(THIRD, '1')], [moved(OTHER, THIRD, '1')]),
        ME,
      ),
    ).toEqual({isDone: true, own: null});
    // Nothing to read at all.
    expect(readDotExtrinsic({success: true}, ME)).toEqual({
      isDone: true,
      own: null,
    });
  });
});
