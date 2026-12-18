/**
 * Swap memos in THORChain / Maya form: the payout address must be the one the
 * user chose and the affiliate fee small. Other memos are left alone.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/swapMemo.test.js
 */
import {Buffer} from 'buffer';
import {getSwapMemoProblem} from 'dok-wallet-blockchain-networks/helper/swapMemo';

const DEST = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const hex = text => Buffer.from(text, 'utf8').toString('hex');
const check = (memo, extra = {}) =>
  getSwapMemoProblem({memo, destination: DEST, ...extra});

describe('getSwapMemoProblem', () => {
  it.each([
    ['a plain swap memo', `=:ETH.ETH:${DEST}:0/1/0`],
    ['the long form', `SWAP:ETH.ETH:${DEST.toUpperCase().replace('0X', '0x')}`],
    ['a short affiliate fee', `s:e:${DEST}:1234/1/0:li:50`],
    ['a refund address after the payout address', `=:ETH.ETH:${DEST}/bc1q:0`],
    ['an exchange deposit id', '123456789'],
    ['no memo', undefined],
  ])('accepts %s', (_l, memo) => {
    expect(check(memo)).toBeNull();
  });

  it('reads a bitcoin memo from hex', () => {
    expect(check(hex(`=:ETH.ETH:${DEST}:0`), {isHex: true})).toBeNull();
    expect(check(hex(`=:ETH.ETH:${OTHER}:0`), {isHex: true})).toMatch(
      /^The swap was stopped: .*another address/,
    );
  });

  it.each([
    ['another payout address', `=:ETH.ETH:${OTHER}:0`, /another address/],
    ['no payout address', '=:ETH.ETH::0', /another address/],
    ['a large affiliate fee', `=:ETH.ETH:${DEST}:0:aff:301`, /fee/],
    ['large fees in all', `=:ETH.ETH:${DEST}:0:a/b:200/200`, /fee/],
    ['an unreadable fee', `=:ETH.ETH:${DEST}:0:aff:ten`, /fee/],
  ])('stops a swap memo with %s', (_l, memo, reason) => {
    expect(check(memo)).toMatch(/^The swap was stopped: /);
    expect(check(memo)).toMatch(reason);
  });

  it.each([
    ['credits a trade account', 'TRADE+:thor1other', true],
    ['adds liquidity', '+:BTC.BTC:thor1other', true],
    ['is not a swap on a bitcoin route', 'LIMIT:ETH.ETH:0x2', true],
    ['is a THORChain action on another chain', 'loan+:ETH.ETH:0x2', false],
  ])('stops a memo that %s', (_l, memo, isHex) => {
    expect(check(isHex ? hex(memo) : memo, {isHex})).toMatch(
      /^The swap was stopped: its memo does not ask for a swap/,
    );
  });

  it('reads a bitcoin memo with blank space around it', () => {
    const padded = text => hex(`\n ${text}\r\n`);
    expect(check(padded(`=:ETH.ETH:${OTHER}:0`), {isHex: true})).toMatch(
      /another address/,
    );
    expect(check(padded(`=:ETH.ETH:${DEST}:0`), {isHex: true})).toBeNull();
  });

  it('leaves a binary bitcoin memo and other deposit notes alone', () => {
    expect(check('00013a41', {isHex: true})).toBeNull();
    expect(check('order:1234')).toBeNull();
  });

  it('compares bech32 addresses in any case and base58 exactly', () => {
    const btc = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
    expect(
      check(`=:BTC.BTC:${btc.toUpperCase()}`, {destination: btc}),
    ).toBeNull();
    const sol = 'So11111111111111111111111111111111111111112';
    expect(check(`=:SOL.SOL:${sol.toLowerCase()}`, {destination: sol})).toMatch(
      /another address/,
    );
    expect(
      check('=:BCH.BCH:qq123', {destination: 'bitcoincash:qq123'}),
    ).toBeNull();
  });
});
