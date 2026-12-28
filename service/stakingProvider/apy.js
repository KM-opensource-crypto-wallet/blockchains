const APY_TIMEOUT_MS = 5000;

/**
 * The yearly rate comes from another server than the balance. Without an
 * answer in time it is null: what is staked must still be shown.
 */
export const readApy = request => {
  let timer;
  return Promise.race([
    request,
    new Promise(resolve => {
      timer = setTimeout(() => resolve(null), APY_TIMEOUT_MS);
    }),
  ])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
};
