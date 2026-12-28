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
// The wallet's own addresses on the chain the swap pays from.
const OWN_BTC = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const OWN_BTC_CHANGE = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
const OTHER_BTC = 'bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l';
const ETH = {chain_name: 'ethereum', symbol: 'ETH'};
const hex = text => Buffer.from(text, 'utf8').toString('hex');
const check = (memo, extra = {}) =>
  getSwapMemoProblem({
    memo,
    destination: DEST,
    coin: ETH,
    refundAddresses: [OWN_BTC, OWN_BTC_CHANGE],
    ...extra,
  });

describe('getSwapMemoProblem', () => {
  it.each([
    ['a plain swap memo', `=:ETH.ETH:${DEST}:0/1/0`],
    ['the long form', `SWAP:ETH.ETH:${DEST.toUpperCase().replace('0X', '0x')}`],
    ['a short affiliate fee', `s:e:${DEST}:1234/1/0:li:50`],
    ['the wallet’s refund address', `=:ETH.ETH:${DEST}/${OWN_BTC}:0`],
    [
      'another of the wallet’s addresses as refund address, in upper case',
      `=:ETH.ETH:${DEST}/${OWN_BTC_CHANGE.toUpperCase()}:0`,
    ],
    ['an empty refund address', `=:ETH.ETH:${DEST}/:0`],
    ['one fee for one affiliate', `=:ETH.ETH:${DEST}:0:aff:300`],
    ['one fee for three affiliates', `=:ETH.ETH:${DEST}:0:a/b/c:100`],
    ['a fee for each affiliate', `=:ETH.ETH:${DEST}:0:a/b/c:100/100/100`],
    ['an exchange deposit id', '123456789'],
    ['no memo', undefined],
  ])('accepts %s', (_l, memo) => {
    expect(check(memo)).toBeNull();
  });

  it('knows Cardano, which Maya pays out', () => {
    const address =
      'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8';
    const ada = {type: 'coin', chain_name: 'cardano', symbol: 'ADA'};
    expect(
      getSwapMemoProblem({
        memo: `=:ADA.ADA:${address}:0`,
        destination: address,
        coin: ada,
      }),
    ).toBeNull();
  });

  it('stops any refund address when the wallet’s addresses are not given', () => {
    expect(
      getSwapMemoProblem({
        memo: `=:ETH.ETH:${DEST}/${OWN_BTC}:0`,
        destination: DEST,
        coin: ETH,
      }),
    ).toMatch(/not yours/);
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
    [
      'a refund address that is not the wallet’s',
      `=:ETH.ETH:${DEST}/${OTHER_BTC}:9000000000`,
      /refund to an address that is not yours/,
    ],
    [
      'a second refund address that is not the wallet’s',
      `=:ETH.ETH:${DEST}/${OWN_BTC}/${OTHER_BTC}:0`,
      /refund to an address that is not yours/,
    ],
    [
      'one fee taken for each of five affiliates',
      `=:ETH.ETH:${DEST}:0:a1/a2/a3/a4/a5:200`,
      /affiliate fee above 3%/,
    ],
    [
      'one fee taken for each of more than five affiliates',
      `=:ETH.ETH:${DEST}:0:a1/a2/a3/a4/a5/a6/a7:61`,
      /affiliate fee above 3%/,
    ],
    [
      'fees that do not match the affiliates',
      `=:ETH.ETH:${DEST}:0:a1/a2/a3:10/10`,
      /affiliate fees cannot be read/,
    ],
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
      check(`=:BTC.BTC:${btc.toUpperCase()}`, {
        destination: btc,
        coin: {chain_name: 'bitcoin_segwit', symbol: 'BTC'},
      }),
    ).toBeNull();
    const sol = 'So11111111111111111111111111111111111111112';
    expect(
      check(`=:SOL.SOL:${sol.toLowerCase()}`, {
        destination: sol,
        coin: {chain_name: 'solana', symbol: 'SOL'},
      }),
    ).toMatch(/another address/);
    expect(
      check('=:BCH.BCH:qq123', {
        destination: 'bitcoincash:qq123',
        coin: {chain_name: 'bitcoin_cash', symbol: 'BCH'},
      }),
    ).toBeNull();
  });

  describe('the coin the memo asks for', () => {
    const USDC = {
      chain_name: 'ethereum',
      symbol: 'USDC',
      contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    };
    const asks = (asset, coin) => check(`=:${asset}:${DEST}:0`, {coin});

    it.each([
      ['a coin', 'ETH.ETH', ETH],
      ['its short name', 'e', ETH],
      ['a token with its contract', `ETH.USDC-${USDC.contractAddress}`, USDC],
      ['a token with the end of its contract', 'ETH.USDC-6EB48', USDC],
      ['a token without a contract', 'eth.usdc', USDC],
      [
        'a token whose symbol our list writes in another way',
        `ETH.USDC-${USDC.contractAddress}`,
        {...USDC, symbol: 'USD Coin'},
      ],
      ['ETH of Base', 'BASE.ETH', {chain_name: 'base', symbol: 'ETH'}],
      [
        'BTC for every address type',
        'BTC.BTC',
        {chain_name: 'bitcoin_taproot', symbol: 'BTC'},
      ],
    ])('may be %s', (_l, asset, coin) => {
      expect(asks(asset, coin)).toBeNull();
    });

    it.each([
      ['another coin', 'DOGE.DOGE', ETH],
      ['the short name of another coin', 'd', ETH],
      ['the same symbol on another network', 'BASE.ETH', ETH],
      ['another token of the network', 'ETH.USDT', USDC],
      ['a token with the same symbol', 'ETH.USDC-99999', USDC],
      ['too little of a contract', 'ETH.FAKE-B48', USDC],
      ['a token for a coin', 'ETH.ETH-12345', ETH],
      ['a claim kept by the network', 'ETH~ETH', ETH],
      ['a synthetic coin', 'ETH/ETH', ETH],
      ['nothing', '', ETH],
    ])('may not be %s', (_l, asset, coin) => {
      expect(asks(asset, coin)).toBe(
        `The swap was stopped: its memo asks for another coin than ${coin.symbol}. Choose another provider.`,
      );
    });
  });
});
