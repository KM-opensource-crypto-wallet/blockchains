import {
  getHighSlippageNote,
  getSlippageProblem,
} from 'dok-wallet-blockchain-networks/helper/slippage';

describe('slippage', () => {
  it.each(['', '  ', undefined, '0.01', '0.5', '5', '50'])(
    'accepts %p',
    value => {
      expect(getSlippageProblem(value)).toBe('');
    },
  );

  // 0 was sent as "not set" and used as 0.5; 99 gives nearly everything away.
  it.each(['0', '0.00', '0.', '50.01', '99', '100', 'abc', '-1', '.'])(
    'refuses %p',
    value => {
      expect(getSlippageProblem(value)).toBe(
        "Choose a value from 0.01 % to 50 %, or leave it empty for the provider's own value.",
      );
    },
  );

  it('warns above 5 %', () => {
    expect(getHighSlippageNote('5')).toBe('');
    expect(getHighSlippageNote(undefined)).toBe('');
    expect(getHighSlippageNote('12.5')).toBe(
      'High slippage: you can get up to 12.5 % less than shown.',
    );
  });
});
