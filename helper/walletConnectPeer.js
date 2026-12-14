/*
 * The metadata a dApp states about itself (name, url, icons, description),
 * made safe to render (pure, never throws). A dApp chooses these values, so
 * they can be missing or of any type: text fields become strings and `icons`
 * always is a list of strings, which screens read as `icons[0]`.
 */

const text = value => (typeof value === 'string' ? value : '');

export const normalizeWalletConnectPeer = metadata => {
  const source =
    metadata !== null &&
    typeof metadata === 'object' &&
    !Array.isArray(metadata)
      ? metadata
      : {};
  return {
    ...source,
    name: text(source.name),
    url: text(source.url),
    description: text(source.description),
    icons: Array.isArray(source.icons)
      ? source.icons.filter(icon => typeof icon === 'string' && icon)
      : [],
  };
};
