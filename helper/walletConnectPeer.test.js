/**
 * dApp metadata made safe to render: screens read `icons[0]`, `name`, `url`.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/walletConnectPeer.test.js
 */
import {normalizeWalletConnectPeer} from 'dok-wallet-blockchain-networks/helper/walletConnectPeer';

describe('normalizeWalletConnectPeer', () => {
  it('keeps well-formed metadata as it is', () => {
    const metadata = {
      name: 'Swap',
      url: 'https://swap.example',
      description: 'A swap site',
      icons: ['https://swap.example/icon.png'],
      redirect: {native: 'swap://'},
    };
    expect(normalizeWalletConnectPeer(metadata)).toEqual(metadata);
  });

  it('always returns a list of text icons and text fields', () => {
    for (const metadata of [
      undefined,
      null,
      'x',
      [],
      {},
      {name: 7, url: {}, icons: 'icon.png'},
      {icons: null},
      {icons: [null, 5, '', {}]},
    ]) {
      const peer = normalizeWalletConnectPeer(metadata);
      expect(peer.icons).toEqual([]);
      expect(peer.icons[0]).toBeUndefined();
      expect(typeof peer.name).toBe('string');
      expect(typeof peer.url).toBe('string');
    }
    expect(
      normalizeWalletConnectPeer({icons: [null, 'a.png', 3]}).icons,
    ).toEqual(['a.png']);
  });
});
