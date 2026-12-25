/**
 * The app's own record of a payment it signed, used by "Speed up".
 *
 *   npx jest dok-wallet-blockchain-networks/helper/pendingPayment.test.js
 */
import {
  describePendingPayment,
  findSavedPendingPayment,
  getLocallySignedEvmTransaction,
  getSignedPaymentAmount,
  getSpeedUpCheck,
  isPendingPaymentRecord,
  isSamePendingPayment,
  isSettledBy,
  needsSpeedUpCheck,
  rememberLocallySignedEvmTransaction,
  SPEED_UP_BATCH_NOTICE,
  toPendingPaymentRecord,
} from 'dok-wallet-blockchain-networks/helper/pendingPayment';

const FROM = '0x2222222222222222222222222222222222222222';
const TO = '0x1111111111111111111111111111111111111111';
const HASH = '0x' + 'ab'.repeat(32);

describe('toPendingPaymentRecord', () => {
  it('keeps from, to, value, data and nonce in a storable form', () => {
    expect(
      toPendingPaymentRecord({
        from: FROM,
        to: TO,
        value: 1000000000000000000n,
        data: '0x',
        nonce: 7,
        gasLimit: 21000n,
      }),
    ).toEqual({
      from: FROM,
      to: TO,
      value: '1000000000000000000',
      data: '0x',
      nonce: 7,
    });
  });

  it('reads a missing data field as empty', () => {
    expect(
      toPendingPaymentRecord({from: FROM, to: TO, value: 0n, nonce: 0}).data,
    ).toBe('0x');
  });

  it.each([
    [{to: TO, value: 1n, nonce: 1}],
    [{from: FROM, value: 1n, nonce: 1}],
    [{from: FROM, to: null, value: 1n, nonce: 1}],
    [{from: FROM, to: TO, nonce: 1}],
    [{from: FROM, to: TO, value: 'abc', nonce: 1}],
    [{from: FROM, to: TO, value: 1n}],
    [{from: FROM, to: TO, value: 1n, nonce: -1}],
    [null],
    [undefined],
  ])('gives no record for %p', tx => {
    expect(toPendingPaymentRecord(tx)).toBeNull();
  });
});

describe('isPendingPaymentRecord', () => {
  it('recognises a stored record and nothing else', () => {
    const record = toPendingPaymentRecord({
      from: FROM,
      to: TO,
      value: 5n,
      nonce: 3,
    });
    expect(isPendingPaymentRecord(JSON.parse(JSON.stringify(record)))).toBe(
      true,
    );
    expect(isPendingPaymentRecord({...record, value: 'x'})).toBe(false);
    expect(isPendingPaymentRecord({...record, nonce: '3'})).toBe(false);
    expect(isPendingPaymentRecord({...record, to: undefined})).toBe(false);
    expect(isPendingPaymentRecord(null)).toBe(false);
    expect(isPendingPaymentRecord('record')).toBe(false);
  });
});

describe('isSamePendingPayment', () => {
  const saved = {from: FROM, to: TO, value: '10', data: '0xA9059CBB', nonce: 4};

  it('matches the same payment whatever the letter case or number form', () => {
    expect(
      isSamePendingPayment(saved, {
        from: FROM.toUpperCase().replace('0X', '0x'),
        to: TO,
        value: 10n,
        data: '0xa9059cbb',
        nonce: '4',
      }),
    ).toBe(true);
  });

  it.each([
    ['receiver', {to: FROM}],
    ['amount', {value: '11'}],
    ['data', {data: '0x'}],
    ['nonce', {nonce: 5}],
    ['sender', {from: TO}],
  ])('does not match when the %s differs', (name, change) => {
    expect(isSamePendingPayment(saved, {...saved, ...change})).toBe(false);
  });

  it('does not match a missing side', () => {
    expect(isSamePendingPayment(saved, null)).toBe(false);
    expect(isSamePendingPayment(undefined, saved)).toBe(false);
  });
});

describe('findSavedPendingPayment', () => {
  const sent = {from: FROM, to: TO, value: '10', data: '0x', nonce: 4};
  const pending = {
    key_eth: [{hash: '0x' + 'cd'.repeat(32), date: 'd'}],
    key_usdt: [{hash: HASH, date: 'd', sent}],
    broken: 'not a list',
  };

  it('finds the record saved with that hash', () => {
    expect(findSavedPendingPayment(pending, HASH)).toEqual(sent);
    expect(findSavedPendingPayment(pending, HASH.toUpperCase())).toEqual(sent);
  });

  it('gives nothing for a transaction saved without a record or not saved', () => {
    expect(findSavedPendingPayment(pending, '0x' + 'cd'.repeat(32))).toBeNull();
    expect(findSavedPendingPayment(pending, '0x' + 'ef'.repeat(32))).toBeNull();
    expect(findSavedPendingPayment(null, HASH)).toBeNull();
    expect(findSavedPendingPayment(pending, undefined)).toBeNull();
  });

  it('gives nothing when the stored record is not a full one', () => {
    expect(
      findSavedPendingPayment({k: [{hash: HASH, sent: {to: TO}}]}, HASH),
    ).toBeNull();
  });
});

describe('needsSpeedUpCheck', () => {
  const fromNode = {extraPendingTransactionData: {isLocallyVerified: false}};
  const fromApp = {extraPendingTransactionData: {isLocallyVerified: true}};

  it('asks for a check only when the details come from the network', () => {
    expect(needsSpeedUpCheck(fromNode, false)).toBe(true);
    expect(needsSpeedUpCheck({extraPendingTransactionData: {}}, false)).toBe(
      true,
    );
    expect(needsSpeedUpCheck(fromApp, false)).toBe(false);
  });

  it('never asks for a Cancel or when there is no transaction', () => {
    expect(needsSpeedUpCheck(fromNode, true)).toBe(false);
    expect(needsSpeedUpCheck(null, false)).toBe(false);
  });
});

describe('locally signed transactions', () => {
  it('keeps what was signed under its hash', () => {
    rememberLocallySignedEvmTransaction({
      hash: HASH,
      from: FROM,
      to: TO,
      value: 12n,
      data: '0x',
      nonce: 9,
    });
    expect(getLocallySignedEvmTransaction(HASH)).toEqual({
      from: FROM,
      to: TO,
      value: '12',
      data: '0x',
      nonce: 9,
    });
  });

  it('keeps nothing for a transaction it cannot read or that has no hash', () => {
    rememberLocallySignedEvmTransaction({hash: '0x01', to: TO});
    rememberLocallySignedEvmTransaction({
      from: FROM,
      to: TO,
      value: 1n,
      nonce: 1,
    });
    rememberLocallySignedEvmTransaction(null);
    expect(getLocallySignedEvmTransaction('0x01')).toBeNull();
    expect(getLocallySignedEvmTransaction(undefined)).toBeNull();
    expect(getLocallySignedEvmTransaction('0x' + 'ef'.repeat(32))).toBeNull();
  });

  it('keeps a limited number, dropping the oldest', () => {
    for (let i = 0; i < 60; i++) {
      rememberLocallySignedEvmTransaction({
        hash: `0xlimit${i}`,
        from: FROM,
        to: TO,
        value: 1n,
        nonce: i,
      });
    }
    expect(getLocallySignedEvmTransaction('0xlimit0')).toBeNull();
    expect(getLocallySignedEvmTransaction('0xlimit59')).not.toBeNull();
  });
});

// What is shown before a Speed up is read from the fields that get signed.
describe('describePendingPayment', () => {
  const TOKEN = '0xdac17f958d2ee523a2206206994597c13d831ec7';
  const word = hex => hex.padStart(64, '0');
  const transferData = (to, amountHex) =>
    `0xa9059cbb${word(to.slice(2))}${word(amountHex)}`;

  it('reads a coin payment: the value goes to `to`', () => {
    expect(
      describePendingPayment({
        to: TO,
        value: '1500000000000000000',
        data: '0x',
      }),
    ).toEqual({kind: 'coin', receiver: TO, amountRaw: '1500000000000000000'});
    expect(describePendingPayment({to: TO, value: '7'}).kind).toBe('coin');
  });

  it('reads an exact token transfer: receiver and amount come from the data', () => {
    expect(
      describePendingPayment({
        to: TOKEN,
        value: '0',
        data: transferData(TO, 'f4240'),
      }),
    ).toEqual({
      kind: 'token',
      receiver: TO,
      contract: TOKEN,
      amountRaw: '1000000',
    });
  });

  it.each([
    ['an approval', `0x095ea7b3${word(TO.slice(2))}${word('ff')}`, '0'],
    [
      'transferFrom',
      `0x23b872dd${word(FROM.slice(2))}${word(TO.slice(2))}${word('1')}`,
      '0',
    ],
    ['a transfer with extra bytes', transferData(TO, '1') + '00', '0'],
    ['a transfer cut short', transferData(TO, '1').slice(0, -2), '0'],
    [
      'a transfer with a dirty address word',
      `0xa9059cbb${'1'.repeat(64)}${word('1')}`,
      '0',
    ],
    ['a transfer that also sends value', transferData(TO, '1'), '5'],
    ['data that is not hex', '0xa9059cbbzz', '0'],
    ['any other call', '0xdeadbeef', '0'],
  ])('treats %s as a contract call', (name, data, value) => {
    expect(describePendingPayment({to: TOKEN, value, data})).toEqual({
      kind: 'contract',
      contract: TOKEN,
    });
  });
});

describe('getSpeedUpCheck', () => {
  const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const word = hex => hex.padStart(64, '0');
  const tx = (extra, shown = {}) => ({
    // What the list shows; it may come from a looser decode of the data.
    to: OTHER_SHOWN,
    ...shown,
    extraPendingTransactionData: {from: FROM, nonce: 1, ...extra},
  });
  const OTHER_SHOWN = '0x3333333333333333333333333333333333333333';
  const usdt = {
    symbol: 'USDT',
    chain_symbol: 'ETH',
    decimal: 6,
    contractAddress: TOKEN,
  };

  it("asks for nothing when the details are the app's own record or it is a Cancel", () => {
    const own = tx({to: TO, value: '1', data: '0x', isLocallyVerified: true});
    expect(getSpeedUpCheck(own, false)).toBeNull();
    expect(getSpeedUpCheck(tx({to: TO, data: '0xdeadbeef'}), true)).toBeNull();
    expect(getSpeedUpCheck(null, false)).toBeNull();
  });

  it('shows the receiver and amount that get signed, not the ones the list shows', () => {
    const check = getSpeedUpCheck(
      tx({to: TO, value: '1500000000000000000', data: '0x'}),
      false,
      {symbol: 'ETH', chain_symbol: 'ETH', decimal: 18},
    );
    expect(check).toMatchObject({
      blocked: false,
      receiver: TO,
      amount: '1.5 ETH',
    });
    expect(check.contract).toBeUndefined();
    expect(typeof check.message).toBe('string');
    expect(typeof check.label).toBe('string');
  });

  it("shows a token transfer with the wallet's own decimals for that token", () => {
    const data = `0xa9059cbb${word(TO.slice(2))}${word('f4240')}`;
    expect(
      getSpeedUpCheck(tx({to: TOKEN, value: '0', data}), false, usdt),
    ).toMatchObject({
      blocked: false,
      receiver: TO,
      contract: TOKEN,
      amount: '1 USDT',
    });
  });

  it('shows the smallest unit for a token the screen is not open for', () => {
    const data = `0xa9059cbb${word(TO.slice(2))}${word('f4240')}`;
    const check = getSpeedUpCheck(
      tx({to: '0x4444444444444444444444444444444444444444', value: '0', data}),
      false,
      usdt,
    );
    expect(check.amount).toBe('1000000 (in the smallest unit of the token)');
    expect(
      getSpeedUpCheck(tx({to: TOKEN, value: '0', data}), false).amount,
    ).toBe('1000000 (in the smallest unit of the token)');
  });

  it('refuses a Speed up for anything that is not a plain transfer', () => {
    const approval = `0x095ea7b3${word(TO.slice(2))}${word('ff')}`;
    const check = getSpeedUpCheck(
      tx({to: TOKEN, value: '0', data: approval}),
      false,
      usdt,
    );
    expect(check.blocked).toBe(true);
    expect(typeof check.message).toBe('string');
    expect(check.receiver).toBeUndefined();
    expect(
      getSpeedUpCheck(tx({to: undefined, value: '1', data: '0x'}), false)
        .blocked,
    ).toBe(true);
  });

  it("refuses a Speed up of a batch (a call to the wallet's own account), also from the app's own record, but not a Cancel", () => {
    const batch = {to: FROM.toUpperCase().replace('0X', '0x'), value: '0'};
    // execute((address,uint256,bytes)[]) with an empty list of calls
    const own = tx({
      ...batch,
      data: `0x3f707e6b${(32).toString(16).padStart(64, '0')}${'0'.repeat(64)}`,
      isLocallyVerified: true,
    });
    expect(getSpeedUpCheck(own, false)).toMatchObject({
      blocked: true,
      message: SPEED_UP_BATCH_NOTICE,
    });
    expect(getSpeedUpCheck(own, true)).toBeNull();
    // A plain payment to the wallet itself is still a plain payment.
    const self = tx({...batch, data: '0x', isLocallyVerified: true});
    expect(getSpeedUpCheck(self, false)).toBeNull();
  });

  it('keeps Speed up for other data sent to the wallet itself', () => {
    // Text some sites send to the sender's own address ("data:,hello").
    const note = tx({
      to: FROM,
      value: '0',
      data: '0x646174613a2c68656c6c6f',
      isLocallyVerified: true,
    });
    expect(getSpeedUpCheck(note, false)).toBeNull();
  });
});

describe('getSignedPaymentAmount', () => {
  const TOKEN = '0x3333333333333333333333333333333333333333';
  const signed = fields => ({from: FROM, to: TO, nonce: 1, ...fields});
  const tokenData = units =>
    `0xa9059cbb${'0'.repeat(24)}${TO.slice(2)}${units
      .toString(16)
      .padStart(64, '0')}`;

  it('reads the coin amount from what was signed', () => {
    expect(
      getSignedPaymentAmount(
        signed({value: '979000000000000000', data: '0x'}),
        {symbol: 'ETH'},
      ),
    ).toBe('0.979');
  });

  it('reads a token amount with the decimals of the coin that was sent', () => {
    expect(
      getSignedPaymentAmount(
        signed({to: TOKEN, value: '0', data: tokenData(1500000n)}),
        {symbol: 'USDT', contractAddress: TOKEN, decimal: 6},
      ),
    ).toBe('1.5');
  });

  it('has no amount for a call, another token, or no record', () => {
    const coin = {symbol: 'USDT', contractAddress: TOKEN, decimal: 6};
    expect(
      getSignedPaymentAmount(signed({value: '0', data: '0x12345678'}), coin),
    ).toBeNull();
    expect(
      getSignedPaymentAmount(
        signed({to: TO, value: '0', data: tokenData(1n)}),
        coin,
      ),
    ).toBeNull();
    expect(
      getSignedPaymentAmount(signed({value: '1', data: '0x'}), coin),
    ).toBeNull();
    expect(getSignedPaymentAmount(null, {symbol: 'ETH'})).toBeNull();
  });
});

describe('isSettledBy', () => {
  const pending = {txHash: HASH, nonce: 7};
  const row = change => ({
    hash: '0x' + 'cd'.repeat(32),
    nonce: '7',
    from: FROM,
    to: TO,
    value: '1000',
    ...change,
  });

  it('is settled by its own transaction', () => {
    expect(
      isSettledBy(
        pending,
        row({hash: HASH.toUpperCase().replace('0X', '0x')}),
        {
          address: FROM,
        },
      ),
    ).toBe(true);
  });

  it("is settled by the wallet's own transaction that took its nonce", () => {
    const ownAddress = '0xAbCd222222222222222222222222222222222222';
    expect(
      isSettledBy(pending, row({from: ownAddress.toLowerCase()}), {
        address: ownAddress,
      }),
    ).toBe(true);
  });

  it('is not settled by a transaction somebody else sent', () => {
    expect(
      isSettledBy(pending, row({from: TO, to: FROM}), {address: FROM}),
    ).toBe(false);
  });

  it('is not settled by another transaction of the wallet', () => {
    expect(isSettledBy(pending, row({nonce: '8'}), {address: FROM})).toBe(
      false,
    );
  });

  // Anyone can make a token report a transfer of 0 "from" any address.
  it('is not settled by an empty token transfer in the name of the wallet', () => {
    expect(
      isSettledBy(pending, row({value: '0'}), {address: FROM, isToken: true}),
    ).toBe(false);
    expect(isSettledBy(pending, row(), {address: FROM, isToken: true})).toBe(
      true,
    );
  });

  it('is not settled when a nonce or a sender is missing', () => {
    expect(
      isSettledBy({txHash: HASH}, row({nonce: undefined}), {address: FROM}),
    ).toBe(false);
    expect(
      isSettledBy(pending, row({from: undefined}), {address: undefined}),
    ).toBe(false);
    expect(isSettledBy(undefined, undefined, {})).toBe(false);
  });
});
