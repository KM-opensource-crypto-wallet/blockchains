import {normalizeSecretCode} from 'utils/hideWallet';

export const SEARCH_LIMITED = {
  title: 'Search paused',
  message: 'Too many searches without a result. Try again in a few minutes.',
};

/**
 * The rows the Wallets screen lists for a search: the visible wallets whose
 * name contains the query, plus the hidden wallet the query opened as a code
 * (`matchedReveal` = {code, clientId}, from findHiddenWalletByCode while the
 * query is still that code). The hidden wallet is found by its id: names are
 * not unique, and a visible wallet with the same name must not stand in for it.
 */
export const listWalletsForSearch = ({
  visibleWallets,
  allWallets,
  searchQuery,
  matchedReveal,
}) => {
  const wallets = Array.isArray(visibleWallets) ? visibleWallets : [];
  if (!searchQuery) {
    return wallets;
  }
  const query = searchQuery.toLowerCase();
  const nameMatches = wallets.filter(item =>
    item?.walletName?.toLowerCase()?.includes(query),
  );
  if (
    matchedReveal?.clientId &&
    normalizeSecretCode(searchQuery) === matchedReveal.code
  ) {
    const matchedWallet = (Array.isArray(allWallets) ? allWallets : []).find(
      item => item?.clientId === matchedReveal.clientId,
    );
    // Once revealed (tapped), the wallet may already be in the name matches:
    // appending it again would list it twice.
    if (
      matchedWallet &&
      !nameMatches.some(item => item?.clientId === matchedWallet.clientId)
    ) {
      return [...nameMatches, matchedWallet];
    }
  }
  return nameMatches;
};
