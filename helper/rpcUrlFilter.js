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
