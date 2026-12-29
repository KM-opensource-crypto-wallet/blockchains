// What the buy and sell pages say when they have no price to show. '' while
// nothing was asked or the answer is on its way. The server lists every
// provider, those without a price with an amount of 0.
export const getOffersNote = ({isAsked, isLoading, offers, error}) => {
  if (
    !isAsked ||
    isLoading ||
    offers?.some(offer => Number(offer?.toAmount) > 0)
  ) {
    return '';
  }
  return error
    ? 'The offers could not be loaded. Check your connection and try again.'
    : 'There are no offers for this coin and amount. Try another amount or coin.';
};
