/*
 * The Support ID: what a user can share with support, and the id their
 * error reports carry (Sentry `user.id`).
 *
 * It is worked out one way from the install id (masterClientId), which the
 * backend also uses as the key for the user's notification alerts. Sharing
 * the Support ID therefore reveals nothing that works with the backend, and
 * the same install always shows the same Support ID on every platform.
 */
import {sha256, toUtf8Bytes} from 'ethers';

export const supportIdOf = masterClientId =>
  masterClientId
    ? sha256(toUtf8Bytes(`dok-support-id:${String(masterClientId)}`)).slice(
        2,
        34,
      )
    : '';
