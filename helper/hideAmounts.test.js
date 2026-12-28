import {makeError} from 'ethers';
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

  // The texts of the network software when there is too little money.
  it.each([
    [
      'insufficient funds for gas * price + value: address 0x1 have 1000 want 2000',
      'insufficient funds for gas * price + value: address 0x1 have [AMOUNT] want [AMOUNT]',
    ],
    [
      'insufficient funds for gas * price + value: balance 1000, tx cost 3000, overshot 2000',
      'insufficient funds for gas * price + value: balance [AMOUNT], tx cost [AMOUNT], overshot [AMOUNT]',
    ],
    [
      'insufficient funds for gas * price + value: balance 0, queued cost 10, tx bumped 5, overshot 15',
      'insufficient funds for gas * price + value: balance [AMOUNT], queued cost [AMOUNT], tx bumped [AMOUNT], overshot [AMOUNT]',
    ],
    [
      'insufficient funds: cost 3000 > balance 1000',
      'insufficient funds: cost [AMOUNT] > balance [AMOUNT]',
    ],
    [
      'lack of funds (1000) for max fee (3000)',
      'lack of funds ([AMOUNT]) for max fee ([AMOUNT])',
    ],
    [
      'insufficient funds for gas + value. balance: 1000, fee: 7, value: 3000',
      'insufficient funds for gas + value. balance: [AMOUNT], fee: 7, value: [AMOUNT]',
    ],
    [
      'transaction up-front gas cost 0xbb8 exceeds transaction sender account balance 0x3e8 for sender',
      'transaction up-front gas cost [AMOUNT] exceeds transaction sender account balance [AMOUNT] for sender',
    ],
    [
      'transfer value 0xbb8 exceeds transaction sender account balance 0x3e8 for sender',
      'transfer value [AMOUNT] exceeds transaction sender account balance [AMOUNT] for sender',
    ],
    [
      'Program log: Transfer: insufficient lamports 5000, need 1000000',
      'Program log: Transfer: insufficient lamports [AMOUNT], need [AMOUNT]',
    ],
    [
      'spendable balance 5000uatom is smaller than 10000uatom: insufficient funds',
      'spendable balance [AMOUNT]uatom is smaller than [AMOUNT]uatom: insufficient funds',
    ],
  ])('takes the amounts out of %s', (text, expected) => {
    expect(hideAmounts(text)).toBe(expected);
  });

  it.each([
    ['"value": "0x16345785d8a0000"', '"value": "[AMOUNT]"'],
    ['"value":"100000"', '"value":"[AMOUNT]"'],
    ['"value": 100000,', '"value": [AMOUNT],'],
    ['"value":"[BigInt: 100000]"', '"value":"[BigInt: [AMOUNT]]"'],
    ['\\"value\\": \\"0x1634\\"', '\\"value\\": \\"[AMOUNT]\\"'],
    ['argument="value", value="1.25"', 'argument="value", value="[AMOUNT]"'],
    ['{"spendableBalance":"1.25"}', '{"spendableBalance":"[AMOUNT]"}'],
    ['{"amount":0.5}', '{"amount":[AMOUNT]}'],
  ])('takes the amount out of the field %s', (text, expected) => {
    expect(hideAmounts(text)).toBe(expected);
  });

  // The report tool writes an error down with all its fields.
  it.each([
    ['as hex', '0x1bc16d674ec80000'],
    ['as a BigInt', 2000000000000000000n],
  ])('takes them out of a whole ethers error, value %s', (_, value) => {
    const error = makeError(
      'insufficient funds for intrinsic transaction cost',
      'INSUFFICIENT_FUNDS',
      {
        transaction: {value, gas: '0x5208', nonce: 7},
        info: {
          error: {
            code: -32000,
            message:
              'insufficient funds for gas * price + value: have 1500000000000000000 want 2000420000000000000',
          },
          payload: {params: [{value: '0x1bc16d674ec80000'}]},
        },
      },
    );
    const written = JSON.stringify(
      {message: error.message, ...error},
      (_k, v) => (typeof v === 'bigint' ? `[BigInt: ${v}]` : v),
    );
    expect(written).toMatch(/1bc16d674ec80000.*1500000000000000000/);
    for (const text of [error.message, written]) {
      const out = hideAmounts(text);
      expect(out).not.toMatch(/1bc16d674ec8|15000000|20000000|20004200/);
      expect(out).toMatch(/INSUFFICIENT_FUNDS/);
      expect(out).toMatch(/0x5208.*-32000/);
    }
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
    'intrinsic gas too low: have 21000, want 53000',
    'nonce too low: next nonce 5, tx nonce 4',
    'max fee per gas less than block base fee: maxFeePerGas: 1000000000, baseFee: 1200000000',
    '{ "chainId": "0x1", "gas": "0x5208", "nonce": 7, "value": null }',
    'invalid BigNumberish value (argument="value", value="abc", code=INVALID_ARGUMENT)',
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
    ['fields', '"value": '.repeat(33000)],
    ['backslashes', `value${'\\\\'.repeat(300000)}`],
    ['half a node text', 'have 1 '.repeat(43000)],
  ])('is quick with a long text of %s', (_, text) => {
    const start = Date.now();
    hideAmounts(text);
    expect(Date.now() - start).toBeLessThan(500);
  });
});
