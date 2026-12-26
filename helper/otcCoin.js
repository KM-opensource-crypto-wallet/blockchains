const OTHER = 'Other';

// The coin of an OTC request. "Other" is a coin the wallet does not have, so
// there is no address either; the server takes no empty field.
export const getOtcCoin = option => ({
  chain: option?.options?.chain_name || OTHER,
  asset: option?.options?.symbol || OTHER,
  walletAddress: option?.options?.walletAddress || 'Not given',
});
