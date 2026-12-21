import {
  getShownTransfer,
  hasTransferChanged,
} from 'dok-wallet-blockchain-networks/helper/transferConfirm';

const state = {
  currentTransfer: {transferData: {amount: '0.5', transactionFee: '0.001'}},
  exchange: {amountFrom: '2'},
};

describe('getShownTransfer', () => {
  it('reads the transfer amount for a send', () => {
    expect(getShownTransfer(state, {sendsTransferAmount: true})).toEqual({
      amount: '0.5',
      fee: '0.001',
    });
  });

  it('reads the exchange amount for an exchange', () => {
    expect(getShownTransfer(state, {isExchange: true})).toEqual({
      amount: '2',
      fee: '0.001',
    });
  });

  it('shows no amount for the other screens', () => {
    expect(getShownTransfer(state, {}).amount).toBe('0');
  });
});

describe('hasTransferChanged', () => {
  const confirmed = {amount: '0.5', fee: '0.001'};

  it('is false when the same numbers are written differently', () => {
    expect(hasTransferChanged(confirmed, {amount: '0.50', fee: 0.001})).toBe(
      false,
    );
  });

  it('is true when the amount changed', () => {
    expect(hasTransferChanged(confirmed, {amount: '0.9', fee: '0.001'})).toBe(
      true,
    );
  });

  it('is true when the fee changed', () => {
    expect(hasTransferChanged(confirmed, {amount: '0.5', fee: '0.002'})).toBe(
      true,
    );
  });

  it('is true when nothing was kept at Confirm', () => {
    expect(hasTransferChanged(null, confirmed)).toBe(true);
  });
});
