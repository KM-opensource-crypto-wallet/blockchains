const ANSWER_TIMEOUT_MS = 5000;

/**
 * The yearly rate and the rewards come from other servers than the balance.
 * Without an answer in time they are null: what is staked must still be shown.
 */
export const readInTime = request => {
  let timer;
  return Promise.race([
    request,
    new Promise(resolve => {
      timer = setTimeout(() => resolve(null), ANSWER_TIMEOUT_MS);
    }),
  ])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
};

export const readApy = readInTime;
