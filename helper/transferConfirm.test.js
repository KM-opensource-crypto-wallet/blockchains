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

  it('reads every fee the screen shows', () => {
    const fees = {
      currentTransfer: {
        transferData: {
          amount: '0.5',
          transactionFee: '0.002',
          estimatedFee: '0.001',
          maxNetworkFee: '0.003',
        },
      },
    };
    expect(getShownTransfer(fees, {sendsTransferAmount: true})).toEqual({
      amount: '0.5',
      fee: '0.002',
      estimatedFee: '0.001',
      maxNetworkFee: '0.003',
    });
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

  it('is true when the estimated fee changed (EIP-1559 chains show it)', () => {
    expect(
      hasTransferChanged(
        {...confirmed, estimatedFee: '0.0005'},
        {...confirmed, estimatedFee: '0.0009'},
      ),
    ).toBe(true);
  });

  it('is true when the most the network may charge changed', () => {
    expect(
      hasTransferChanged(
        {...confirmed, maxNetworkFee: '10'},
        {...confirmed, maxNetworkFee: '15'},
      ),
    ).toBe(true);
  });

  it('is true when nothing was kept at Confirm', () => {
    expect(hasTransferChanged(null, confirmed)).toBe(true);
  });
});
