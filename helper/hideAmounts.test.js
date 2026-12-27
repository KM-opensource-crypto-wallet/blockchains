import {hideAmounts} from './hideAmounts';

describe('hideAmounts', () => {
  // The texts our own code writes, with made-up numbers.
  it.each([
    [
      'The swap was stopped: the provider asks for 1.25 ETH instead of 1.2 ETH. Choose another provider or enter that amount.',
      'The swap was stopped: the provider asks for [AMOUNT] ETH instead of [AMOUNT] ETH. Choose another provider or enter that amount.',
    ],
    [
      'Not enough BTC: this payment needs 0.51 BTC with its network fee, and this wallet has 0.42 BTC.',
      'Not enough BTC: this payment needs [AMOUNT] BTC with its network fee, and this wallet has [AMOUNT] BTC.',
    ],
    [
      'The payment and its fee need more than the 6 DOT this account can send. 4 DOT is staked or locked and must stay. Nothing was sent.',
      'The payment and its fee need more than the [AMOUNT] DOT this account can send. [AMOUNT] DOT is staked or locked and must stay. Nothing was sent.',
    ],
    [
      'Insufficient funds. Available: 1500000 Lovelace, Required: 3170000 Lovelace (including fee)',
      'Insufficient funds. Available: [AMOUNT] Lovelace, Required: [AMOUNT] Lovelace (including fee)',
    ],
    [
      'The swap was stopped: only 1200.5 of this token can be swapped at once, because the rest is in other accounts of your wallet.',
      'The swap was stopped: only [AMOUNT] of this token can be swapped at once, because the rest is in other accounts of your wallet.',
    ],
    [
      'The tokens are spread over 8 accounts of your wallet, and one payment can take them from 6. You can send up to 1200000 now.',
      'The tokens are spread over 8 accounts of your wallet, and one payment can take them from 6. You can send up to [AMOUNT] now.',
    ],
    [
      'The issuer has frozen a part of this token in your wallet. You can send up to 1000000.',
      'The issuer has frozen a part of this token in your wallet. You can send up to [AMOUNT].',
    ],
    [
      'The receiving address is not active yet: the first payment to it must be at least 1 XLM. This account can send 0.999995 XLM.',
      'The receiving address is not active yet: the first payment to it must be at least [AMOUNT] XLM. This account can send [AMOUNT] XLM.',
    ],
    [
      'The swap was stopped: only 89 of the 100 USDT shown would arrive at the address.',
      'The swap was stopped: only [AMOUNT] of the [AMOUNT] USDT shown would arrive at the address.',
    ],
  ])('takes the amounts out of %s', (text, expected) => {
    expect(hideAmounts(text)).toBe(expected);
  });

  it.each([
    ['1.2 stETH'],
    ['1.2 USD₮0'],
    ['1.2 $WIF'],
    ['1.2 1INCH'],
    ['1,234,567.89 USDC'],
    ['1e+21 SHIB'],
    ['1.5e-7 WBTC'],
    ['0 XRP'],
    ['123456789012345678901234567890.123456789012345678 WETH'],
  ])('reads %s as an amount', text => {
    const symbol = text.split(' ')[1];
    expect(hideAmounts(`needs ${text}.`)).toBe(`needs [AMOUNT] ${symbol}.`);
    expect(hideAmounts(`(${text})`)).toBe(`([AMOUNT] ${symbol})`);
    expect(hideAmounts(text)).toBe(`[AMOUNT] ${symbol}`);
  });

  // The words around it say it is an amount, whatever the coin is called.
  it.each([
    [
      'asks for 5 beam instead of 4 beam',
      'asks for [AMOUNT] beam instead of [AMOUNT] beam',
    ],
    ['You can send up to 3 Cake.', 'You can send up to [AMOUNT] Cake.'],
    ['This account can send 7 Cake', 'This account can send [AMOUNT] Cake'],
    [
      'only 8 of the 10 beam shown would arrive',
      'only [AMOUNT] of the [AMOUNT] beam shown would arrive',
    ],
    [
      'Amount exceeds available balance of 1.234000 beam.',
      'Amount exceeds available balance of [AMOUNT] beam.',
    ],
  ])('hides the amount of a coin with a small name: %s', (text, expected) => {
    expect(hideAmounts(text)).toBe(expected);
  });

  // What support needs to find an error stays.
  it.each([
    'Request failed with status code 502',
    '502 Bad Gateway',
    'server response 429 TOO_MANY_REQUESTS',
    'The Solana network is congested: a reliable send needs a priority fee of 2500000 micro-lamports per compute unit',
    'The swap was stopped: it needs 5 transactions; the wallet sends at most 4 for one swap.',
    'The batch has 40 calls; at most 32 can be sent together. Remove some and try again.',
    'timeout of 30000ms exceeded',
    'Transaction failed, tecUNFUNDED_PAYMENT at ledger 91234567',
    'at 2026-12-27 10:20:30 GMT+0530',
    'version 1.2.3 (45)',
    'chain 0x1 has no node',
    'no balance of 0:83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8',
    '',
  ])('leaves %s alone', text => {
    expect(hideAmounts(text)).toBe(text);
  });

  it.each([
    ['digits', '1'.repeat(300000)],
    ['a list of numbers', '1,'.repeat(150000)],
    ['groups of three', '111,'.repeat(75000)],
    ['numbers and words', '1 AAAAAAAAAAAAAAAAAAAAAAAAAAAA_ '.repeat(9000)],
    ['spaces', `asks for${' '.repeat(300000)}`],
  ])('is quick with a long text of %s', (_, text) => {
    const start = Date.now();
    hideAmounts(text);
    expect(Date.now() - start).toBeLessThan(500);
  });
});
