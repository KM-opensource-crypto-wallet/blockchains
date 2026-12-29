// Below this the network takes no payment, so the signer never goes below it
// either (Zcash, ZIP-317: zatoshi per action).
export const MIN_FEE_RATES = {zcash: 5000};

/**
 * The gas price of the fee the user picked ('recommended', 'fast', …), or of
 * the first one when that one is not offered. It is what "Custom" starts from.
 */
export const getPickedGasPrice = (feesOptions, feesType) =>
  (
    feesOptions?.find(
      option => option?.title?.toLowerCase() === feesType?.toLowerCase(),
    ) ?? feesOptions?.[0]
  )?.gasPrice;
