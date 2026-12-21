const MAX_MESSAGE_LENGTH = 200;

/**
 * A failed request in a form that is safe to log: the HTTP status, the error
 * code and the error's own message. An axios error also carries the request
 * (URL, headers, body) and the response body, which hold wallet addresses and
 * account ids; none of that is included.
 * @returns a short JSON text, e.g. `{"status":500,"code":"ERR_BAD_RESPONSE","message":"…"}`
 */
export const describeApiError = error => {
  const status = error?.response?.status;
  const code = error?.code;
  const message =
    typeof error?.message === 'string'
      ? error.message.slice(0, MAX_MESSAGE_LENGTH)
      : undefined;
  return JSON.stringify({
    status: typeof status === 'number' ? status : undefined,
    code:
      typeof code === 'string' || typeof code === 'number' ? code : undefined,
    message,
  });
};
