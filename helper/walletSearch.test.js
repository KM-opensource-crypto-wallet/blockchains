/**
 * The Wallets screen's search: names of visible wallets, plus the hidden
 * wallet a typed code opened, found by its id.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/walletSearch.test.js
 */
import {listWalletsForSearch} from 'dok-wallet-blockchain-networks/helper/walletSearch';

const main = {clientId: 'a', walletName: 'Main'};
const savings = {clientId: 'b', walletName: 'Savings'};
// Hidden, with the same name as a visible wallet.
const hiddenSavings = {
  clientId: 'h',
  walletName: 'Savings',
  hideSettings: {isHidden: true},
};
const visibleWallets = [main, savings];
const allWallets = [main, savings, hiddenSavings];

describe('listWalletsForSearch', () => {
  it('lists every visible wallet without a query', () => {
    expect(
      listWalletsForSearch({visibleWallets, allWallets, searchQuery: ''}),
    ).toEqual([main, savings]);
  });

  it('filters visible wallets by name, in any letter case', () => {
    expect(
      listWalletsForSearch({visibleWallets, allWallets, searchQuery: 'SAV'}),
    ).toEqual([savings]);
  });

  it('adds the hidden wallet the code opened, not a visible one with its name', () => {
    expect(
      listWalletsForSearch({
        visibleWallets,
        allWallets,
        searchQuery: ' Code12 ',
        matchedReveal: {code: 'code12', clientId: 'h'},
      }),
    ).toEqual([hiddenSavings]);
  });

  it('does not list a revealed wallet twice', () => {
    const revealed = {...hiddenSavings, hideSettings: {isHidden: false}};
    expect(
      listWalletsForSearch({
        visibleWallets: [main, savings, revealed],
        allWallets: [main, savings, revealed],
        searchQuery: 'savings',
        matchedReveal: {code: 'savings', clientId: 'h'},
      }),
    ).toEqual([savings, revealed]);
  });

  it('adds nothing once the query is no longer the code', () => {
    expect(
      listWalletsForSearch({
        visibleWallets,
        allWallets,
        searchQuery: 'code1',
        matchedReveal: {code: 'code12', clientId: 'h'},
      }),
    ).toEqual([]);
  });
});
