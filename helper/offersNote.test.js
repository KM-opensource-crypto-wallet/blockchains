/**
 *   npx jest dok-wallet-blockchain-networks/helper/offersNote.test.js
 */
import {getOffersNote} from 'dok-wallet-blockchain-networks/helper/offersNote';

const NONE = /^There are no offers/;
const note = given =>
  getOffersNote({isAsked: true, isLoading: false, ...given});

describe('getOffersNote', () => {
  it('says when no provider has a price', () => {
    expect(note({offers: []})).toMatch(NONE);
    expect(note({offers: null})).toMatch(NONE);
    // The server lists a provider without a price with 0.
    expect(note({offers: [{toAmount: 0}, {toAmount: 0}]})).toMatch(NONE);
    expect(note({offers: [], error: 'x'})).toMatch(/could not be loaded/);
  });

  it('is quiet with an offer, while loading and before the first question', () => {
    expect(note({offers: [{toAmount: 0}, {toAmount: '12.5'}]})).toBe('');
    expect(note({offers: [], isLoading: true})).toBe('');
    expect(note({offers: [], isAsked: false})).toBe('');
  });
});
