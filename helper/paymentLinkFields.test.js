import {parseCryptoQrCodeString} from 'dok-wallet-blockchain-networks/helper';
import {
  hasConflictingPaymentFields,
  readMemoField,
} from 'dok-wallet-blockchain-networks/helper/paymentLinkFields';

const LINK =
  'https://app.dokwallet.com/wallet/home/send/ethereum-eth/send-funds';

describe('hasConflictingPaymentFields', () => {
  it.each([
    ['two addresses', `${LINK}?address=A&amount=1&address=B`],
    ['two amounts', `${LINK}?amount=1&address=A&amount=100`],
    ['two memos', `${LINK}?address=A&memo=1&memo=2`],
    ['two currencies', `${LINK}?address=A&currency=a:A&currency=b:B`],
    ['another letter case', `${LINK}?address=A&Address=B`],
    ['an encoded name', `${LINK}?address=A&%61ddress=B`],
    ['an empty second value', `${LINK}?address=A&address=`],
    ['a second value after a #', `${LINK}?address=A#&address=B`],
    ['a query string alone', 'address=A&address=B'],
    ['a code', 'ethereum:0xabc?amount=1&amount=2'],
    ['a memo and another tag', 'XRP:rAddr?memo=1&dt=2'],
    ['a tag and another memo', `${LINK}?address=A&tag=2&memo=1`],
    // Web reads a plain + as a space, the phone reads it as a +.
    ['a + beside an encoded +', `${LINK}?address=A&dt=12%2B4&dt=12+4`],
    ['a + beside a space', `${LINK}?address=A&memo=12+4&tag=12%204`],
  ])('is true for %s', (_, link) => {
    expect(hasConflictingPaymentFields(link)).toBe(true);
  });

  it.each([
    ['one of each', `${LINK}?address=A&amount=1&memo=7&currency=a:A`],
    ['the same value twice', `${LINK}?address=A&amount=1&address=A`],
    ['another field twice', `${LINK}?address=A&utm=1&utm=2`],
    ['no fields', LINK],
    ['nothing', undefined],
    ['broken encoding', `${LINK}?address=%E0%A4%A&amount=1`],
    ['the same memo under two names', 'XRP:rAddr?memo=7&dt=7'],
    ['an empty memo beside a tag', 'XRP:rAddr?memo=&dt=7'],
    ['the same memo with a + twice', `${LINK}?address=A&memo=12+4&dt=12+4`],
  ])('is false for %s', (_, link) => {
    expect(hasConflictingPaymentFields(link)).toBe(false);
  });
});

describe('parseCryptoQrCodeString with a field given twice', () => {
  it('gives nothing to pay', () => {
    expect(parseCryptoQrCodeString('XRP:rAddr?dt=1&dt=2')).toEqual({
      hasConflict: true,
    });
    expect(parseCryptoQrCodeString('BTC:bc1q?amount=1&amount=9')).toEqual({
      hasConflict: true,
    });
  });

  it('still reads a code with one of each', () => {
    expect(
      parseCryptoQrCodeString('XRP:rAddr?amount=1&dt=2').parameters,
    ).toEqual({amount: '1', dt: '2'});
  });
});

describe('readMemoField', () => {
  const read = query => {
    const params = new URLSearchParams(query);
    return readMemoField(name => params.get(name));
  };

  it.each([
    ['memo=1', '1'],
    ['dt=2', '2'],
    ['tag=3', '3'],
    ['memo=&dt=2', '2'],
    ['memo=%20&tag=3', '3'],
    ['address=A', undefined],
  ])('of %s is %s', (query, memo) => {
    expect(read(query)).toBe(memo);
  });
});
