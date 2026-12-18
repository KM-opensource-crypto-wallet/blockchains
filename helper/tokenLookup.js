/*
 * The contract lookup of the Add Token form (both apps). Each lookup returns
 * the token's own fields, so nothing from the previous address stays; 0
 * decimals are kept (a token whose smallest unit is one token); and only the
 * newest lookup's answer is used, so a slow answer for an address that was
 * typed over is dropped.
 */

// Decimals as text for the form, '' when the contract gives no whole number
// from 0 to 255 (the form's Add button then stays off).
const decimalText = value => {
  if (value === undefined || value === null || value === '') {
    return '';
  }
  const decimals = Number(value);
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= 255
    ? String(decimals)
    : '';
};

// lookup(address, chain) → {fields: {name, symbol, decimal, icon}},
// {error: true} for an address that is not a token, or null when a newer
// lookup started meanwhile.
export const createTokenLookup = () => {
  let latest = 0;
  return async (address, chain) => {
    latest += 1;
    const id = latest;
    if (!chain?.isValidAddress?.({address})) {
      return {error: true};
    }
    const resp = await chain.getContract?.({contractAddress: address});
    if (id !== latest) {
      return null;
    }
    if (!resp?.name) {
      return {error: true};
    }
    return {
      fields: {
        name: resp.name,
        symbol: resp.symbol || '',
        decimal: decimalText(resp.decimals),
        icon: resp.icon || '',
      },
    };
  };
};
