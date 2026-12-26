/**
 * What a form offers to send: without the part the network keeps in the
 * account (XRP, Stellar), and it says how much that is.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/availableAmount.test.js
 */
import {
  getAvailableAmount,
  getKeptBackNote,
} from 'dok-wallet-blockchain-networks/helper/availableAmount';
import {getSmartDefaultAmount} from 'dok-wallet-blockchain-networks/helper/exchangeHelpers';

const xrp = {
  symbol: 'XRP',
  chain_name: 'ripple',
  decimal: 6,
  currencyRate: '2',
  totalAmount: '20',
  minimumBalance: '1.2',
};

describe('getAvailableAmount', () => {
  it.each([
    ['the balance less the reserve', '20', '1.2', '18.8'],
    ['nothing, never less, below the reserve', '1', '1.2', '0'],
    ['the whole balance without a reserve', '20', undefined, '20'],
    ['the whole balance with a reserve of zero', '20', '0', '20'],
    ['nothing for a coin that was not loaded', undefined, undefined, '0'],
    ['a very small amount in plain digits', '0.00000013', '0', '0.00000013'],
  ])('is %s', (_, totalAmount, minimumBalance, available) => {
    expect(getAvailableAmount({totalAmount, minimumBalance})).toBe(available);
  });
});

describe('getKeptBackNote', () => {
  it('says what stays', () => {
    expect(getKeptBackNote(xrp)).toBe('1.2 XRP must stay in the account.');
  });

  it.each([[undefined], ['0'], [null], ['']])(
    'says nothing for %p',
    minimumBalance => {
      expect(getKeptBackNote({...xrp, minimumBalance})).toBe('');
    },
  );

  it('says nothing without a coin', () => {
    expect(getKeptBackNote(undefined)).toBe('');
  });
});

describe('the amount a swap starts with', () => {
  it('is at most what can be spent', () => {
    // 100 dollars would be 50 XRP.
    // A network's own coin also leaves a tenth for the fee.
    expect(getSmartDefaultAmount({fromAsset: xrp})).toBe('16.92');
    expect(getSmartDefaultAmount({fromAsset: {...xrp, type: 'token'}})).toBe(
      '18.8',
    );
    expect(
      getSmartDefaultAmount({fromAsset: {...xrp, minimumBalance: undefined}}),
    ).toBe('18');
    expect(
      getSmartDefaultAmount({fromAsset: {...xrp, totalAmount: '200'}}),
    ).toBe('50');
  });
});
