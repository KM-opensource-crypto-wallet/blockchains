/*
 * WalletConnect Verify API result for a session proposal or request
 * (`verifyContext.verified`). It says whether the request came from the domain
 * the dApp registered and whether that domain is flagged as malicious; it says
 * nothing about the request itself. UNKNOWN is normal for unregistered dApps
 * (and always for React Native dApps), so it is shown as neutral.
 *
 *   isScam              -> 'scam'      (flagged as malicious)
 *   validation INVALID  -> 'mismatch'  (sent from another domain)
 *   validation VALID    -> 'verified'  (only with an origin to show)
 *   anything else       -> 'unknown'
 */
export const getWalletConnectVerifyStatus = verifyContext => {
  const verified = verifyContext?.verified;
  const origin = typeof verified?.origin === 'string' ? verified.origin : '';
  if (verified?.isScam === true) {
    return {status: 'scam', origin};
  }
  if (verified?.validation === 'INVALID') {
    return {status: 'mismatch', origin};
  }
  // Without an origin there is no verified domain to show; the dApp's own
  // metadata URL is only a claim.
  if (verified?.validation === 'VALID' && origin) {
    return {status: 'verified', origin};
  }
  return {status: 'unknown', origin};
};

export const isRiskyVerifyStatus = status =>
  status === 'scam' || status === 'mismatch';

// The origin the Verify API reports a request came from: the confirmed one,
// the real origin of a request sent from another domain than the site
// registered, or that of a site it flags as a scam (which must not get a
// signature made out to the site it copies). '' when the API could not tell
// (the site's own metadata URL is then only a claim).
export const getWalletConnectRequestOrigin = verifyContext => {
  const {status, origin} = getWalletConnectVerifyStatus(verifyContext);
  return status !== 'unknown' && origin ? origin : '';
};

// "https://app.example.com/path" -> "app.example.com"; returns the input when
// it is not a URL.
export const verifyHost = value => {
  if (typeof value !== 'string' || !value) {
    return '';
  }
  try {
    return new URL(value).host || value;
  } catch (e) {
    return value;
  }
};
