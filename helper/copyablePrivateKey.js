import {
  deriveAddressRange,
  parsePathTail,
} from 'dok-wallet-blockchain-networks/service/bitcoinHdAddress';

// The Bitcoin addresses the wallet lists after the first 20 of a row are made
// from the public key and have no key of their own. The key of the account
// gives it. It is taken only when it makes this very address.
const deriveOwnKey = (coin, {address, derivePath}) => {
  if (!coin?.extendedPrivateKey || !address || !derivePath) {
    return null;
  }
  const {chainIndex, addressIndex} = parsePathTail(derivePath);
  try {
    const [own] = deriveAddressRange({
      chain_name: coin.chain_name,
      accountKey: coin.extendedPrivateKey,
      chainIndex,
      start: addressIndex,
      count: 1,
    });
    return own?.address === address ? own.privateKey : null;
  } catch {
    return null;
  }
};

/**
 * The private key of a coin, or of one of its addresses (`item`), as the user
 * copies it. null when there is none, as while the wallet is locked.
 */
export const getCopyablePrivateKey = (coin, item = coin) => {
  const privateKey = item?.privateKey || deriveOwnKey(coin, item ?? {});
  // Older web versions saved this key without the zeros at its start, and no
  // wallet takes it like that.
  return privateKey && coin?.chain_name === 'filecoin'
    ? privateKey.padStart(64, '0')
    : privateKey || null;
};
