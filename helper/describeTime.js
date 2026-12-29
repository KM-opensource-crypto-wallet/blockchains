/*
 * A time a site puts into a request (seconds since 1970), as the request
 * screen shows it (pure). `zero`: what a 0 means for this field, when it is
 * not a date. DAI's permit has no expiry at 0; a Permit2 allowance set to 0
 * ends in the block that sets it.
 */
export const NO_EXPIRY = 'No expiry';
export const PERMIT2_ENDS_AT_ONCE = 'When it is used (same block)';

const isZero = value => {
  try {
    return BigInt(value) === 0n;
  } catch (e) {
    return false;
  }
};

export const describeTime = (seconds, zero) => {
  if (zero !== undefined && isZero(seconds)) {
    return zero;
  }
  const value = Number(seconds);
  const date = new Date(value * 1000);
  if (!Number.isFinite(value) || Number.isNaN(date.getTime())) {
    return NO_EXPIRY;
  }
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};
