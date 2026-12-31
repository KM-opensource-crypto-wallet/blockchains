/*
 * Node addresses that arrive from the backend replace the built-in ones at
 * runtime, so a node that stops working can be swapped without a new build.
 * Only encrypted links are taken over (https, and wss for the chains that
 * use a socket); anything else is left out and the built-in address stays.
 * Pure, never throws.
 */

const ENCRYPTED_LINK = /^(https|wss):\/\/[^\s/?#]+/i;

export const isEncryptedNodeUrl = value =>
  typeof value === 'string' && ENCRYPTED_LINK.test(value.trim());

const HOST =
  /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#\s]*@)?(\[[0-9a-f:.]+\]|[\w.-]+)(:\d+)?(?=[/?#]|$)/i;
const KEY_IN_HOST = /^(?=[^.]*\d)[\w-]{24,}(?=\.)/;

/** `host` without the key that some servers have as its first part. */
export const hideKeyInHost = (host, mark = '…') =>
  host.replace(KEY_IN_HOST, mark);

/**
 * Host and port of a server, for the logs. The rest of an address can hold the
 * key or the password of the user who added the server.
 */
export const serverNameOf = url => {
  const [, host, port = ''] =
    (typeof url === 'string' && url.trim().match(HOST)) || [];
  return host ? `${hideKeyInHost(host)}${port}` : 'unknown server';
};

/**
 * The entries of a backend node list that may replace built-in ones:
 * an https/wss address, a list of them (others are dropped from the list),
 * or an on/off flag. Everything else is left out.
 */
export const filterBackendRpcUrls = entries => {
  const kept = {};
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    return kept;
  }
  for (const [name, value] of Object.entries(entries)) {
    if (typeof value === 'boolean') {
      kept[name] = value;
    } else if (isEncryptedNodeUrl(value)) {
      kept[name] = value.trim();
    } else if (Array.isArray(value)) {
      const urls = value.filter(isEncryptedNodeUrl).map(url => url.trim());
      if (urls.length) {
        kept[name] = urls;
      }
    }
  }
  return kept;
};
