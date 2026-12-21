import {showsInscriptionsNotice} from './inscriptionsNotice';

describe('showsInscriptionsNotice', () => {
  it('shows on the Taproot receive screen only', () => {
    expect(showsInscriptionsNotice('bitcoin_taproot', {isReceive: true})).toBe(
      true,
    );
    for (const chain of ['bitcoin', 'bitcoin_segwit', 'bitcoin_legacy']) {
      expect(showsInscriptionsNotice(chain, {isReceive: true})).toBe(false);
    }
  });

  it('shows on the send form of every Bitcoin address type', () => {
    for (const chain of [
      'bitcoin',
      'bitcoin_segwit',
      'bitcoin_legacy',
      'bitcoin_taproot',
    ]) {
      expect(showsInscriptionsNotice(chain)).toBe(true);
    }
  });

  it('is not shown for other chains', () => {
    for (const chain of ['bitcoin_lightning', 'litecoin', 'ethereum', '']) {
      expect(showsInscriptionsNotice(chain)).toBe(false);
      expect(showsInscriptionsNotice(chain, {isReceive: true})).toBe(false);
    }
  });
});
