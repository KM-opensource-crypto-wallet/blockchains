/**
 * MAX of a swap keeps the fee back for a network's own coin: with everything
 * in the amount the swap could never be paid.
 */
import {
  getSmartDefaultAmount,
  getSwapMaxAmount,
} from 'dok-wallet-blockchain-networks/helper/exchangeHelpers';

const eth = extra => ({
  type: 'coin',
  symbol: 'ETH',
  chain_name: 'ethereum',
  decimal: 18,
  totalAmount: '1',
  currencyRate: '2000',
  ...extra,
});

describe('getSwapMaxAmount', () => {
  it.each([
    // 25 payments of 0.0001 for a swap by contract.
    ['a contract swap', eth(), '0.0001', '0.9975'],
    // That would be more than a tenth: only a payment, with a margin.
    [
      'only a payment of a small balance',
      eth({totalAmount: '0.01'}),
      '0.0001',
      '0.00988',
    ],
    [
      'TRX',
      eth({chain_name: 'tron', symbol: 'TRX', decimal: 6, totalAmount: '1000'}),
      '1',
      '950',
    ],
    [
      'little TRX',
      eth({chain_name: 'tron', symbol: 'TRX', decimal: 6, totalAmount: '100'}),
      '1',
      // And 1.1 for a deposit address that is new.
      '97.7',
    ],
    [
      'SOL',
      eth({chain_name: 'solana', symbol: 'SOL', decimal: 9, totalAmount: '1'}),
      '0.000005',
      '0.99',
    ],
    // An account must hold nothing, or at least 0.00089088 SOL.
    [
      'little SOL',
      eth({
        chain_name: 'solana',
        symbol: 'SOL',
        decimal: 9,
        totalAmount: '0.077',
      }),
      '0.000005',
      '0.076094',
    ],
    [
      'BTC',
      eth({
        chain_name: 'bitcoin',
        symbol: 'BTC',
        decimal: 8,
        totalAmount: '0.5',
      }),
      '0.00001',
      '0.49998',
    ],
  ])('keeps the fee of %s', (_l, asset, fee, expected) => {
    expect(getSwapMaxAmount({asset, fee})).toBe(expected);
  });

  it('takes the whole amount of a token', () => {
    expect(
      getSwapMaxAmount({
        asset: eth({
          type: 'token',
          symbol: 'USDT',
          decimal: 6,
          totalAmount: '12.3456789',
        }),
        fee: '0.01',
      }),
    ).toBe('12.345678');
  });

  it('takes the whole amount without a fee, or when it does not cover it', () => {
    expect(getSwapMaxAmount({asset: eth(), fee: undefined})).toBe('1');
    expect(
      getSwapMaxAmount({asset: eth({totalAmount: '0.0001'}), fee: '0.0002'}),
    ).toBe('0.0001');
  });

  it('leaves out what must stay in the account', () => {
    const xrp = eth({
      chain_name: 'ripple',
      symbol: 'XRP',
      decimal: 6,
      totalAmount: '20',
      minimumBalance: '1.2',
    });
    expect(getSwapMaxAmount({asset: xrp, fee: '0.00001'})).toBe('18.799988');
  });

  it('gives no more digits than the coin has', () => {
    const whole = eth({type: 'token', decimal: 0, totalAmount: '7'});
    expect(getSwapMaxAmount({asset: whole, fee: '1'})).toBe('7');
    expect(
      getSmartDefaultAmount({fromAsset: {...whole, currencyRate: '30'}}),
    ).toBe('3');
  });
});
