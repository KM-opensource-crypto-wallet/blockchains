/**
 * Tron WalletConnect transaction review. TronWeb's trx.sign checks raw_data
 * against raw_data_hex and txID, so the JSON read here is what gets signed.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tronTxReview.test.js
 */
import {
  getTronHiddenCallReason,
  getTronOldFreezeReason,
  getTronTakeoverReason,
  readTronAmount,
  readTronCallData,
  reviewTronTransaction,
  toTronAddress,
} from 'dok-wallet-blockchain-networks/helper/tronTxReview';

const OWNER_HEX = '41' + '11'.repeat(20);
const OTHER_HEX = '41' + '22'.repeat(20);
const CONTRACT_HEX = '41' + '33'.repeat(20);
const word = hex => hex.padStart(64, '0');
const tx = (type, value) => ({
  txID: 'ab'.repeat(32),
  raw_data: {contract: [{type, parameter: {value}}]},
  raw_data_hex: '00',
});
const trigger = data =>
  tx('TriggerSmartContract', {
    owner_address: OWNER_HEX,
    contract_address: CONTRACT_HEX,
    data,
  });
const KNOWN = [toTronAddress(CONTRACT_HEX).toLowerCase()];
const row = (review, label) => review.rows.find(r => r.label === label)?.value;

describe('reviewTronTransaction TRC-10 attached to a contract call', () => {
  it('shows the TRC-10 amount and token a call also sends', () => {
    const review = reviewTronTransaction(
      tx('TriggerSmartContract', {
        owner_address: OWNER_HEX,
        contract_address: CONTRACT_HEX,
        data: 'a9059cbb' + word('22'.repeat(20)) + word('64'),
        call_token_value: 1000000,
        token_id: 1000001,
      }),
    );
    expect(row(review, 'Also sends TRC-10')).toBe('1000000 of token 1000001');
    expect(review.level).toBe('warn');
  });
});

describe('reviewTronTransaction', () => {
  it('shows the account and the permission, and refuses another account', () => {
    const t = tx('TransferContract', {
      owner_address: OWNER_HEX,
      to_address: OTHER_HEX,
      amount: 1000000,
    });
    t.raw_data.contract[0].Permission_id = 2;
    const owner = toTronAddress(OWNER_HEX);
    const mine = reviewTronTransaction(t, owner);
    expect(mine.blocked).toBe(false);
    expect(mine.level).toBe('none');
    expect(row(mine, 'Account')).toBe(owner);
    expect(row(mine, 'Signs with permission')).toBe('#2');

    const other = reviewTronTransaction(t, toTronAddress(OTHER_HEX));
    expect(other.blocked).toBe(true);
    expect(other.reasons[0]).toContain(owner);
  });

  it('blocks AccountPermissionUpdate', () => {
    const t = tx('AccountPermissionUpdateContract', {owner_address: OWNER_HEX});
    const review = reviewTronTransaction(t);
    expect(review.blocked).toBe(true);
    expect(review.level).toBe('danger');
    expect(getTronTakeoverReason(t)).toMatch(/controls your Tron account/);
  });

  it('blocks the old freeze Tron closed, not its unfreeze', () => {
    const t = tx('FreezeBalanceContract', {
      owner_address: OWNER_HEX,
      frozen_balance: 5000000,
      frozen_duration: 3,
    });
    const review = reviewTronTransaction(t);
    expect(review.blocked).toBe(true);
    expect(review.level).toBe('danger');
    expect(getTronOldFreezeReason(t)).toMatch(/no longer accepts/);

    const unfreeze = tx('UnfreezeBalanceContract', {owner_address: OWNER_HEX});
    expect(reviewTronTransaction(unfreeze).blocked).toBe(false);
    expect(getTronOldFreezeReason(undefined)).toBeNull();
  });

  it('shows a TRX transfer without a warning', () => {
    const review = reviewTronTransaction(
      tx('TransferContract', {
        owner_address: OWNER_HEX,
        to_address: OTHER_HEX,
        amount: 1500000,
      }),
    );
    expect(review.level).toBe('none');
    expect(row(review, 'Amount')).toBe('1.5 TRX');
    expect(row(review, 'To')).toMatch(/^T[1-9A-HJ-NP-Za-km-z]{33}$/);
  });

  it('marks an unlimited TRC-20 approve as danger', () => {
    for (const [knownTokens, label] of [
      [KNOWN, 'Amount'],
      [undefined, 'Amount / Token ID'],
    ]) {
      const review = reviewTronTransaction(
        trigger('095ea7b3' + word('22'.repeat(20)) + 'f'.repeat(64)),
        undefined,
        knownTokens,
      );
      expect(review.level).toBe('danger');
      expect(review.blocked).toBe(false);
      expect(row(review, label)).toBe('Unlimited');
    }
  });

  it('marks a bounded TRC-20 approve as a warning', () => {
    const review = reviewTronTransaction(
      trigger('095ea7b3' + word('22'.repeat(20)) + word('64')),
      undefined,
      KNOWN,
    );
    expect(review.level).toBe('warn');
    expect(row(review, 'Amount')).toBe('100');
    expect(review.reasons).toEqual([
      expect.stringMatching(/spend this amount of the token on your behalf\.$/),
    ]);
  });

  it('says that an approve can be for an NFT, when the contract is not known', () => {
    for (const number of ['64', '0']) {
      const review = reviewTronTransaction(
        trigger('095ea7b3' + word('22'.repeat(20)) + word(number)),
      );
      expect(review.level).toBe('warn');
      expect(row(review, 'Amount')).toBeUndefined();
      expect(row(review, 'Amount / Token ID')).toBe(
        String(parseInt(number, 16)),
      );
      expect(review.reasons.join(' ')).toMatch(/NFT/);
    }
  });

  it('shows a TRC-20 transfer, with a note when the token is not known', () => {
    const transfer = trigger('a9059cbb' + word('22'.repeat(20)) + word('3e8'));
    const review = reviewTronTransaction(transfer, undefined, KNOWN);
    expect(review.level).toBe('none');
    expect(row(review, 'Amount')).toBe('1000');
    expect(review.rows.find(r => r.label === 'Amount').asset).toEqual({
      contract: toTronAddress(CONTRACT_HEX),
      amount: '1000',
    });
    const unknown = reviewTronTransaction(transfer);
    expect(unknown.level).toBe('warn');
    expect(unknown.reasons[0]).toMatch(/does not know this token/);
    expect(unknown.rows.find(r => r.label === 'Amount').asset).toBeUndefined();
  });

  it('shows the memo of any transaction', () => {
    const t = tx('TransferContract', {
      owner_address: OWNER_HEX,
      to_address: OTHER_HEX,
      amount: 1000000,
    });
    t.raw_data.data = '6465706f7369742034373131';
    expect(row(reviewTronTransaction(t), 'Memo')).toBe('deposit 4711');
    t.raw_data.data = 'ff00';
    expect(row(reviewTronTransaction(t), 'Memo (hex)')).toBe('ff00');
    expect(reviewTronTransaction(t).level).toBe('none');
  });

  it.each(['39509351', 'd73dd623'])(
    'shows who may spend how much more (%s)',
    selector => {
      const call = amount =>
        reviewTronTransaction(
          trigger(selector + word('22'.repeat(20)) + amount),
          undefined,
          KNOWN,
        );
      const some = call(word('64'));
      expect(some.level).toBe('warn');
      expect(row(some, 'Spender')).toBe(toTronAddress(OTHER_HEX));
      expect(row(some, 'Added amount')).toBe('100');
      expect(some.reasons).toHaveLength(1);
      const all = call('f'.repeat(64));
      expect(all.level).toBe('danger');
      expect(row(all, 'Added amount')).toBe('Unlimited');
      expect(
        reviewTronTransaction(trigger(selector + word('22'.repeat(20)))).level,
      ).toBe('danger');
    },
  );

  it('shows a call in the form of a Permit2 approval, still as danger', () => {
    const review = reviewTronTransaction(
      trigger(
        '87517c45' +
          word('44'.repeat(20)) +
          word('22'.repeat(20)) +
          word('64') +
          word('70dbd880'),
      ),
    );
    expect(review.level).toBe('danger');
    expect(row(review, 'Token')).toBe(toTronAddress('41' + '44'.repeat(20)));
    expect(row(review, 'Spender')).toBe(toTronAddress(OTHER_HEX));
    expect(row(review, 'Amount')).toBe('100');
    expect(row(review, 'Valid until')).toBe('2030-01-01 00:00 UTC');
  });

  it('names what a request costs that burns TRX, and its fields', () => {
    const review = reviewTronTransaction(
      tx('WitnessCreateContract', {owner_address: OWNER_HEX, url: '6162'}),
    );
    expect(review.level).toBe('danger');
    expect(review.reasons[0]).toMatch(/burns 9,999 TRX/);
    expect(row(review, 'url')).toBe('ab');
  });

  // TronWeb signs the fields a type has and ignores every other one.
  it('shows only fields that are signed, whatever else the site adds', () => {
    const review = reviewTronTransaction(
      tx('ParticipateAssetIssueContract', {
        To: 'your own account',
        Amount: '1 TRX',
        Checked: 'Verified by the wallet',
        owner_address: OWNER_HEX,
        to_address: OTHER_HEX,
        asset_name: '31303030323236',
        amount: 5000000000,
      }),
    );
    expect(review.level).toBe('danger');
    expect(review.rows.map(item => item.label)).toEqual([
      'Type',
      'Account',
      'to_address',
      'asset_name',
      'amount',
    ]);
    expect(row(review, 'to_address')).toBe(toTronAddress(OTHER_HEX));
    expect(row(review, 'asset_name')).toBe('1000226');
    expect(row(review, 'amount')).toBe('5000 TRX');
  });

  it('shows the fields of a new contract and marks a cut one', () => {
    const review = reviewTronTransaction(
      tx('CreateSmartContract', {
        owner_address: OWNER_HEX,
        new_contract: {
          name: 'Shop',
          call_value: 2000000,
          bytecode: 'ab'.repeat(200),
        },
      }),
    );
    expect(row(review, 'name')).toBe('Shop');
    expect(row(review, 'call_value')).toBe('2 TRX');
    expect(row(review, 'bytecode')).toMatch(/…$/);
  });

  it('refuses a second action, which would be shown but not signed', () => {
    const request = tx('TransferContract', {
      owner_address: OWNER_HEX,
      to_address: OTHER_HEX,
      amount: 1,
    });
    expect(getTronHiddenCallReason(request)).toBeNull();
    request.raw_data.contract.push(request.raw_data.contract[0]);
    expect(getTronHiddenCallReason(request)).toMatch(/only sign the first/);
    expect(reviewTronTransaction(request).blocked).toBe(true);
  });

  it('names who moves or controls tokens in a call it does not check', () => {
    const party = word('22'.repeat(20));
    const moves = reviewTronTransaction(
      trigger(`23b872dd${word('11'.repeat(20))}${party}${word('07')}`),
    );
    expect(moves.level).toBe('danger');
    expect(row(moves, 'From')).toBe(toTronAddress(OWNER_HEX));
    expect(row(moves, 'To')).toBe(toTronAddress(OTHER_HEX));
    expect(row(moves, 'Amount / Token ID')).toBe('7');
    const all = reviewTronTransaction(trigger(`a22cb465${party}${word('1')}`));
    expect(row(all, 'Operator')).toBe(toTronAddress(OTHER_HEX));
    expect(all.reasons.join(' ')).toMatch(/control over every token/);
    const none = reviewTronTransaction(trigger(`a22cb465${party}${word('0')}`));
    expect(none.reasons.join(' ')).not.toMatch(/control over every token/);
  });

  it('marks a contract call it cannot decode as danger, not blocked', () => {
    const review = reviewTronTransaction(trigger('12345678' + word('1')));
    expect(review.level).toBe('danger');
    expect(review.blocked).toBe(false);
    expect(row(review, 'Function selector')).toBe('0x12345678');
  });

  it('leaves staking and resource transactions without a warning', () => {
    const review = reviewTronTransaction(
      tx('FreezeBalanceV2Contract', {owner_address: OWNER_HEX}),
    );
    expect(review.level).toBe('none');
  });

  it('marks an unknown transaction type as danger and unreadable input too', () => {
    expect(reviewTronTransaction(tx('ExchangeCreateContract', {})).level).toBe(
      'danger',
    );
    expect(reviewTronTransaction(undefined).level).toBe('danger');
    expect(getTronTakeoverReason(undefined)).toBeNull();
  });
});

// Call data is read only as plain hex in whole bytes; anything a lenient
// reader could turn into other bytes is shown raw and needs an acknowledgement.
describe('reviewTronTransaction call data that is not plain hex', () => {
  const TO = word('22'.repeat(20));
  const AMOUNT = word('de0b6b3a7640000'); // 1e18
  const transfer = 'a9059cbb' + TO + AMOUNT;
  const approve = '095ea7b3' + TO + 'f'.repeat(64);

  it('reads plain hex with or without a lower-case 0x prefix', () => {
    for (const data of [transfer, `0x${transfer}`, transfer.toUpperCase()]) {
      const review = reviewTronTransaction(trigger(data), undefined, KNOWN);
      expect(row(review, 'Amount')).toBe('1000000000000000000');
      expect(review.level).toBe('none');
    }
    expect(readTronCallData(`0x${transfer}`)).toBe(transfer);
    expect(readTronCallData(undefined)).toBe('');
  });

  it('never shows an amount of 0 for a digit it cannot read', () => {
    // One amount digit replaced by a letter that is not hex.
    const data = `0x${'095ea7b3'}${TO}${'f'.repeat(63)}g`;
    const review = reviewTronTransaction(trigger(data));
    expect(row(review, 'Amount')).toBeUndefined();
    expect(row(review, 'Call data (raw)')).toBe(data.slice(0, 200));
    expect(review.level).toBe('danger');
    expect(review.blocked).toBe(false);
  });

  it('does not read odd-length, upper-case-prefixed or non-text call data', () => {
    for (const data of [approve.slice(0, -1), `0X${approve}`, [approve], 7]) {
      const review = reviewTronTransaction(trigger(data));
      expect(review.level).toBe('danger');
      expect(row(review, 'Spender')).toBeUndefined();
      expect(row(review, 'Amount')).toBeUndefined();
    }
    expect(readTronCallData(approve.slice(0, -1))).toBeNull();
    expect(readTronCallData(`0X${approve}`)).toBeNull();
  });

  it('marks a transfer or approve too short to hold its arguments as danger', () => {
    for (const data of ['a9059cbb' + TO, '095ea7b3' + TO + 'ff', '095ea7b3']) {
      const review = reviewTronTransaction(trigger(data));
      expect(review.level).toBe('danger');
      expect(row(review, 'Amount')).toBeUndefined();
      expect(review.reasons[0]).toMatch(
        /could not read the address or the amount/,
      );
    }
  });
});

describe('reviewTronTransaction fee limit', () => {
  const transfer = 'a9059cbb' + word('22'.repeat(20)) + word('64');
  const withLimit = feeLimit => {
    const request = trigger(transfer);
    request.raw_data.fee_limit = feeLimit;
    return reviewTronTransaction(request, undefined, KNOWN);
  };

  it('shows the most a contract call may burn in fees', () => {
    const review = withLimit(150000000);
    expect(row(review, 'Fee limit')).toBe('up to 150 TRX');
    expect(review.level).toBe('none');
  });

  it('warns when the limit is above what the wallet itself uses', () => {
    const review = withLimit(15000000000);
    expect(row(review, 'Fee limit')).toBe('up to 15000 TRX');
    expect(review.level).toBe('warn');
  });

  it('shows no row when the transaction sets no limit, and flags one it cannot read', () => {
    expect(
      row(reviewTronTransaction(trigger(transfer)), 'Fee limit'),
    ).toBeUndefined();
    const unreadable = withLimit('lots');
    expect(row(unreadable, 'Fee limit')).toBe('Unknown');
    expect(unreadable.level).toBe('danger');
  });
});

// TronWeb signs sha3(function_selector) + parameter when `data` is empty, and
// always fills in `data` itself: only a hand-made request leaves it out.
describe('a contract call given without its data', () => {
  const hidden = value =>
    tx('TriggerSmartContract', {
      owner_address: OWNER_HEX,
      contract_address: CONTRACT_HEX,
      function_selector: 'transfer(address,uint256)',
      parameter: word('22'.repeat(20)) + word('64'),
      ...value,
    });

  it.each([undefined, '', null])('is refused (data %j)', data => {
    const review = reviewTronTransaction(hidden({data}));
    expect(review.blocked).toBe(true);
    expect(review.level).toBe('danger');
    expect(getTronHiddenCallReason(hidden({data}))).toMatch(/cannot show/);
  });

  it('is not refused when the data is there: TronWeb signs the data', () => {
    const t = hidden({data: 'a9059cbb' + word('22'.repeat(20)) + word('64')});
    expect(getTronHiddenCallReason(t)).toBeNull();
    expect(reviewTronTransaction(t).blocked).toBe(false);
  });

  it('leaves a call that only sends TRX alone', () => {
    const t = tx('TriggerSmartContract', {
      owner_address: OWNER_HEX,
      contract_address: CONTRACT_HEX,
      call_value: 5,
    });
    expect(getTronHiddenCallReason(t)).toBeNull();
    expect(getTronHiddenCallReason(undefined)).toBeNull();
  });
});

describe('Tron amounts', () => {
  it.each([
    [undefined, 0n],
    [5, 5n],
    ['5', 5n],
    [1e17, 10n ** 17n],
  ])('reads %j', (value, expected) => {
    expect(readTronAmount(value)).toBe(expected);
  });

  it.each([
    '1e9',
    '0x10',
    '5 ',
    '-5',
    -5,
    1.5,
    '9223372036854775808',
    {},
    true,
  ])('does not read %j', value => {
    expect(readTronAmount(value)).toBeNull();
  });

  it.each([
    ['TransferContract', {amount: '1e9'}],
    ['TransferAssetContract', {amount: '1e9', asset_name: '1002000'}],
    ['TriggerSmartContract', {call_value: '1e9'}],
    ['FreezeBalanceV2Contract', {frozen_balance: '1e9'}],
  ])('marks a %s whose amount it cannot read as danger', (type, value) => {
    expect(
      reviewTronTransaction(
        tx(type, {
          owner_address: OWNER_HEX,
          to_address: OTHER_HEX,
          contract_address: CONTRACT_HEX,
          ...value,
        }),
      ).level,
    ).toBe('danger');
  });
});

// TronWeb reads `new_contract` for a new contract only.
it('shows the signed values, not those of a field that is not signed', () => {
  const values = {owner_address: OWNER_HEX, trx_num: 1, num: 2};
  const review = reviewTronTransaction(
    tx('AssetIssueContract', {
      ...values,
      total_supply: 5,
      new_contract: {total_supply: 999},
    }),
  );
  expect(row(review, 'total_supply')).toBe('5');
  const made = reviewTronTransaction(
    tx('CreateSmartContract', {
      owner_address: OWNER_HEX,
      new_contract: {name: 'Shop', call_value: 1000000},
    }),
  );
  expect(row(made, 'name')).toBe('Shop');
  expect(row(made, 'call_value')).toBe('1 TRX');
});

describe('staking and delegation rows', () => {
  it('shows what a delegation lends, to whom and for how long', () => {
    const review = reviewTronTransaction(
      tx('DelegateResourceContract', {
        owner_address: OWNER_HEX,
        receiver_address: OTHER_HEX,
        balance: 1000000000,
        resource: 'ENERGY',
        lock: true,
        lock_period: 864000,
      }),
    );
    expect(row(review, 'Amount')).toBe('1000 TRX');
    expect(row(review, 'Resource')).toBe('ENERGY');
    expect(row(review, 'Receiver')).toMatch(/^T[1-9A-HJ-NP-Za-km-z]{33}$/);
    expect(row(review, 'Locked for')).toBe('864000 blocks (about 30 days)');
    expect(review.level).toBe('warn');
    expect(review.reasons.join(' ')).toMatch(/lends/i);
  });

  it('shows the default lock when the request names none', () => {
    const review = reviewTronTransaction(
      tx('DelegateResourceContract', {
        owner_address: OWNER_HEX,
        receiver_address: OTHER_HEX,
        balance: 1000000,
        lock: true,
      }),
    );
    expect(row(review, 'Locked for')).toBe('86400 blocks (about 3 days)');
    expect(row(review, 'Resource')).toBe('BANDWIDTH');
  });

  it.each([
    ['FreezeBalanceV2Contract', {frozen_balance: 2500000}],
    ['UnfreezeBalanceV2Contract', {unfreeze_balance: 2500000}],
    ['UnDelegateResourceContract', {balance: 2500000}],
  ])('shows the amount of a %s without a warning', (type, value) => {
    const review = reviewTronTransaction(
      tx(type, {owner_address: OWNER_HEX, ...value}),
    );
    expect(row(review, 'Amount')).toBe('2.5 TRX');
    expect(row(review, 'Locked for')).toBeUndefined();
    expect(review.level).toBe('none');
  });

  it.each([
    [
      'UnfreezeBalanceV2Contract',
      {frozen_balance: 1000000, unfreeze_balance: 900000000000},
    ],
    [
      'DelegateResourceContract',
      {frozen_balance: 1000000, balance: 900000000000},
    ],
  ])('reads the amount from the field that %s signs', (type, value) => {
    const review = reviewTronTransaction(
      tx(type, {
        owner_address: OWNER_HEX,
        resource: 'ENERGY (safe)',
        ...value,
      }),
    );
    expect(row(review, 'Amount')).toBe('900000 TRX');
    // TronWeb signs a resource it does not know as bandwidth.
    expect(row(review, 'Resource')).toBe('BANDWIDTH');
  });

  it('shows each vote', () => {
    const review = reviewTronTransaction(
      tx('VoteWitnessContract', {
        owner_address: OWNER_HEX,
        votes: [{vote_address: OTHER_HEX, vote_count: 7}],
      }),
    );
    expect(row(review, 'Votes')).toMatch(/^7 for T/);
  });
});
